import { readFileSync } from "node:fs";
import path from "node:path";
import { Option, type Command } from "commander";
import {
  AGENDA_STATES, botScheduleRuleLabel, botScheduleTimeLabel, parseBotScheduleInput, TASK_STATUS_LABELS, TASK_STATUSES, WEEKDAY_LABELS, type BotSchedule, type BotScheduleInput, type BotScheduleRoom, type BotScheduleRule, type BotScheduleView, type ChatRoom, type ChatRoomsResponse,
  NATIVE_BOT_EFFORTS, NATIVE_BOT_ENGINE_FEATURES, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINES, NATIVE_BOT_LEVEL_HINTS, NATIVE_BOT_LEVEL_LABELS, NATIVE_BOT_LEVELS, NATIVE_BOT_REVISION_BY_LABELS, nativeBotCanAsk, nativeBotEngineNote, nativeBotMcpServers, nativeBotRevision, nativeBotSkillName, parseNativeBotInput, parseNativeBotSoul, type NativeBot, type NativeBotInput, type NativeBotView,
} from "@relay/core";
import { ChatLink } from "../../chat/chat-link";
import { loadConfig } from "../../config";
import { invalid, RelayError } from "../../errors";
import { accessCommands } from "./access-cli";
import { createNativeBot, createSchedule, nativeBotList, nativeBotView, removeNativeBot, runScheduleNow, updateNativeBot } from "./api";
import { ensureHome, readSoul, remembers } from "./home";
import { withNativeBots, type NativeBots } from "./index";
import { checkOwnReach, soulAuthor } from "./own-reach";
import { restoreSoul, saveSoul, soulHistory, soulState } from "./self";
import { assignSkills, assignedSkills, importSkill, listSkills, removeSkill } from "./skills";
import { memoryRun, turnBotId, turnRoom } from "./turn";

// `relay bot`: 화면 없이 Relay 내장 봇을 만들고 권한을 바꾼다.
// 봇은 이 PC에서 돌므로 원격 모드에서도 이 PC의 저장소를 쓴다.
// 봇도 자기 차례에서 이 명령을 쓴다. 다만 대화방에서는 봇들이 스스로 일을 이어 가므로, 거기서 만든 봇은 꺼진 채로 두고 사용자가 켜야(동의해야) 일한다.
// 자기 자신에게 준 권한과 고정 영역은 어디서 부르든 넓히거나 바꾸지 못한다(own-reach).

type Tools = { asciiJson: (value: unknown) => string };

