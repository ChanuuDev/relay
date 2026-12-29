import { readFileSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import {
  MAX_NATIVE_BOT_MEMORY, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_LEVEL_LABELS, NATIVE_BOT_REVISION_BY_LABELS, nativeBotBase, nativeBotMemoryName, nativeBotRevision, nativeBotSoulOwn, parseChatRename,
  type NativeBot, type NativeBotRevision,
} from "@relay/core";
import { loadConfig } from "../../config";
import { invalid, RelayError } from "../../errors";
import { skillHead } from "./commands";
import { ensureHome, listMemory, remembers } from "./home";
import { withNativeBots, type NativeBots } from "./index";
import { allowedProject, filesIn, projectPlace, roomPlace, type MemoryPlace } from "./memory-place";
import { botPlace, dropMemory, memoryHistory, memoryRevision, memoryState, restoreMemory, restoreSoul, saveMemory, saveSoul, soulHistory, soulRevision, soulState, type Author } from "./self";
import { assignedSkills, assignSkills, importSkill, listSkills } from "./skills";
import { noteRead } from "./turn-guide";
import { memoryRun, needTurnRun, turnBotId, turnRun } from "./turn";

/*
 * `relay self`: 봇이 자신의 성격(SOUL.md의 자율 영역)·기억·스킬을 스스로 다듬는다.
 * 어느 봇인지는 실행 환경에서 읽는다(Relay가 차례를 띄울 때 넣는 RELAY_BOT_ID). 다른 봇을 가리킬 수 없고,
 * 권한·폴더·연결 계정처럼 주인이 정하는 것은 이 명령으로 바꿀 수 없다.
 */

type Tools = { asciiJson: (value: unknown) => string };

const print = (command: Command, tools: Tools, data: unknown, text: string): void =>
  void process.stdout.write(command.optsWithGlobals().json ? `${tools.asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));

/** 이 차례의 봇. 봇의 차례 밖에서는 쓸 수 없다. */
async function withSelf<T>(command: Command, action: (bots: NativeBots, bot: NativeBot, author: Author) => T | Promise<T>): Promise<T> {
  const id = process.env.RELAY_BOT_ID?.trim();
  if (!id) throw new RelayError("FORBIDDEN", "relay self는 Relay 봇의 차례 안에서만 씁니다(RELAY_BOT_ID가 없습니다). 주인은 Bots 앱이나 relay bot으로 고칩니다.", 2, 403);
  const config = loadConfig(command.optsWithGlobals().dataDir);
  return withNativeBots(config, false, (bots) => {
    const bot = bots.store.bot(id);
    if (!bot) throw new RelayError("NOT_FOUND", `이 차례의 봇을 찾을 수 없습니다: ${id}`, 3, 404);
    const skill = command.name() === "skill" || command.parent?.name() === "skill";
    const active = skill ? turnRun(bots, id) : memoryRun(bots, id);
    const run = active?.id, chat = active?.threadId;
    const effective = active?.bot ?? bot;
    if (!skill && !remembers(effective) && ["add", "set", "restore", "write", "rm"].includes(command.name()))
      throw new RelayError("FORBIDDEN", "이 차례의 기억과 자율 지침은 읽기 전용입니다.", 2, 403);
    return action(bots, bot, { by: "bot", ...(run ? { runId: run } : {}), ...(chat ? { chatId: chat } : {}) });
  });
}

/** 글은 파일이나 인자로 받는다. 긴 글과 따옴표가 섞인 글은 파일로 준다. */
function textOf(o: { file?: string; text?: string }): string {
  if ((o.file === undefined) === (o.text === undefined)) invalid("--file <파일>과 --text <글> 가운데 하나를 주세요.");
  if (o.text !== undefined) return o.text;
  try { return readFileSync(path.resolve(o.file!), "utf8").replace(/^﻿/, "").replace(/\r\n?/g, "\n"); } catch { return invalid(`파일을 읽을 수 없습니다: ${o.file}`); }
}

type ScopeName = { kind: MemoryPlace["kind"]; title: string; detail: string };
const scopeName = (place: MemoryPlace): ScopeName => ({ kind: place.kind, title: place.title, detail: place.detail });
const labelOf = (scope: ScopeName) => (scope.kind === "project" ? `프로젝트 기억(${scope.detail})` : scope.kind === "room" ? `대화방 기억(${scope.title})` : "봇 기억");
const flagOf = (scope: ScopeName) => (scope.kind === "project" ? ` --project "${scope.detail}"` : scope.kind === "room" ? " --room" : "");

/**
 * `--project`·`--room`으로 고른 기억의 자리. 없으면 봇 기억이다. 어느 방과 작업 디렉토리인지는 봇이 정하지 못하고, Relay가 이 차례의 실행에 적어 둔 것을 쓴다.
 * 주인이 기억을 끈 채팅에서는 어느 범위도 쓰지 않는다. 여러 봇이 함께 보는 프로젝트 기억은 읽기 수준의 봇이 고치지 못한다.
 */
function placeFor(command: Command, bots: NativeBots, bot: NativeBot, write: boolean): MemoryPlace {
  const { project, room } = command.optsWithGlobals() as { project?: string | true; room?: boolean };
  if (room && project !== undefined) invalid("--project와 --room은 하나만 줍니다.");
  if (room) {
    const place = roomPlace(bots.botsDirectory, bot.id, needTurnRun(bots, bot.id, "대화방 기억").scope);
    if (!place) throw new RelayError("FORBIDDEN", "이 차례는 대화방의 차례가 아닙니다. --room은 대화방에서 도는 차례에서만 씁니다.", 2, 403);
    return place;
  }
  if (project === undefined) return botPlace(bots.botsDirectory, bot);
  if (typeof project === "string" && (/\.md$/i.test(project) || ["show", "write", "rm", "history", "restore"].includes(project))) invalid("--project는 명령의 맨 끝에 적습니다. 예: relay self memory show <이름.md> --project <폴더>");
  const run = needTurnRun(bots, bot.id, "프로젝트 기억");
  if (write && (run.bot ?? bot).level === "read") throw new RelayError("FORBIDDEN", "읽기 수준의 봇은 여러 봇이 함께 보는 프로젝트 기억을 고칠 수 없습니다. 바꿀 것을 답에 적어 주세요.", 2, 403);
  return allowedProject(bots.botsDirectory, run.bot ?? bot, run.scope?.workDir ?? null, project === true ? undefined : project);
}

function othersProject(bots: NativeBots, bot: NativeBot) {
  const folder = turnRun(bots, bot.id)?.scope?.workDir ?? (bot.projectPaths.length === 1 ? bot.projectPaths[0] : null);
  return folder ? projectPlace(bots.botsDirectory, folder) : null;
}

/** 이 차례에서 볼 수 있는 다른 범위. */
function othersOf(bots: NativeBots, bot: NativeBot, now: MemoryPlace): { label: string; files: number; flag: string }[] {
  const scope = turnRun(bots, bot.id)?.scope, room = roomPlace(bots.botsDirectory, bot.id, scope);
  const project = othersProject(bots, bot);
  const places = [botPlace(bots.botsDirectory, bot), ...(project ? [project] : []), ...(room ? [room] : [])];
  return places.filter((place) => place.id !== now.id).map((place) => ({ label: labelOf(scopeName(place)), files: filesIn(place.directory).length, flag: `relay self memory${flagOf(scopeName(place))}` }));
}

const two = (value: number) => String(value).padStart(2, "0");
const when = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const historyText = (items: NativeBotRevision[], restore: string) => (items.length
  ? [`변경 이력 ${items.length}건 (새것이 위)`, ...items.map((item) => `- #${item.rev} · ${when(item.at)} · ${NATIVE_BOT_REVISION_BY_LABELS[item.by]}${item.removed ? " · 지움" : ""} · ${item.size.toLocaleString("en-US")}바이트 — ${item.note}`), "", `되돌리기: ${restore}`].join("\n")
  : "변경 이력이 없습니다.");

const soulText = (state: { fixed: string; own: string; version: string }) => [
  `SOUL.md · 버전 ${state.version}`,
  "", "── 고정 영역 (주인만 고칩니다) ──", state.fixed.trimEnd() || "(비어 있음)",
  "", "── 자율 영역 (relay self soul set·add로 고칩니다) ──", state.own.trimEnd() || "(비어 있음)",
].join("\n");

export function selfCommands(program: Command, tools: Tools) {
  const self = program.command("self").description("봇이 채팅 제목과 자신의 성격(SOUL.md 자율 영역)·기억·스킬을 다듬는다 (Relay 봇의 차례 안에서만)");

  self.action(async (_o, c: Command) => {
    const data = await withSelf(c, (bots, bot) => {
      const soul = soulState(bots.botsDirectory, bot);
      return { schemaVersion: 1 as const, bot: { id: bot.id, name: bot.name, engine: bot.engine, level: bot.level, description: bot.description }, home: ensureHome(bots.botsDirectory, bot),
        soul: { version: soul.version, ownSize: Buffer.byteLength(soul.own, "utf8") }, memory: listMemory(bots.botsDirectory, bot).length, skills: assignedSkills(bots.botsDirectory, bot.id) };
    });
    print(c, tools, data, [
      `${data.bot.name} · ${NATIVE_BOT_ENGINE_LABELS[data.bot.engine]} · ${NATIVE_BOT_LEVEL_LABELS[data.bot.level]} · ID: ${data.bot.id}`,
      ...(data.bot.description ? [`- 맡은 일: ${data.bot.description}`] : []),
      `- 집 폴더: ${data.home}`,
      `- 성격: SOUL.md 버전 ${data.soul.version} · 자율 영역 ${data.soul.ownSize.toLocaleString("en-US")}바이트 (relay self soul)`,
      `- 기억: ${data.memory}개 (relay self memory)`,
      `- 스킬: ${data.skills.length ? data.skills.join(", ") : "없음"} (relay self skill)`,
    ].join("\n"));
  });

  // 채팅 제목은 기억을 끈 대화에도 쓴다. 대상은 인자로 받지 않고 실행 기록에서만 읽는다.
  self.command("title <title>").description("일반 채팅의 첫 답변 중에 자동 제목을 한 줄 주제로 바꾼다. 직접 바꾼 제목은 유지한다")
    .action(async (title: string, _o, c: Command) => {
      const botId = turnBotId();
      if (!botId) throw new RelayError("FORBIDDEN", "채팅 제목은 Relay 봇의 차례 안에서만 정할 수 있습니다.", 2, 403);
      const changed = await withNativeBots(loadConfig(c.optsWithGlobals().dataDir), true, (bots) => {
        const run = needTurnRun(bots, botId, "채팅 제목");
        if (run.kind !== "chat" || run.deliveryId || run.scope?.room || !run.threadId || run.threadId !== process.env.RELAY_CHAT_ID)
          throw new RelayError("FORBIDDEN", "지금 답하는 일반 채팅의 제목만 정할 수 있습니다.", 2, 403);
        return bots.adapter.setInitialTitle(run.threadId, run.id, parseChatRename({ title }).title);
      });
      print(c, tools, { schemaVersion: 1, changed }, changed ? "채팅 제목을 바꿨습니다." : "기존 채팅 제목을 유지했습니다.");
    });

  // ── 성격 ──
  const soul = self.command("soul").description("SOUL.md 보기. 고정 영역은 주인만, 자율 영역은 봇이 고친다");
  soul.action(async (_o, c: Command) => {
    const data = await withSelf(c, (bots, bot) => { const state = soulState(bots.botsDirectory, bot); return { schemaVersion: 1 as const, fixed: state.fixed, own: state.own, version: state.version }; });
    print(c, tools, data, soulText(data));
  });

  soul.command("set").description("자율 영역을 통째로 바꾼다 (고정 영역은 바뀌지 않는다)")
    .option("--file <path>", "자율 영역에 적을 글이 든 UTF-8 파일").option("--text <text>", "자율 영역에 적을 글")
    .option("--base <version>", "읽을 때 받은 버전. 그 사이 다른 쪽이 고쳤으면 바꾸지 않는다").option("--note <text>", "왜 바꾸는지 한 줄 (이력에 남는다)")
    .action(async (o: { file?: string; text?: string; base?: string; note?: string }, c: Command) => {
      const own = nativeBotSoulOwn(textOf(o));
      const base = nativeBotBase(o.base);
      const data = await withSelf(c, (bots, bot, author) => {
        const state = saveSoul(bots.botsDirectory, bot, { own, ...(base ? { base } : {}) }, { ...author, ...(o.note ? { note: o.note } : {}) });
        return { schemaVersion: 1 as const, fixed: state.fixed, own: state.own, version: state.version };
      });
      print(c, tools, data, `자율 영역을 바꿨습니다. 다음 차례부터 적용됩니다.\n\n${soulText(data)}`);
    });

  soul.command("add <line>").description("자율 영역 끝에 한 줄을 더한다")
    .option("--note <text>", "왜 더하는지 한 줄 (이력에 남는다)")
    .action(async (line: string, o: { note?: string }, c: Command) => {
      const added = line.trim();
      if (!added || /[\r\n]/.test(added)) invalid("더할 글을 한 줄로 주세요. 여러 줄은 relay self soul set --file을 씁니다.");
      const data = await withSelf(c, (bots, bot, author) => {
        const now = soulState(bots.botsDirectory, bot);
        const own = nativeBotSoulOwn(`${now.own.trimEnd()}${now.own.trim() ? "\n" : ""}${/^[-*#>]/.test(added) ? added : `- ${added}`}`);
        const state = saveSoul(bots.botsDirectory, bot, { own, base: now.version }, { ...author, ...(o.note ? { note: o.note } : {}) });
        return { schemaVersion: 1 as const, fixed: state.fixed, own: state.own, version: state.version };
      });
      print(c, tools, data, `자율 영역에 더했습니다. 다음 차례부터 적용됩니다.\n\n${soulText(data)}`);
    });

  soul.command("history").description("SOUL.md의 변경 이력").action(async (_o, c: Command) => {
    const data = await withSelf(c, (bots, bot) => ({ schemaVersion: 1 as const, items: soulHistory(bots.botsDirectory, bot) }));
    print(c, tools, data, historyText(data.items, "relay self soul restore <번호> (자율 영역만 그 판으로 돌아갑니다)"));
  });

  soul.command("show <rev>").description("이력의 한 판 보기").action(async (rev: string, _o, c: Command) => {
    const data = await withSelf(c, (bots, bot) => { const { text: _text, fixed, own, ...revision } = soulRevision(bots.botsDirectory, bot, nativeBotRevision(rev)); return { schemaVersion: 1 as const, revision, fixed, own }; });
    print(c, tools, data, `#${data.revision.rev} · ${when(data.revision.at)} · ${NATIVE_BOT_REVISION_BY_LABELS[data.revision.by]} — ${data.revision.note}\n\n${soulText({ fixed: data.fixed, own: data.own, version: data.revision.version })}`);
  });

  soul.command("restore <rev>").description("자율 영역을 이력의 한 판으로 되돌린다 (고정 영역은 바뀌지 않는다)").action(async (rev: string, _o, c: Command) => {
    const data = await withSelf(c, (bots, bot, author) => { const state = restoreSoul(bots.botsDirectory, bot, nativeBotRevision(rev), author); return { schemaVersion: 1 as const, fixed: state.fixed, own: state.own, version: state.version }; });
    print(c, tools, data, `자율 영역을 #${rev}의 것으로 되돌렸습니다.\n\n${soulText(data)}`);
  });

  // ── 기억 ──
  const scoped = (command: Command) => command
    .option("--project [folder]", "프로젝트 기억. 그 폴더를 맡은 봇들이 함께 본다 (비우면 이 차례의 작업 디렉토리나 하나뿐인 프로젝트 폴더). 명령의 끝에 적는다")
    .option("--room", "이 대화방에서 쌓은 당신의 기억 (대화방의 차례에서만)");
  const memory = scoped(self.command("memory").description("기억 파일 목록. 기본은 봇 기억이고 --project·--room으로 범위를 고른다. 버전을 --base로 주고 적으면 다른 세션의 글을 덮어쓰지 않는다"));
  memory.action(async (_o, c: Command) => {
    const data = await withSelf(c, (bots, bot) => { const place = placeFor(c, bots, bot, false); return { schemaVersion: 1 as const, scope: scopeName(place), files: filesIn(place.directory), others: othersOf(bots, bot, place) }; });
    const tail = data.others.length ? ["", "다른 범위", ...data.others.map((item) => `- ${item.label} · ${item.files}개 (${item.flag})`)] : [];
    print(c, tools, data, [...(data.files.length
      ? [`${labelOf(data.scope)} ${data.files.length}개`, ...data.files.map((file) => `- ${file.name} · ${file.size.toLocaleString("en-US")}바이트 · 버전 ${file.version}`), "", `읽기: relay self memory show <이름.md>${flagOf(data.scope)} · 적기: relay self memory write <이름.md> --file <파일> --base <버전>${flagOf(data.scope)}`]
      : [`아직 ${labelOf(data.scope)}이 없습니다. relay self memory write <이름.md> --file <파일>${flagOf(data.scope)} 로 적습니다.`]), ...tail].join("\n"));
  });

  scoped(memory.command("show <name>").description("기억 파일 하나와 그 버전")).action(async (name: string, _o, c: Command) => {
    const file = nativeBotMemoryName(name);
    const data = await withSelf(c, (bots, bot) => {
      const place = placeFor(c, bots, bot, false), state = memoryState(place, file);
      if (!state) throw new RelayError("NOT_FOUND", `${labelOf(scopeName(place))}에 이 파일이 없습니다: ${file}`, 3, 404);
      const run = memoryRun(bots, bot.id);
      if (place.kind !== "project" || place.id === othersProject(bots, bot)?.id) {
        noteRead(path.join(bots.botsDirectory, bot.id, "runs", run.id), place.id, file, state.version);
      }
      return { schemaVersion: 1 as const, scope: scopeName(place), name: file, ...state };
    });
    print(c, tools, data, `${data.name} · 버전 ${data.version}\n\n${data.text.trimEnd()}`);
  });

  scoped(memory.command("write <name>").description("기억 파일을 적는다. 있는 파일은 읽을 때 받은 버전을 --base로 줘야 바뀐다")
    .option("--file <path>", "적을 글이 든 UTF-8 파일").option("--text <text>", "적을 글")
    .option("--base <version>", "읽을 때 받은 버전 (새 파일은 new)").option("--note <text>", "왜 바꾸는지 한 줄 (이력에 남는다)"))
    .action(async (name: string, o: { file?: string; text?: string; base?: string; note?: string }, c: Command) => {
      const file = nativeBotMemoryName(name);
      const text = textOf(o);
      if (Array.from(text).length > MAX_NATIVE_BOT_MEMORY) invalid(`기억 파일은 ${MAX_NATIVE_BOT_MEMORY.toLocaleString("en-US")}자 이내여야 합니다.`);
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) invalid("제어 문자는 쓸 수 없습니다.");
      const base = nativeBotBase(o.base);
      const data = await withSelf(c, (bots, bot, author) => {
        const place = placeFor(c, bots, bot, true);
        return { scope: scopeName(place), ...saveMemory(place, file, text, { ...(base ? { base } : {}), need: true }, { ...author, ...(o.note ? { note: o.note } : {}) }) };
      });
      print(c, tools, { schemaVersion: 1, scope: data.scope, name: file, version: data.version }, `${labelOf(data.scope)}에 적었습니다: ${file} · 버전 ${data.version}`);
    });

  scoped(memory.command("rm <name>").description("기억 파일을 지운다 (이력에 남아 되돌릴 수 있다)")
    .requiredOption("--base <version>", "읽을 때 받은 버전"))
    .action(async (name: string, o: { base: string }, c: Command) => {
      const file = nativeBotMemoryName(name);
      const base = nativeBotBase(o.base)!;
      const data = await withSelf(c, (bots, bot, author) => { const place = placeFor(c, bots, bot, true); return { schemaVersion: 1 as const, scope: scopeName(place), name: file, removed: dropMemory(place, file, { base, need: true }, author) }; });
      print(c, tools, data, data.removed ? `기억을 지웠습니다: ${data.name} (되돌리기: relay self memory history ${data.name}${flagOf(data.scope)})` : `기억 파일이 없습니다: ${data.name}`);
    });

  scoped(memory.command("history <name>").description("기억 파일 하나의 변경 이력")).action(async (name: string, _o, c: Command) => {
    const file = nativeBotMemoryName(name);
    const data = await withSelf(c, (bots, bot) => { const place = placeFor(c, bots, bot, false); return { schemaVersion: 1 as const, scope: scopeName(place), name: file, items: memoryHistory(place, file) }; });
    print(c, tools, data, historyText(data.items, `relay self memory restore ${file} <번호>${flagOf(data.scope)}`));
  });

  scoped(memory.command("restore <name> <rev>").description("기억 파일을 이력의 한 판으로 되돌린다")).action(async (name: string, rev: string, _o, c: Command) => {
    const file = nativeBotMemoryName(name);
    const data = await withSelf(c, (bots, bot, author) => {
      const number = nativeBotRevision(rev), place = placeFor(c, bots, bot, true);
      memoryRevision(place, file, number);
      return { schemaVersion: 1 as const, scope: scopeName(place), name: file, version: restoreMemory(place, file, number, author).version };
    });
    print(c, tools, data, `기억을 #${rev}의 글로 되돌렸습니다: ${data.name} · 버전 ${data.version}`);
  });

  // ── 스킬 ──
  const skill = self.command("skill").description("주인이 이 봇에 배정한 스킬");
  skill.action(async (_o, c: Command) => {
    const data = await withSelf(c, (bots, bot) => {
      const names = assignedSkills(bots.botsDirectory, bot.id);
      return { schemaVersion: 1 as const, skills: listSkills(bots.botsDirectory).filter((item) => names.includes(item.name)).map(({ bots: _bots, ...item }) => item) };
    });
    print(c, tools, data, data.skills.length
      ? [`배정된 스킬 ${data.skills.length}개`, ...data.skills.map((item) => `- ${item.name}${item.description ? ` — ${item.description}` : ""}`)].join("\n")
      : "배정된 스킬이 없습니다. 주인이 Bots 앱에서 배정합니다.");
  });

  skill.command("add <folder>").description("사용자가 만들라고 한 스킬 폴더(SKILL.md가 든 폴더)를 Bots의 스킬 목록에 올리고 이 봇에 배정한다")
    .option("--replace", "같은 이름의 스킬이 있으면 바꾼다")
    .action(async (folder: string, o: { replace?: boolean }, c: Command) => {
      const data = await withSelf(c, (bots, bot) => {
        // 다른 봇도 쓰는 스킬은 봇이 바꿀 수 없다(주인이 Bots에서 고친다).
        const head = (() => { try { return skillHead(readFileSync(path.join(path.resolve(folder), "SKILL.md"), "utf8")).name ?? path.basename(path.resolve(folder)); } catch { return path.basename(path.resolve(folder)); } })();
        const taken = listSkills(bots.botsDirectory).find((item) => item.name === head);
        if (taken && o.replace && taken.bots.some((id) => id !== bot.id)) throw new RelayError("FORBIDDEN", `다른 봇도 쓰는 스킬은 봇이 바꿀 수 없습니다: ${head}. 다른 이름으로 만들거나 주인에게 요청하세요.`, 2, 403);
        const added = importSkill(bots.botsDirectory, folder, { replace: Boolean(o.replace) });
        const names = assignSkills(bots.botsDirectory, bot.id, [...assignedSkills(bots.botsDirectory, bot.id), added.name]);
        try { ensureHome(bots.botsDirectory, bot); } catch { /* 다음 차례 전에 다시 둔다 */ }
        return { schemaVersion: 1 as const, skill: { name: added.name, description: added.description, files: added.files }, assigned: names };
      });
      print(c, tools, data, `스킬을 등록하고 이 봇에 배정했습니다: ${data.skill.name} (파일 ${data.skill.files}개). 다음 차례부터 쓸 수 있습니다.`);
    });
}
