import { readFileSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import {
  botScheduleRuleLabel, botScheduleTimeLabel, parseBotScheduleInput, WEEKDAY_LABELS, type BotSchedule, type BotScheduleInput, type BotScheduleRule, type BotScheduleView,
  NATIVE_BOT_EFFORTS, NATIVE_BOT_ENGINE_FEATURES, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINES, NATIVE_BOT_LEVEL_HINTS, NATIVE_BOT_LEVEL_LABELS, NATIVE_BOT_LEVELS, nativeBotEngineNote, nativeBotMcpServers, parseNativeBotInput, type NativeBot, type NativeBotInput, type NativeBotView,
} from "@relay/core";
import { loadConfig } from "../../config";
import { openDatabase } from "../../db/database";
import { invalid, RelayError } from "../../errors";
import { createNativeBot, createSchedule, nativeBotList, nativeBotView, removeNativeBot, runScheduleNow, updateNativeBot } from "./api";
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
    ...(bot.level !== "full" && features.ask ? [`- 화면에서 허락받기: ${bot.ask ? "켜짐" : "꺼짐"}`] : []),
    ...(features.mcp && servers.length ? [`- MCP 서버: ${servers.join(", ")}${bot.level === "read" ? " (읽기 수준에서는 붙이지 않음)" : ""}`] : []),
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

  bot.command("add <name>").description("봇 만들기. 권한 수준을 주지 않으면 작업(work)이다")
    .option("--description <text>", "맡은 일 한 줄")
    .option("--level <level>", `권한 수준: ${NATIVE_BOT_LEVELS.join(" | ")} (읽기 · 작업 · 전부)`)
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
        name, description: o.description ?? "", engine: o.engine ?? "claude", level: o.level ?? "work", model: o.model ?? null, effort: o.effort ?? null,
        projectPaths: folders(o.project), allowedTools: o.allow, mcp: mcpOf(o.mcpFile) ?? "", ask: Boolean(o.ask), enabled: !o.disabled,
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
        const updated = updateNativeBot(bots, current.id, parseNativeBotInput(raw, true));
        return { schemaVersion: 1 as const, bot: nativeBotView(bots, updated, bots.store.liveCounts().get(updated.id) ?? 0) };
      });
      print(c, tools, data, `봇을 고쳤습니다. 다음 차례부터 적용됩니다.\n${detail(data.bot)}`);
    });

  scheduleCommands(bot, tools);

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

type ScheduleFlags = { title?: string; text?: string; textFile?: string; daily?: string; days?: string; every?: string; at?: string; keep?: boolean; enable?: boolean; disable?: boolean };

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

function minutesOf(value: string): number {
  const match = /^(\d+)\s*(m|분|h|시간|d|일)?$/.exec(value.trim());
  if (!match) invalid("--every: 30m, 2h, 1d 꼴로 적어 주세요.");
  return Number(match![1]) * (["h", "시간"].includes(match![2] ?? "") ? 60 : ["d", "일"].includes(match![2] ?? "") ? 1_440 : 1);
}

function ruleOf(o: ScheduleFlags): BotScheduleRule | undefined {
  if ([o.daily, o.every, o.at].filter((item) => item !== undefined).length > 1) invalid("--daily·--every·--at은 하나만 줄 수 있습니다.");
  if (o.days !== undefined && o.daily === undefined) invalid("--days는 --daily와 함께 씁니다.");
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

function scheduleBody(o: ScheduleFlags): Record<string, unknown> {
  if (o.enable && o.disable) invalid("--enable과 --disable은 함께 쓸 수 없습니다.");
  const rule = ruleOf(o);
  const text = scheduleText(o);
  return {
    ...(o.title !== undefined ? { title: o.title } : {}), ...(text !== undefined ? { text } : {}), ...(rule ? { rule } : {}),
    ...(o.keep !== undefined ? { keep: o.keep } : {}), ...(o.enable ? { enabled: true } : o.disable ? { enabled: false } : {}),
  };
}

function scheduleLine(item: BotScheduleView, botName: string): string {
  const state = item.running ? "도는 중" : item.nextAt !== null ? `다음 ${botScheduleTimeLabel(item.nextAt)}` : item.rule.kind === "once" && item.lastAt !== null ? "마침" : "꺼짐";
  return [`- ${item.title} · ${botName} · ${botScheduleRuleLabel(item.rule)} · ${state}${item.keep ? " · 이어 가기" : ""} · ID: ${item.id}`,
    ...(item.lastError ? [`  ! ${item.lastError}`] : [])].join("\n");
}

function scheduleCommands(bot: Command, tools: Tools) {
  const schedule = bot.command("schedule").description("예약: 정한 시각이나 주기로 봇에게 말을 보낸다 (Relay 서버가 켜져 있을 때 돈다)");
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
    .option("--title <title>", "예약 이름 (비우면 시킬 말의 첫 줄)");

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
      const body = scheduleBody(o);
      if (!body.rule) invalid("언제 돌지 --daily·--every·--at 가운데 하나로 정해 주세요.");
      const input = parseBotScheduleInput(body) as BotScheduleInput;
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
      const body = scheduleBody(o);
      if (!Object.keys(body).length) invalid("바꿀 항목을 하나 이상 주세요. relay bot schedule edit --help");
      const patch = parseBotScheduleInput(body, true);
      const data = await withBots(c, true, (bots) => {
        const saved = bots.store.updateSchedule(need(bots, id).id, patch)!;
        return { schemaVersion: 1 as const, schedule: bots.adapter.scheduleView(saved), botName: nameOf(bots, saved) };
      });
      print(c, tools, data, `예약을 고쳤습니다.\n${scheduleLine(data.schedule, data.botName)}`);
    });

  schedule.command("run <id>").description("예약을 지금 한 번 돌린다 (답은 그 예약의 채팅에 남는다)").action(async (id: string, _o, c: Command) => {
    const data = await withBots(c, true, (bots) => {
      const saved = runScheduleNow(bots, need(bots, id));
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
  try { return readSoul(bots.botsDirectory, bot); } catch { return ""; }
}