const collect = (value: string, list: string[]) => [...list, value];
const print = (command: Command, tools: Tools, data: unknown, text: string): void =>
  void process.stdout.write(command.optsWithGlobals().json ? `${tools.asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));

async function withBots<T>(command: Command, write: boolean, action: (bots: NativeBots) => T | Promise<T>): Promise<T> {
  const config = loadConfig(command.optsWithGlobals().dataDir);
  // 실행기는 start()하지 않는다. 줄을 돌리는 것은 서버이고, 여기서는 멈출 때만 쓴다.
  return withNativeBots(config, write, (bots) => action(bots));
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

/** MCP 설정은 파일로 받는다(비밀이 들 수 있어 명령 줄에 적지 않는다). none은 비움이다. */
function mcpOf(file: string | undefined): string | undefined {
  if (file === undefined) return undefined;
  if (file === "none") return "";
  try { return readFileSync(path.resolve(file), "utf8").replace(/^\uFEFF/, ""); } catch { return invalid(`파일을 읽을 수 없습니다: ${file}`); }
}

const blank = (value: string | undefined) => (value === undefined ? undefined : value === "none" ? "" : value);

function line(bot: NativeBotView): string {
  const state = bot.enabled ? (bot.running ? `도는 중 ${bot.running}` : "켜짐") : "꺼짐";
  return `${bot.name} · ${NATIVE_BOT_ENGINE_LABELS[bot.engine]} · ${NATIVE_BOT_LEVEL_LABELS[bot.level]} · ${state}${bot.model ? ` · ${bot.model}` : ""} · ID: ${bot.id}`;
}

function detail(bot: NativeBotView, soul?: string): string {
  const features = NATIVE_BOT_ENGINE_FEATURES[bot.engine];
  const note = nativeBotEngineNote(bot.engine, bot.level);
  const servers = nativeBotMcpServers(bot.mcp);
  const rows = [
    `${bot.name} · ID: ${bot.id}`,
    ...(bot.description ? [`- 설명: ${bot.description}`] : []),
    `- 상태: ${bot.enabled ? "켜짐" : "꺼짐"}${bot.running ? ` · 도는 중 ${bot.running}` : ""}`,
    `- 권한: ${NATIVE_BOT_LEVEL_LABELS[bot.level]} (${bot.level}) — ${NATIVE_BOT_LEVEL_HINTS[bot.level]}`,
    `- 에이전트: ${NATIVE_BOT_ENGINE_LABELS[bot.engine]} (${bot.engine})${note ? ` — ${note}` : ""}`,
    `- 모델: ${bot.model ?? "CLI 기본"}${bot.effort ? ` · 추론 강도 ${bot.effort}` : ""}`,
    `- 프로젝트 폴더: ${bot.projectPaths.length ? "" : "없음"}`,
    ...bot.projectPaths.map((folder) => `  - ${folder}`),
    ...(bot.level === "work" && features.rules ? [`- 더 허락한 명령: ${bot.allowedTools.length ? "" : "없음"}`, ...bot.allowedTools.map((rule) => `  - ${rule}`)] : []),
    ...(bot.level !== "full" && nativeBotCanAsk(bot.engine, bot.level) ? [`- 화면에서 허락받기: ${bot.ask ? "켜짐" : "꺼짐"}`] : []),
    ...(features.mcp && servers.length ? [`- MCP 서버: ${servers.join(", ")}${bot.level === "read" ? " (읽기 수준에서는 붙이지 않음)" : ""}`] : []),
    ...(bot.skills?.length ? [`- 스킬: ${bot.skills.join(", ")}`] : []),
    `- 집 폴더: ${bot.home}`,
  ];
  return soul === undefined ? rows.join("\n") : `${rows.join("\n")}\n\n── SOUL.md ──\n${soul.trimEnd()}`;
}

export function botCommands(program: Command, tools: Tools) {
  const bot = program.command("bot").description("Relay 내장 봇(Relay가 Claude Code·Codex·Antigravity·Grok을 직접 띄우는 봇) 만들기·고치기·지우기");

  bot.command("list").description("내장 봇 목록과 에이전트 CLI 상태")
    .action(async (_o, c: Command) => {
      const data = await withBots(c, false, (bots) => nativeBotList(bots));
      const engines = data.engines.map((item) => `${NATIVE_BOT_ENGINE_LABELS[item.engine]} ${item.ok ? item.version ?? "" : "없음"}`.trim()).join(" · ");
      const used = new Set(data.items.map((item) => item.engine));
      const broken = data.engines.filter((item) => !item.ok && used.has(item.engine)).map((item) => `! ${item.reason ?? `${NATIVE_BOT_ENGINE_LABELS[item.engine]} 확인 실패`}`);
      print(c, tools, data, [`Relay 봇 ${data.items.length}개 · ${engines}`, ...broken, ...data.items.map((item) => `- ${line(item)}`),
        ...(data.items.length ? [] : ["봇이 없습니다. relay bot add <이름> 으로 만듭니다."])].join("\n"));
    });

  bot.command("models [engine]").description("에이전트마다 쓸 수 있는 모델과 추론 강도 (토큰을 쓰지 않는다)")
    .action(async (engine: string | undefined, _o, c: Command) => {
      const picked = NATIVE_BOT_ENGINES.find((item) => item === engine);
      if (engine !== undefined && !picked) invalid(`에이전트: ${NATIVE_BOT_ENGINES.join(" | ")} 가운데 하나여야 합니다.`);
      const data = await withBots(c, false, async (bots) => ({ schemaVersion: 1 as const, engines: picked ? [await bots.adapter.catalog.models(picked)] : await bots.adapter.catalog.allModels() }));
      print(c, tools, data, data.engines.map((item) => [`${NATIVE_BOT_ENGINE_LABELS[item.engine]} (${item.engine})${item.base.label ? ` · 기본 ${item.base.label}` : ""}`,
        ...item.models.map((model) => `- ${model.id}${model.label === model.id ? "" : ` · ${model.label}`}${model.efforts.length ? ` · 추론 강도 ${model.efforts.join("·")}` : ""}`),
        ...(item.error ? [`! ${item.error}`] : [])].join("\n")).join("\n\n"));
    });

  bot.command("show <bot>").description("봇 하나의 설정과 SOUL.md (ID나 이름)")
    .action(async (query: string, _o, c: Command) => {
      const data = await withBots(c, false, (bots) => {
        const found = resolveBot(bots, query);
        return { schemaVersion: 1 as const, bot: nativeBotView(bots, found, bots.store.liveCounts().get(found.id) ?? 0), soul: readSoulQuietly(bots, found) };
      });
      print(c, tools, data, detail(data.bot, data.soul));
    });

  bot.command("add <name>").description("봇 만들기. 기본은 전체 액세스(full), --ask 또는 --allow를 주면 작업(work)")
    .option("--description <text>", "맡은 일 한 줄")
    .option("--level <level>", `권한 수준: ${NATIVE_BOT_LEVELS.join(" | ")} (플랜 · 작업 · 전체 액세스)`)
    .option("--engine <engine>", `에이전트: ${NATIVE_BOT_ENGINES.join(" | ")} (기본 claude, 만든 뒤에는 바꿀 수 없다)`)
    .option("--model <name>", "모델 (비우면 CLI 기본. 목록은 relay bot models)")
    .option("--effort <level>", `추론 강도: ${NATIVE_BOT_EFFORTS.join(" | ")} (모델마다 받는 값이 다르다)`)
    .option("--project <path>", "봇이 읽고 고칠 프로젝트 폴더 (여러 번)", collect, [])
    .option("--allow <rule>", "더 허락할 도구 규칙, 예: \"Bash(git status *)\" (여러 번, 작업 수준에서 쓰임)", collect, [])
    .option("--mcp-file <path>", "MCP 서버 설정 JSON 파일 ({ \"mcpServers\": {…} }, Claude Code 봇만)")
    .option("--ask", "허락하지 않은 일을 하려 할 때 채팅 화면에서 물어봄 (기본은 묻지 않고 거부)")
    .option("--disabled", "꺼 둔 채로 만들기")
    .action(async (name: string, o: { ask?: boolean; description?: string; level?: string; engine?: string; model?: string; effort?: string; project: string[]; allow: string[]; mcpFile?: string; disabled?: boolean }, c: Command) => {
      const input = parseNativeBotInput({
        name, description: o.description ?? "", engine: o.engine ?? "claude", level: o.level, model: o.model ?? null, effort: o.effort ?? null,
        projectPaths: folders(o.project), allowedTools: o.allow, mcp: mcpOf(o.mcpFile) ?? "", ask: Boolean(o.ask), enabled: !o.disabled,
      }) as NativeBotInput;
      let waits = false;
      const data = await withBots(c, true, (bots) => {
        waits = turnRoom(bots) !== null;
        return { schemaVersion: 1 as const, bot: nativeBotView(bots, createNativeBot(bots, waits ? { ...input, enabled: false } : input)), ...(waits ? { needsConsent: true } : {}) };
      });
      print(c, tools, data, waits
        ? `봇을 꺼진 채로 만들었습니다. 대화방에서 만든 봇은 사용자가 Bots에서 켜야 일합니다. 왜 필요한지 적어 켜 달라고 청하고, 켜진 뒤에 \`relay room invite\`로 들이세요.\n${detail(data.bot)}`
        : `봇을 만들었습니다.\n${detail(data.bot)}\n\nRelay Chat의 봇 목록에 나옵니다. 성격과 규칙(SOUL.md)은 Bots 앱의 성격 탭이나 relay bot soul 로 고칩니다.`);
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
    .option("--mcp-file <path>", "MCP 서버 설정 JSON 파일 (none은 비움)")
    .option("--ask", "허락하지 않은 일을 하려 할 때 채팅 화면에서 물어봄").option("--no-ask", "묻지 않고 거부함")
    .option("--enable", "켜기").option("--disable", "끄기 (도는 차례는 멈춘다)")
    .action(async (query: string, o: {
      ask?: boolean;
      name?: string; description?: string; level?: string; model?: string; effort?: string; project: string[]; addProject: string[]; removeProject: string[]; projects: boolean;
      allow: string[]; addAllow: string[]; removeAllow: string[]; allows: boolean; mcpFile?: string; enable?: boolean; disable?: boolean;
    }, c: Command) => {
      if (o.enable && o.disable) invalid("--enable과 --disable은 함께 쓸 수 없습니다.");
      const data = await withBots(c, true, (bots) => {
        const current = resolveBot(bots, query);
        if (o.enable && !current.enabled && turnRoom(bots)) throw new RelayError("FORBIDDEN", `꺼 둔 봇은 대화방에서 켤 수 없습니다. 사용자에게 Bots에서 「${current.name}」을(를) 켜 달라고 청하세요.`, 2, 403);
        const merged = (base: string[], replace: string[], add: string[], remove: string[], clear: boolean) => {
          if (!clear && !replace.length && !add.length && !remove.length) return undefined;
          const start = clear ? [] : replace.length ? replace : base;
          return [...new Set([...start, ...add])].filter((item) => !remove.includes(item));
        };
        const projects = merged(current.projectPaths, folders(o.project), folders(o.addProject), folders(o.removeProject), o.projects === false);
        const allows = merged(current.allowedTools, o.allow, o.addAllow, o.removeAllow, o.allows === false);
        const mcp = mcpOf(o.mcpFile);
        const raw: Record<string, unknown> = {
          ...(o.name !== undefined ? { name: o.name } : {}),
          ...(o.description !== undefined ? { description: blank(o.description) } : {}),
          ...(o.level !== undefined ? { level: o.level } : {}),
          ...(o.model !== undefined ? { model: blank(o.model) || null } : {}),
          ...(o.effort !== undefined ? { effort: blank(o.effort) || null } : {}),
          ...(projects ? { projectPaths: projects } : {}),
          ...(allows ? { allowedTools: allows } : {}),
          ...(mcp !== undefined ? { mcp } : {}),
          ...(o.ask !== undefined ? { ask: o.ask } : {}),
          ...(o.enable ? { enabled: true } : o.disable ? { enabled: false } : {}),
        };
        if (!Object.keys(raw).length) invalid("바꿀 항목을 하나 이상 주세요. relay bot edit --help");
        // null은 「비움」이다. 검사 함수는 undefined만 「주지 않음」으로 본다.
        const patch = parseNativeBotInput(raw, true);
        checkOwnReach(current, patch);
        const updated = updateNativeBot(bots, current.id, patch);
        return { schemaVersion: 1 as const, bot: nativeBotView(bots, updated, bots.store.liveCounts().get(updated.id) ?? 0) };
      });
      print(c, tools, data, `봇을 고쳤습니다. 다음 차례부터 적용됩니다.\n${detail(data.bot)}`);
    });

  scheduleCommands(bot, tools);

  bot.command("soul <bot>").description("봇의 SOUL.md 보기·고치기·되돌리기 (ID나 이름). 파일을 직접 고치면 고정 영역은 되돌려지므로 여기서 고친다")
    .option("--file <path>", "SOUL.md 전체를 이 파일의 글로 바꾼다 (relay:self 줄 아래는 봇이 다듬는 자율 영역)")
    .option("--fixed-file <path>", "고정 영역만 이 파일의 글로 바꾼다 (자율 영역은 그대로)")
    .option("--history", "변경 이력 보기").option("--restore <rev>", "이력의 한 판으로 되돌린다")
    .action(async (query: string, o: { file?: string; fixedFile?: string; history?: boolean; restore?: string }, c: Command) => {
      if ([o.file, o.fixedFile, o.history, o.restore].filter((item) => item !== undefined).length > 1) invalid("--file·--fixed-file·--history·--restore는 하나만 줄 수 있습니다.");
      const fileText = (file: string) => { try { return readFileSync(path.resolve(file), "utf8").replace(/^\uFEFF/, ""); } catch { return invalid(`파일을 읽을 수 없습니다: ${file}`); } };
      const data = await withBots(c, false, (bots) => {
        const found = resolveBot(bots, query);
        const caller = turnBotId();
        if (caller) {
          const run = memoryRun(bots, caller);
          if (!remembers(run.bot ?? bots.store.bot(caller)!)) throw new RelayError("FORBIDDEN", "이 차례의 자율 지침은 읽기 전용입니다.", 2, 403);
        }
        if (o.history) return { schemaVersion: 1 as const, id: found.id, name: found.name, items: soulHistory(bots.botsDirectory, found), version: null };
        const author = soulAuthor(bots, found);
        const state = o.restore !== undefined ? restoreSoul(bots.botsDirectory, found, nativeBotRevision(o.restore), author)
          : o.file !== undefined ? saveSoul(bots.botsDirectory, found, parseNativeBotSoul({ text: fileText(o.file) }), author)
          : o.fixedFile !== undefined ? saveSoul(bots.botsDirectory, found, { fixed: parseNativeBotSoul({ fixed: fileText(o.fixedFile), own: "" }).fixed }, author)
          : soulState(bots.botsDirectory, found);
        return { schemaVersion: 1 as const, id: found.id, name: found.name, fixed: state.fixed, own: state.own, version: state.version };
      });
      if (data.version === null) return print(c, tools, data, data.items.length
        ? [`${data.name}의 SOUL.md 변경 이력 ${data.items.length}건`, ...data.items.map((item) => `- #${item.rev} · ${new Date(item.at).toLocaleString("ko-KR")} · ${NATIVE_BOT_REVISION_BY_LABELS[item.by]} — ${item.note}`)].join("\n") : "변경 이력이 없습니다.");
      print(c, tools, data, [`${data.name} · SOUL.md 버전 ${data.version}`, "", "── 고정 영역 ──", data.fixed.trimEnd() || "(비어 있음)", "", "── 자율 영역 (봇이 relay self soul로 다듬습니다) ──", data.own.trimEnd() || "(비어 있음)"].join("\n"));
    });

  accessCommands(bot, { asciiJson: tools.asciiJson, resolveBot });

  const skill = bot.command("skill").description("Bots의 스킬: 보관함에 들이고 봇에 배정한다");
  skill.command("list").description("스킬 목록과 배정된 봇").action(async (_o, c: Command) => {
    const data = await withBots(c, false, (bots) => ({ schemaVersion: 1 as const, skills: listSkills(bots.botsDirectory), names: Object.fromEntries(bots.store.bots().map((item) => [item.id, item.name])) }));
    print(c, tools, data, data.skills.length
      ? [`스킬 ${data.skills.length}개`, ...data.skills.map((item) => `- ${item.name}${item.description ? ` — ${item.description}` : ""}${item.bots.length ? ` · 배정: ${item.bots.map((id) => data.names[id] ?? id).join(", ")}` : ""}`)].join("\n")
      : "스킬이 없습니다. relay bot skill add <SKILL.md가 든 폴더> 로 들입니다.");
  });
  skill.command("add <folder>").description("스킬 폴더(SKILL.md가 든 폴더)를 보관함에 들인다")
    .option("--name <name>", "스킬 이름 (비우면 머리말의 name, 없으면 폴더 이름)").option("--replace", "같은 이름의 스킬이 있으면 바꾼다")
    .action(async (folder: string, o: { name?: string; replace?: boolean }, c: Command) => {
      if (o.replace && turnBotId()) invalid("공유 스킬 교체는 사용자가 직접 검토해야 합니다.");
      const data = await withBots(c, false, (bots) => ({ schemaVersion: 1 as const, skill: importSkill(bots.botsDirectory, folder, { ...(o.name ? { name: o.name } : {}), replace: Boolean(o.replace) }) }));
      print(c, tools, data, `스킬을 들였습니다: ${data.skill.name} (파일 ${data.skill.files}개). relay bot skill assign <봇> ${data.skill.name} 으로 배정합니다.`);
    });
  skill.command("assign <bot> [names...]").description("봇에 배정할 스킬을 이 이름들로 바꾼다 (이름을 주지 않으면 모두 푼다)")
    .action(async (query: string, names: string[], _o, c: Command) => {
      const data = await withBots(c, false, (bots) => {
        const found = resolveBot(bots, query);
        if (turnBotId()) invalid("스킬 배정은 relay inventory install --file로 채팅에서 요청하거나 plan으로 제안하세요.");
        const assigned = assignSkills(bots.botsDirectory, found.id, names.map((name) => nativeBotSkillName(name)));
        try { ensureHome(bots.botsDirectory, found); } catch { /* 다음 차례 전에 다시 둔다 */ }
        return { schemaVersion: 1 as const, id: found.id, name: found.name, skills: assigned };
      });
      print(c, tools, data, `${data.name}에 배정한 스킬: ${data.skills.length ? data.skills.join(", ") : "없음"}. 다음 차례부터 적용됩니다.`);
    });
  skill.command("rm <name>").description("스킬을 보관함에서 지우고 모든 봇의 배정에서 뺀다").action(async (name: string, _o, c: Command) => {
    if (turnBotId()) invalid("공유 스킬 삭제는 사용자가 직접 검토해야 합니다.");
    const data = await withBots(c, false, (bots) => ({ schemaVersion: 1 as const, name, removed: removeSkill(bots.botsDirectory, nativeBotSkillName(name)), left: bots.store.bots().map((item) => item.id).filter((id) => assignedSkills(bots.botsDirectory, id).length).length }));
    print(c, tools, data, data.removed ? `스킬을 지웠습니다: ${data.name}` : `스킬을 찾을 수 없습니다: ${data.name}`);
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

type ScheduleFlags = { title?: string; text?: string; textFile?: string; daily?: string; days?: string; every?: string; at?: string; onTask?: string; project?: string; onAgenda?: string; agendaRoom?: string; beforeEvent?: string; keep?: boolean; enable?: boolean; disable?: boolean; room?: string; roomManager?: boolean; /** 2.8.0의 옛 이름. */ roomHost?: boolean };

/** 이름이나 ID로 대화방 하나를 찾는다. here면 이 PC의 봇이 도는 방만 본다. */
async function findRoom(command: Command, query: string, here: boolean): Promise<ChatRoom> {
  const config = loadConfig(command.optsWithGlobals().dataDir);
  if (!config.chat) invalid("대화방은 채팅을 서버 저장소에 두는 PC에서만 씁니다.");
  const link = new ChatLink(config);
  const { items } = await link.read<ChatRoomsResponse>(`/api/v1/chats/rooms${here ? `?device=${encodeURIComponent(link.deviceId)}` : ""}`);
  const matches = items.filter((item) => item.id === query || item.name === query);
  if (matches.length !== 1) throw new RelayError("NOT_FOUND", matches.length ? `이름이 같은 대화방이 여럿입니다. ID로 정해 주세요: ${matches.map((item) => item.id).join(", ")}` : `${here ? "이 PC의 " : ""}대화방을 찾을 수 없습니다: ${query}`, 3, 404);
  return matches[0]!;
}

/** `--room <방>`이 가리키는 대화방. 지금의 스페이스와 작업 디렉토리를 함께 적어 두어, 그 위치가 바뀌면 다시 확인하기 전에는 돌지 않게 한다. */
async function roomOf(command: Command, o: ScheduleFlags): Promise<BotScheduleRoom | undefined> {
  if (o.room === undefined) { if (o.roomManager || o.roomHost) invalid("--room-manager는 --room과 함께 씁니다."); return undefined; }
  const found = await findRoom(command, o.room, true);
  return { id: found.id, name: found.name, target: o.roomManager || o.roomHost ? "host" : "bot", spaceId: found.space?.id ?? null, workDir: found.space?.workDir ?? null };
}

/** 「평일」「월,수,금」「토일」을 요일 번호로. */
function daysOf(value: string): number[] {
  const word = value.replace(/[\s,·]/g, "");
  if (word === "매일") return [];
  if (word === "평일") return [1, 2, 3, 4, 5];
  if (word === "주말") return [0, 6];
  const days = Array.from(word).map((letter) => (WEEKDAY_LABELS as readonly string[]).indexOf(letter));
  if (!days.length || days.includes(-1)) invalid("--days: 평일·주말·매일이나 월,수,금 꼴로 적어 주세요.");
  return days;
}

function minutesOf(value: string, flag = "--every"): number {
  const match = /^(\d+)\s*(m|분|h|시간|d|일)?$/.exec(value.trim());
  if (!match) invalid(`${flag}: 30m, 2h, 1d 꼴로 적어 주세요.`);
  return Number(match![1]) * (["h", "시간"].includes(match![2] ?? "") ? 60 : ["d", "일"].includes(match![2] ?? "") ? 1_440 : 1);
}

/** 「review,done」「검토·완료」를 정해 둔 값으로. */
function wordsOf<T extends string>(value: string, all: readonly T[], names: Record<string, T>, message: string): T[] {
  const words = value.split(/[,·]/).map((word) => word.trim()).filter(Boolean), found = words.flatMap((word) => all.find((item) => item === word) ?? names[word.replace(/\s+/g, "")] ?? []);
  if (!words.length || found.length !== words.length) invalid(message);
  return found;
}
const TASK_WORDS = Object.fromEntries(TASK_STATUSES.map((status) => [TASK_STATUS_LABELS[status].replace(/\s+/g, ""), status]));
const AGENDA_WORDS = { opened: "open", 열림: "open", closed: "done", 끝남: "done" } as const;

async function ruleOf(command: Command, o: ScheduleFlags): Promise<BotScheduleRule | undefined> {
  if ([o.daily, o.every, o.at, o.onTask, o.onAgenda, o.beforeEvent].filter((item) => item !== undefined).length > 1) invalid("--daily·--every·--at·--on-task·--on-agenda·--before-event는 하나만 줄 수 있습니다.");
  if (o.days !== undefined && o.daily === undefined) invalid("--days는 --daily와 함께 씁니다.");
  if (o.project !== undefined && o.onTask === undefined) invalid("--project는 --on-task와 함께 씁니다.");
  if (o.agendaRoom !== undefined && o.onAgenda === undefined) invalid("--agenda-room은 --on-agenda와 함께 씁니다.");
  if (o.onTask !== undefined) return { kind: "event", on: { type: "task", statuses: wordsOf(o.onTask, TASK_STATUSES, TASK_WORDS, `--on-task: ${TASK_STATUSES.join(",")} 가운데 하나 이상을 적어 주세요.`), project: o.project?.trim() || null } };
  if (o.onAgenda !== undefined) {
    const states = wordsOf(o.onAgenda, AGENDA_STATES, AGENDA_WORDS, "--on-agenda: open(열릴 때)·done(끝날 때) 가운데 하나 이상을 적어 주세요.");
    const room = o.agendaRoom === undefined ? null : await findRoom(command, o.agendaRoom, false);
    return { kind: "event", on: { type: "agenda", states, room: room && { id: room.id, name: room.name } } };
  }
  if (o.beforeEvent !== undefined) return { kind: "event", on: { type: "calendar", before: minutesOf(o.beforeEvent, "--before-event") } };
  if (o.daily !== undefined) return { kind: "daily", time: /^\d:/.test(o.daily) ? `0${o.daily}` : o.daily, days: o.days === undefined ? [] : daysOf(o.days) };
  if (o.every !== undefined) return { kind: "every", minutes: minutesOf(o.every) };
  if (o.at === undefined) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(o.at.trim());
  if (!match) invalid("--at: \"2026-12-24 09:00\" 꼴로 적어 주세요.");
  const [, year, month, day, hour, minute] = match!.map(Number) as number[];
  return { kind: "once", at: new Date(year!, month! - 1, day!, hour!, minute!).getTime() };
}

function scheduleText(o: ScheduleFlags): string | undefined {
  if (o.text !== undefined && o.textFile !== undefined) invalid("--text와 --text-file은 함께 쓸 수 없습니다.");
  if (o.textFile === undefined) return o.text;
  try { return readFileSync(path.resolve(o.textFile), "utf8").replace(/^\uFEFF/, ""); } catch { return invalid(`파일을 읽을 수 없습니다: ${o.textFile}`); }
}

async function scheduleBody(command: Command, o: ScheduleFlags): Promise<Record<string, unknown>> {
  if (o.enable && o.disable) invalid("--enable과 --disable은 함께 쓸 수 없습니다.");
  const rule = await ruleOf(command, o);
  const text = scheduleText(o);
  return {
    ...(o.title !== undefined ? { title: o.title } : {}), ...(text !== undefined ? { text } : {}), ...(rule ? { rule } : {}),
    ...(o.keep !== undefined ? { keep: o.keep } : {}), ...(o.enable ? { enabled: true } : o.disable ? { enabled: false } : {}),
  };
}

function scheduleLine(item: BotScheduleView, botName: string): string {
  const waiting = item.waiting?.count ? `모인 일 ${item.waiting.count}건${item.waiting.resumeAt ? `, ${botScheduleTimeLabel(item.waiting.resumeAt)}에 다시` : ""}` : "기다리는 중";
  const state = item.running ? "도는 중" : item.rule.kind === "event" ? (item.enabled ? waiting : "꺼짐") : item.nextAt !== null ? `다음 ${botScheduleTimeLabel(item.nextAt)}` : item.rule.kind === "once" && item.lastAt !== null ? "마침" : "꺼짐";
  const where = item.room ? ` · 대화방 「${item.room.name || item.room.id}」${item.room.target === "host" ? "(매니저에게)" : ""}` : "";
  return [`- ${item.title} · ${botName}${where} · ${botScheduleRuleLabel(item.rule)} · ${state}${item.keep ? " · 이어 가기" : ""} · ID: ${item.id}`,
    ...(item.lastError ? [`  ! ${item.lastError}`] : [])].join("\n");
}

function scheduleCommands(bot: Command, tools: Tools) {
  const schedule = bot.command("schedule").description("예약: 정한 시각이나 주기, 정해 둔 일이 생겼을 때 봇에게 말을 보낸다 (Relay 서버가 켜져 있을 때 돈다)");
  const need = (bots: NativeBots, id: string): BotSchedule => {
    const all = bots.store.schedules();
    const matches = all.filter((item) => item.id === id || (id.length >= 6 && item.id.startsWith(id)));
    if (matches.length !== 1) throw new RelayError("NOT_FOUND", matches.length ? `예약이 여럿과 겹칩니다: ${id}` : `예약을 찾을 수 없습니다: ${id}`, 3, 404);
    return matches[0]!;
  };
  const nameOf = (bots: NativeBots, item: BotSchedule) => bots.store.bot(item.botId)?.name ?? item.botId;
  const timing = (command: Command) => command
    .option("--daily <HH:MM>", "정한 시각에. 요일은 --days로 고른다").option("--days <days>", "평일 | 주말 | 매일 | 월,수,금")
    .option("--every <interval>", "주기: 30m, 2h, 1d (5분부터)").option("--at <time>", "한 번: \"2026-12-24 09:00\"")
    .option("--on-task <columns>", "Task가 이 칸으로 옮겨지면: todo,doing,review,done").option("--project <project>", "--on-task에서 이 프로젝트의 Task만")
    .option("--on-agenda <states>", "대화방의 주제가 열리면(open) · 끝나면(done)").option("--agenda-room <room>", "--on-agenda에서 이 방의 주제만 (이름이나 ID)")
    .option("--before-event <lead>", "캘린더 일정이 시작되기 전: 10m, 1h, 1d (0m은 시작할 때)")
    .option("--title <title>", "예약 이름 (비우면 시킬 말의 첫 줄)")
    .option("--room <room>", "대화방 예약: 방의 이름이나 ID. 답이 그 방에 쌓인다 (고칠 때 다시 주면 방의 지금 위치를 확인한 것으로 친다)").option("--room-manager", "그 방의 매니저에게 보낸다 (기본은 이 봇이 방에서 받는다)").addOption(new Option("--room-host").hideHelp());

  schedule.command("list [bot]").description("예약 목록 (봇을 주면 그 봇의 것만)").action(async (query: string | undefined, _o, c: Command) => {
    const data = await withBots(c, false, (bots) => {
      const items = bots.store.schedules(query === undefined ? undefined : resolveBot(bots, query).id);
      return { schemaVersion: 1 as const, items: items.map((item) => ({ ...bots.adapter.scheduleView(item), botName: nameOf(bots, item) })) };
    });
    print(c, tools, data, data.items.length ? [`예약 ${data.items.length}개`, ...data.items.map((item) => scheduleLine(item, item.botName))].join("\n") : "예약이 없습니다. relay bot schedule add <봇> --text \"…\" --daily 09:00 으로 만듭니다.");
  });

  timing(schedule.command("add <bot>").description("예약 만들기 (봇 ID나 이름)"))
    .option("--text <text>", "봇에게 시킬 말").option("--text-file <path>", "시킬 말이 든 UTF-8 파일")
    .option("--keep", "앞선 대화를 이어 간다 (기본은 매번 새로 시작)").option("--disable", "꺼 둔 채로 만들기")
    .action(async (query: string, o: ScheduleFlags, c: Command) => {
      const body = await scheduleBody(c, o);
      if (!body.rule) invalid("언제 돌지 --daily·--every·--at·--on-task·--on-agenda·--before-event 가운데 하나로 정해 주세요.");
      const room = await roomOf(c, o);
      const input = parseBotScheduleInput(room ? { ...body, room } : body) as BotScheduleInput;
      const data = await withBots(c, true, (bots) => {
        const found = resolveBot(bots, query);
        return { schemaVersion: 1 as const, schedule: bots.adapter.scheduleView(createSchedule(bots, found, input)), botName: found.name };
      });
      print(c, tools, data, `예약을 만들었습니다. Relay 서버가 켜져 있을 때 돕니다.\n${scheduleLine(data.schedule, data.botName)}`);
    });

  timing(schedule.command("edit <id>").description("예약 고치기. 준 항목만 바뀐다"))
    .option("--text <text>", "봇에게 시킬 말").option("--text-file <path>", "시킬 말이 든 UTF-8 파일")
    .option("--keep", "앞선 대화를 이어 간다").option("--no-keep", "매번 새로 시작한다").option("--enable", "켜기").option("--disable", "끄기")
    .action(async (id: string, o: ScheduleFlags, c: Command) => {
      const room = await roomOf(c, o);
      const body = { ...await scheduleBody(c, o), ...(room ? { room } : {}) };
      if (!Object.keys(body).length) invalid("바꿀 항목을 하나 이상 주세요. relay bot schedule edit --help");
      const patch = parseBotScheduleInput(body, true);
      const data = await withBots(c, true, (bots) => {
        const saved = bots.store.updateSchedule(need(bots, id).id, patch)!;
        return { schemaVersion: 1 as const, schedule: bots.adapter.scheduleView(saved), botName: nameOf(bots, saved) };
      });
      print(c, tools, data, `예약을 고쳤습니다.\n${scheduleLine(data.schedule, data.botName)}`);
    });

  schedule.command("run <id>").description("예약을 지금 한 번 돌린다 (답은 그 예약의 채팅에 남는다)").action(async (id: string, _o, c: Command) => {
    const data = await withBots(c, true, async (bots) => {
      const saved = await runScheduleNow(bots, need(bots, id));
      return { schemaVersion: 1 as const, schedule: bots.adapter.scheduleView(saved), botName: nameOf(bots, saved) };
    });
    print(c, tools, data, `봇에게 보냈습니다. Relay 서버가 켜져 있으면 곧 시작합니다.\n${scheduleLine(data.schedule, data.botName)}`);
  });

  schedule.command("rm <id>").description("예약 지우기 (지난 답이 든 채팅은 남는다)").action(async (id: string, _o, c: Command) => {
    const data = await withBots(c, true, (bots) => { const found = need(bots, id); bots.store.removeSchedule(found.id); return { schemaVersion: 1 as const, id: found.id, title: found.title }; });
    print(c, tools, data, `예약을 지웠습니다: ${data.title} (${data.id})`);
  });
}

function readSoulQuietly(bots: NativeBots, bot: NativeBot): string {
  try { const caller = turnBotId(); if (caller) memoryRun(bots, caller); return readSoul(bots.botsDirectory, bot); } catch { return ""; }
}
