import path from "node:path";
import type { Command } from "commander";
import { NATIVE_BOT_LEVEL_HINTS, NATIVE_BOT_LEVEL_LABELS, NATIVE_BOT_LEVELS, parseNativeBotInput, type NativeBot, type NativeBotInput, type NativeBotView } from "@relay/core";
import { loadConfig } from "../../config";
import { openDatabase } from "../../db/database";
import { invalid, RelayError } from "../../errors";
import { createNativeBot, nativeBotList, nativeBotView, removeNativeBot, updateNativeBot } from "./api";
import { readSoul } from "./home";
import { createNativeBots, type NativeBots } from "./index";

// `relay bot`: 화면 없이 Relay 내장 봇을 만들고 권한을 바꾼다.
// 봇은 이 PC에서 돌므로 원격 모드에서도 이 PC의 저장소를 쓴다. 봇 자신은 이 명령을 쓸 수 없다(자기 권한을 바꾸지 못하게).

type Tools = { asciiJson: (value: unknown) => string };

const collect = (value: string, list: string[]) => [...list, value];
const print = (command: Command, tools: Tools, data: unknown, text: string): void =>
  void process.stdout.write(command.optsWithGlobals().json ? `${tools.asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));

/** 봇의 실행 안에서는 거절한다. 허락 규칙에서 빼는 것과 따로, 명령 쪽에서도 막는다. */
function refuseInsideBot(): void {
  if (process.env.RELAY_BOT_ID) throw new RelayError("FORBIDDEN", "봇은 relay bot 명령을 쓸 수 없습니다. 봇 설정은 주인이 Relay Chat의 봇 설정이나 터미널에서 바꿉니다.", 2, 403);
}

async function withBots<T>(command: Command, write: boolean, action: (bots: NativeBots) => T | Promise<T>): Promise<T> {
  refuseInsideBot();
  const config = loadConfig(command.optsWithGlobals().dataDir);
  const db = openDatabase(config, !write);
  // 실행기는 start()하지 않는다. 줄을 돌리는 것은 서버이고, 여기서는 멈출 때만 쓴다.
  try { return await action(createNativeBots(config, db, { launch: false })); } finally { db.close(); }
}

function resolveBot(bots: NativeBots, query: string): NativeBot {
  const exact = bots.store.find(query);
  if (exact) return exact;
  const all = bots.store.bots();
  const matches = all.filter((bot) => bot.name === query || (query.length >= 6 && bot.id.startsWith(query)));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) throw new RelayError("INVALID_ARGUMENT", `봇이 여럿과 겹칩니다. ID로 지정하세요: ${query}`, 2, 400, { matches: matches.map((bot) => bot.id) });
  throw new RelayError("NOT_FOUND", `봇을 찾을 수 없습니다: ${query}`, 3, 404);
}

/** 프로젝트 폴더는 절대 경로로 저장한다. 상대 경로는 지금 폴더를 기준으로 푼다. */
const folders = (values: string[]) => values.map((value) => path.resolve(value));

function budgetOf(value: string | undefined): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === "none" || value === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) invalid("--budget: 숫자(USD)나 none을 입력하세요.");
  return parsed;
}

const blank = (value: string | undefined) => (value === undefined ? undefined : value === "none" ? "" : value);

function line(bot: NativeBotView): string {
  const state = bot.enabled ? (bot.running ? `도는 중 ${bot.running}` : "켜짐") : "꺼짐";
  return `${bot.name} · ${NATIVE_BOT_LEVEL_LABELS[bot.level]} · ${state}${bot.model ? ` · ${bot.model}` : ""} · ID: ${bot.id}`;
}

function detail(bot: NativeBotView, soul?: string): string {
  const rows = [
    `${bot.name} · ID: ${bot.id}`,
    ...(bot.description ? [`- 설명: ${bot.description}`] : []),
    `- 상태: ${bot.enabled ? "켜짐" : "꺼짐"}${bot.running ? ` · 도는 중 ${bot.running}` : ""}`,
    `- 권한: ${NATIVE_BOT_LEVEL_LABELS[bot.level]} (${bot.level}) — ${NATIVE_BOT_LEVEL_HINTS[bot.level]}`,
    `- 모델: ${bot.model ?? "CLI 기본"}${bot.effort ? ` · effort ${bot.effort}` : ""}`,
    `- 프로젝트 폴더: ${bot.projectPaths.length ? "" : "없음"}`,
    ...bot.projectPaths.map((folder) => `  - ${folder}`),
    ...(bot.level === "work" ? [`- 더 허락한 명령: ${bot.allowedTools.length ? "" : "없음"}`, ...bot.allowedTools.map((rule) => `  - ${rule}`)] : []),
    ...(bot.budgetUsd !== null ? [`- 한 차례 비용 한도: $${bot.budgetUsd}`] : []),
    `- 집 폴더: ${bot.home}`,
  ];
  return soul === undefined ? rows.join("\n") : `${rows.join("\n")}\n\n── SOUL.md ──\n${soul.trimEnd()}`;
}

export function botCommands(program: Command, tools: Tools) {
  const bot = program.command("bot").description("Relay 내장 봇(Relay가 Claude Code를 직접 띄우는 봇) 만들기·고치기·지우기");

  bot.command("list").description("내장 봇 목록과 에이전트 CLI 상태")
    .action(async (_o, c: Command) => {
      const data = await withBots(c, false, (bots) => nativeBotList(bots));
      const cli = data.cli.ok ? `Claude Code ${data.cli.version ?? ""}`.trim() : `Claude Code를 쓸 수 없습니다: ${data.cli.reason ?? "확인 실패"}`;
      print(c, tools, data, [`Relay 봇 ${data.items.length}개 · ${cli}`, ...data.items.map((item) => `- ${line(item)}`),
        ...(data.items.length ? [] : ["봇이 없습니다. relay bot add <이름> 으로 만듭니다."])].join("\n"));
    });

  bot.command("show <bot>").description("봇 하나의 설정과 SOUL.md (ID나 이름)")
    .action(async (query: string, _o, c: Command) => {
      const data = await withBots(c, false, (bots) => {
        const found = resolveBot(bots, query);
        return { schemaVersion: 1 as const, bot: nativeBotView(bots, found, bots.store.liveCounts().get(found.id) ?? 0), soul: readSoulQuietly(bots, found) };
      });
      print(c, tools, data, detail(data.bot, data.soul));
    });

  bot.command("add <name>").description("봇 만들기. 권한 수준을 주지 않으면 작업(work)이다")
    .option("--description <text>", "맡은 일 한 줄")
    .option("--level <level>", `권한 수준: ${NATIVE_BOT_LEVELS.join(" | ")} (읽기 · 작업 · 전부)`)
    .option("--model <name>", "모델 (비우면 CLI 기본)")
    .option("--effort <level>", "추론 강도: low | medium | high | xhigh | max")
    .option("--project <path>", "봇이 읽고 고칠 프로젝트 폴더 (여러 번)", collect, [])
    .option("--allow <rule>", "더 허락할 도구 규칙, 예: \"Bash(git status *)\" (여러 번, 작업 수준에서 쓰임)", collect, [])
    .option("--budget <usd>", "한 차례에 쓸 수 있는 추정 비용(USD)")
    .option("--disabled", "꺼 둔 채로 만들기")
    .action(async (name: string, o: { description?: string; level?: string; model?: string; effort?: string; project: string[]; allow: string[]; budget?: string; disabled?: boolean }, c: Command) => {
      const input = parseNativeBotInput({
        name, description: o.description ?? "", level: o.level ?? "work", model: o.model ?? null, effort: o.effort ?? null,
        projectPaths: folders(o.project), allowedTools: o.allow, budgetUsd: budgetOf(o.budget) ?? null, enabled: !o.disabled,
      }) as NativeBotInput;
      const data = await withBots(c, true, (bots) => ({ schemaVersion: 1 as const, bot: nativeBotView(bots, createNativeBot(bots, input)) }));
      print(c, tools, data, `봇을 만들었습니다.\n${detail(data.bot)}\n\nRelay Chat의 봇 목록에 나옵니다. 성격과 규칙은 집 폴더의 SOUL.md에 적습니다.`);
    });

  bot.command("edit <bot>").description("봇 고치기 (ID나 이름). 준 항목만 바뀐다")
    .option("--name <name>", "이름")
    .option("--description <text>", "맡은 일 한 줄 (none은 비움)")
    .option("--level <level>", `권한 수준: ${NATIVE_BOT_LEVELS.join(" | ")}`)
    .option("--model <name>", "모델 (none은 CLI 기본)")
    .option("--effort <level>", "추론 강도 (none은 비움)")
    .option("--project <path>", "프로젝트 폴더 목록을 이 값들로 바꿈 (여러 번)", collect, [])
    .option("--add-project <path>", "프로젝트 폴더 더하기 (여러 번)", collect, [])
    .option("--remove-project <path>", "프로젝트 폴더 빼기 (여러 번)", collect, [])
    .option("--no-projects", "프로젝트 폴더를 모두 비움")
    .option("--allow <rule>", "허락 규칙 목록을 이 값들로 바꿈 (여러 번)", collect, [])
    .option("--add-allow <rule>", "허락 규칙 더하기 (여러 번)", collect, [])
    .option("--remove-allow <rule>", "허락 규칙 빼기 (여러 번)", collect, [])
    .option("--no-allows", "허락 규칙을 모두 비움")
    .option("--budget <usd>", "한 차례 비용 한도 (none은 묶지 않음)")
    .option("--enable", "켜기").option("--disable", "끄기 (도는 차례는 멈춘다)")
    .action(async (query: string, o: {
      name?: string; description?: string; level?: string; model?: string; effort?: string; project: string[]; addProject: string[]; removeProject: string[]; projects: boolean;
      allow: string[]; addAllow: string[]; removeAllow: string[]; allows: boolean; budget?: string; enable?: boolean; disable?: boolean;
    }, c: Command) => {
      if (o.enable && o.disable) invalid("--enable과 --disable은 함께 쓸 수 없습니다.");
      const data = await withBots(c, true, (bots) => {
        const current = resolveBot(bots, query);
        const merged = (base: string[], replace: string[], add: string[], remove: string[], clear: boolean) => {
          if (!clear && !replace.length && !add.length && !remove.length) return undefined;
          const start = clear ? [] : replace.length ? replace : base;
          return [...new Set([...start, ...add])].filter((item) => !remove.includes(item));
        };
        const projects = merged(current.projectPaths, folders(o.project), folders(o.addProject), folders(o.removeProject), o.projects === false);
        const allows = merged(current.allowedTools, o.allow, o.addAllow, o.removeAllow, o.allows === false);
        const budget = budgetOf(o.budget);
        const raw: Record<string, unknown> = {
          ...(o.name !== undefined ? { name: o.name } : {}),
          ...(o.description !== undefined ? { description: blank(o.description) } : {}),
          ...(o.level !== undefined ? { level: o.level } : {}),
          ...(o.model !== undefined ? { model: blank(o.model) || null } : {}),
          ...(o.effort !== undefined ? { effort: blank(o.effort) || null } : {}),
          ...(projects ? { projectPaths: projects } : {}),
          ...(allows ? { allowedTools: allows } : {}),
          ...(budget !== undefined ? { budgetUsd: budget } : {}),
          ...(o.enable ? { enabled: true } : o.disable ? { enabled: false } : {}),
        };
        if (!Object.keys(raw).length) invalid("바꿀 항목을 하나 이상 주세요. relay bot edit --help");
        // null은 「비움」이다. 검사 함수는 undefined만 「주지 않음」으로 본다.
        const updated = updateNativeBot(bots, current.id, parseNativeBotInput(raw, true));
        return { schemaVersion: 1 as const, bot: nativeBotView(bots, updated, bots.store.liveCounts().get(updated.id) ?? 0) };
      });
      print(c, tools, data, `봇을 고쳤습니다. 다음 차례부터 적용됩니다.\n${detail(data.bot)}`);
    });

  bot.command("rm <bot>").description("봇 지우기 (ID나 이름). 도는 차례를 멈추고 봇과 실행 기록을 지운다. 성격(SOUL.md)과 기억은 남긴다")
    .option("--purge", "집 폴더(SOUL.md·기억)까지 지움")
    .action(async (query: string, o: { purge?: boolean }, c: Command) => {
      const data = await withBots(c, true, (bots) => {
        const found = resolveBot(bots, query);
        return { schemaVersion: 1 as const, id: found.id, name: found.name, ...removeNativeBot(bots, found.id, Boolean(o.purge)) };
      });
      print(c, tools, data, `봇을 지웠습니다: ${data.name} (${data.id})\n${data.purged ? "집 폴더도 지웠습니다." : `성격과 기억은 남겼습니다: ${data.home}`}`);
    });
}

function readSoulQuietly(bots: NativeBots, bot: NativeBot): string {
  try { return readSoul(bots.botsDirectory, bot); } catch { return ""; }
}
