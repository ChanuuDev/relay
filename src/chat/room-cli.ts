import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { MAX_ROOM_CALL_WAIT_SECONDS, ROOM_CALL_WAIT_SECONDS, ROOM_LINK_KINDS, resolveTask, type ChatRoomActor, type ChatRoomAgenda, type ChatRoomLinkKind, type ChatRoomRule, type ChatRoomSelf, type ChatRoomSelfResponse } from "@relay/core";
import { turnGuard } from "../bots/native/materials";
import { loadConfig, type Config } from "../config";
import { invalid, RelayError } from "../errors";
import type { MemoIndex } from "../notes/memo";
import { resolveEvent, withEvents } from "../planner/event-cli";
import { noteId, noteTitles, withTasks } from "../planner/task-cli";
import { ChatLink } from "./chat-link";

/*
 * `relay room`: 대화방(Messenger)에서 도는 봇이 그 방을 보고, 안건에 자료를 잇고, 안건을 닫고, 방의 다른 봇에게 일을 맡기거나 묻고, 방의 결정사항을 남긴다.
 * 어느 방인지는 실행 환경에서 읽는다(Relay가 차례를 띄울 때 넣는 RELAY_BOT_ID·RELAY_CHAT_ID). 다른 방은 가리킬 수 없다.
 * 방을 만들거나 봇을 빼는 일은 주인이 Messenger에서 하고, 매니저는 이미 있는 봇을 방에 들일 수 있다.
 */

type Tools = { asciiJson: (value: unknown) => string; memoIndex: (config: Config) => Promise<MemoIndex> };
type Action = ChatRoomSelf extends infer T ? T extends { chatId: string; botId: string } ? Omit<T, "chatId" | "botId"> : never : never;

const print = (command: Command, tools: Tools, data: unknown, text: string): void =>
  void process.stdout.write(command.optsWithGlobals().json ? `${tools.asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));

async function ask(command: Command, action: Action): Promise<ChatRoomSelfResponse> {
  const botId = process.env.RELAY_BOT_ID?.trim(), chatId = process.env.RELAY_CHAT_ID?.trim();
  if (!botId || !chatId) throw new RelayError("FORBIDDEN", "relay room은 대화방에서 도는 Relay 봇의 차례 안에서만 씁니다(RELAY_BOT_ID·RELAY_CHAT_ID가 없습니다). 주인은 Messenger에서 방을 다룹니다.", 2, 403);
  const config = loadConfig(command.optsWithGlobals().dataDir);
  if (!config.chat) throw new RelayError("FORBIDDEN", "이 차례는 대화방의 차례가 아닙니다(채팅 저장소가 대화방을 두지 않습니다).", 2, 403);
  return seen(config, await new ChatLink(config).call<ChatRoomSelfResponse>("/api/v1/chats/rooms/self", { chatId, botId, ...action }));
}

/** 안건에 이은 자료 가운데 이 봇에게서 제외한 것은 보이지 않는다. */
async function seen(config: Config, data: ChatRoomSelfResponse): Promise<ChatRoomSelfResponse> {
  const guard = turnGuard(config);
  if (!guard?.hides) return data;
  const clean = async (agenda: ChatRoomAgenda): Promise<ChatRoomAgenda> => {
    const links = [];
    for (const link of agenda.links) if (await guard.sees(link)) links.push(link);
    return { ...agenda, links };
  };
  return { ...data, agenda: data.agenda ? await clean(data.agenda) : null, agendas: await Promise.all(data.agendas.map(clean)) };
}

const two = (value: number) => String(value).padStart(2, "0");
const when = (at: number) => { const d = new Date(at); return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const LINK_LABELS: Record<ChatRoomLinkKind, string> = { task: "Task", note: "메모", event: "일정" };

function agendaLines(agenda: ChatRoomAgenda, current: boolean): string[] {
  return [
    `- 주제 #${agenda.number} ${agenda.title} · ${agenda.state === "open" ? "진행 중" : "끝남"}${current ? " · 이 차례의 주제" : ""}`,
    ...(agenda.result ? [`  결과: ${agenda.result.replace(/\n/g, " ")}`] : []),
    ...agenda.links.map((link) => `  이은 ${LINK_LABELS[link.kind]}: ${link.title || "(제목 없음)"} · ${link.id}${link.bot ? ` · 담당 ${link.bot.name}` : ""}`),
  ];
}

const actorName = (by: ChatRoomActor) => (by.kind === "user" ? "사용자" : by.kind === "bot" ? by.name : `예약 「${by.title}」`);
const ruleLines = (rules: readonly ChatRoomRule[]) => (["guide", "decision"] as const).flatMap((kind) => {
  const rows = rules.filter((rule) => rule.kind === kind);
  return rows.length ? ["", kind === "guide" ? "공통 지침 (사용자만 고칩니다)" : "결정사항", ...rows.map((rule) => `- #${rule.number} ${rule.text.replace(/\n/g, "\n  ")} · ${actorName(rule.by)}${rule.agenda ? ` · 주제 #${rule.agenda}` : ""} · 버전 ${rule.version}`)] : [];
});

function roomText(data: ChatRoomSelfResponse): string {
  const { room } = data;
  return [
    `대화방 「${room.name}」`,
    `- 매니저: ${room.host ?? "없음"}`,
    `- 참여 봇: ${room.bots.map((bot) => `${bot.name}${bot.host ? "(매니저)" : ""}${bot.self ? "(나)" : ""}${bot.description ? ` — ${bot.description}` : ""}`).join(" / ")}`,
    `- 스페이스: ${room.space ? `${room.space}${room.workDirName ? ` · 작업 디렉토리 ${room.workDirName}` : ""}` : "미지정(봇마다의 기본 작업 환경)"}`,
    "",
    ...(data.agendas.length ? data.agendas.flatMap((agenda) => agendaLines(agenda, agenda.id === data.agenda?.id)) : ["열린 주제가 없습니다."]),
    ...ruleLines(data.rules ?? []),
    "",
    "지난 대화: relay room history · 자료 잇기: relay room link task|note|event <ID> [--bot <담당 봇>] · 주제 닫기: relay room topic done --result \"<결과>\"",
    "다른 봇에게 묻기·검토 요청: relay room ask <봇> \"<물을 것>\" · 일 맡기기(매니저): relay room assign <봇> \"<맡길 일>\" · 봇 들이기(매니저): relay room invite <봇>",
    "방의 결정 남기기: relay room decide \"<결정>\" · 고치기와 빼기: relay room rules",
  ].join("\n");
}

type CallFlags = { file?: string; wait?: boolean; timeout?: string };
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const live = (data: ChatRoomSelfResponse) => data.call?.state === "waiting" || data.call?.state === "running";

/**
 * 방의 다른 봇을 부른다. wait면 답이 끝날 때까지 기다렸다가 답을 그대로 보이고, 시간 안에 끝나지 않으면 더 기다리지 않는다(그 뒤의 답은 새 차례로 돌아온다).
 * 기다리는 동안 이 명령이 끊겨도 결과는 사라지지 않는다. 가져가지 못한 답은 저장소가 새 차례로 돌려준다.
 */
async function callBot(command: Command, tools: Tools, kind: "assign" | "ask", bot: string, words: string[], o: CallFlags, wait: boolean): Promise<void> {
  const text = wordsOf(words, o.file, kind === "assign" ? "맡길 일을 적어 주세요: relay room assign <봇> \"<맡길 일>\"" : "물을 것을 적어 주세요: relay room ask <봇> \"<물을 것>\"");
  const seconds = o.timeout === undefined ? ROOM_CALL_WAIT_SECONDS : Number(o.timeout);
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > MAX_ROOM_CALL_WAIT_SECONDS) invalid(`--timeout은 1부터 ${MAX_ROOM_CALL_WAIT_SECONDS}까지의 초여야 합니다.`);
  let data = await ask(command, { action: "call", kind, to: bot, text, wait, requestId: `rc_${randomUUID().replaceAll("-", "")}` });
  if (wait && data.call && live(data)) {
    const end = Date.now() + seconds * 1_000, callId = data.call.id;
    // 금방 끝나는 답은 금방 받게, 처음에는 자주 묻고 차츰 뜸하게 묻는다.
    for (let pause = 400; ; pause = Math.min(2_000, pause * 2)) {
      await sleep(Math.max(100, Math.min(pause, end - Date.now())));
      const late = Date.now() >= end;
      // 잠깐의 연결 오류로는 기다리기를 그만두지 않는다. 마지막 물음까지 실패하면 그 오류를 그대로 알린다.
      try { data = await ask(command, { action: "call-result", callId, detach: late }); } catch (error) { if (late) throw error; continue; }
      if (late || !live(data)) break;
    }
  }
  const call = data.call;
  const text2 = !call ? data.done ?? "보냈습니다."
    : wait && call.state === "done" ? `「${call.to}」의 답:\n\n${call.reply?.trim() || "(빈 답)"}`
    : call.state === "failed" ? `「${call.to}」이(가) ${kind === "assign" ? "맡은 일을 끝내지 못했습니다" : "답하지 못했습니다"}: ${call.error ?? "까닭을 알 수 없습니다."}`
    : call.state === "cancelled" ? `「${call.to}」에게 보내지 않았습니다: ${call.error ?? "주제가 끝났습니다."}`
    : data.done ?? `「${call.to}」에게 보냈습니다.`;
  if (call && (call.state === "failed" || call.state === "cancelled")) process.exitCode = 1;
  print(command, tools, data, text2);
}

export function roomCommands(program: Command, tools: Tools) {
  const room = program.command("room").description("대화방(Messenger)에서 도는 봇이 그 방과 주제를 보고, 자료를 잇고, 주제를 닫고, 방의 다른 봇에게 맡기거나 묻고, 결정사항을 남긴다 (Relay 봇의 차례 안에서만)");

  room.command("assign <bot> [text...]").description("매니저가 방의 다른 봇에게 새 일을 맡긴다. 그 봇이 끝내면 결과가 새 차례로 돌아온다 (봇의 이름이나 ID)")
    .option("--file <path>", "맡길 일을 적은 UTF-8 파일").option("--wait", "끝날 때까지 기다렸다가 결과를 바로 받는다").option("--timeout <seconds>", `--wait로 기다릴 시간 (기본 ${ROOM_CALL_WAIT_SECONDS}초, 최대 ${MAX_ROOM_CALL_WAIT_SECONDS}초)`)
    .action((bot: string, words: string[], o: CallFlags, c: Command) => callBot(c, tools, "assign", bot, words, o, o.wait === true));

  room.command("ask <bot> [text...]").description("방의 다른 봇에게 묻거나 검토를 요청한다. 답을 기다렸다가 받고, 시간 안에 오지 않으면 답은 새 차례로 돌아온다 (봇의 이름이나 ID)")
    .option("--file <path>", "물을 것을 적은 UTF-8 파일").option("--no-wait", "기다리지 않는다. 답은 새 차례로 돌아온다").option("--timeout <seconds>", `기다릴 시간 (기본 ${ROOM_CALL_WAIT_SECONDS}초, 최대 ${MAX_ROOM_CALL_WAIT_SECONDS}초)`)
    .action((bot: string, words: string[], o: CallFlags, c: Command) => callBot(c, tools, "ask", bot, words, o, o.wait !== false));

  room.command("invite <bot>").description("매니저가 이미 있는 봇을 이 방에 들인다. 스페이스를 지정한 방이면 그 스페이스에 배치된 봇만 들인다 (새 봇은 주인이 만든다)")
    .action(async (bot: string, _o, c: Command) => {
      const data = await ask(c, { action: "invite", bot });
      print(c, tools, data, data.done ?? "방에 들였습니다.");
    });

  room.action(async (_o, c: Command) => {
    const data = await ask(c, { action: "show" });
    print(c, tools, data, roomText(data));
  });

  room.command("history").description("이 방에서 오간 말 (오래된 것부터). 스페이스를 바꾸기 전의 말은 보이지 않는다")
    .option("--limit <n>", "가져올 말의 수 (기본 30, 최대 200)")
    .action(async (o: { limit?: string }, c: Command) => {
      const limit = o.limit === undefined ? 30 : Number(o.limit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) invalid("--limit은 1부터 200까지의 정수여야 합니다.");
      const data = await ask(c, { action: "history", limit });
      const lines = (data.messages ?? []).map((item) => `[${when(item.at)}${item.agenda ? ` · 주제 #${item.agenda}` : ""}] ${item.from}${item.to.length ? ` → ${item.to.join(", ")}` : ""}: ${item.text}`);
      print(c, tools, data, lines.length ? [`대화방 「${data.room.name}」의 최근 말 ${lines.length}건`, "", ...lines].join("\n") : "아직 오간 말이 없습니다.");
    });

  const agenda = room.command("topic").alias("agenda").description("이 방의 주제");
  agenda.action(async (_o, c: Command) => {
    const data = await ask(c, { action: "show" });
    print(c, tools, data, data.agendas.length ? data.agendas.flatMap((item) => agendaLines(item, item.id === data.agenda?.id)).join("\n") : "열린 주제가 없습니다.");
  });
  agenda.command("done").description("주제를 마치면 닫는다. 번호를 생략하면 현재 주제를 닫는다 (다른 주제는 매니저만 닫는다)")
    .option("--result <text>", "결과 한두 문장").option("--result-file <path>", "결과를 적은 UTF-8 파일").option("--agenda <n>", "닫을 주제의 번호")
    .action(async (o: { result?: string; resultFile?: string; agenda?: string }, c: Command) => {
      if (o.result !== undefined && o.resultFile !== undefined) invalid("--result와 --result-file은 하나만 줄 수 있습니다.");
      let result = o.result ?? null;
      if (o.resultFile !== undefined) { try { result = readFileSync(path.resolve(o.resultFile), "utf8").replace(/^﻿/, ""); } catch { invalid(`파일을 읽을 수 없습니다: ${o.resultFile}`); } }
      const data = await ask(c, { action: "agenda-done", result, ...numberOf(o.agenda) });
      print(c, tools, data, data.done ?? "주제를 닫았습니다.");
    });

  const rules = room.command("rules").description("이 방의 모든 봇이 함께 보는 공통 지침과 결정사항. 공통 지침은 사용자만, 결정사항은 봇도 적는다");
  rules.action(async (_o, c: Command) => {
    const data = await ask(c, { action: "show" }), lines = ruleLines(data.rules ?? []);
    print(c, tools, data, lines.length ? [...lines.slice(1), "", "남기기: relay room decide \"<결정>\" · 고치기: relay room rules edit <번호> --text \"<글>\" --base <버전> · 빼기: relay room rules drop <번호> --base <버전>"].join("\n") : "아직 공통 지침이나 결정사항이 없습니다. 남기기: relay room decide \"<결정>\"");
  });
  rules.command("edit <n>").description("결정사항을 고친다 (적은 봇과 매니저만). 읽을 때 받은 버전을 --base로 준다")
    .option("--text <text>", "바꿀 글").option("--file <path>", "바꿀 글을 적은 UTF-8 파일").requiredOption("--base <version>", "읽을 때 받은 버전")
    .action(async (n: string, o: { text?: string; file?: string; base: string }, c: Command) => {
      const data = await ask(c, { action: "rule-edit", rule: whole(n, "번호"), text: wordsOf(o.text === undefined ? [] : [o.text], o.file, "바꿀 글을 --text나 --file로 주세요."), version: whole(o.base, "--base") });
      print(c, tools, data, data.done ?? "결정사항을 고쳤습니다.");
    });
  rules.command("drop <n>").description("결정사항을 뺀다 (적은 봇과 매니저만)").requiredOption("--base <version>", "읽을 때 받은 버전")
    .action(async (n: string, o: { base: string }, c: Command) => {
      const data = await ask(c, { action: "rule-drop", rule: whole(n, "번호"), version: whole(o.base, "--base") });
      print(c, tools, data, data.done ?? "결정사항을 뺐습니다.");
    });

  room.command("poll <question> <options...>").description("매니저가 현재 주제에서 사용자에게 의결을 요청한다. 질문 한 문장과 선택지 2~4개를 각각 따옴표로 묶는다")
    .action(async (question: string, options: string[], _o: unknown, c: Command) => {
      const data = await ask(c, { action: "poll", question, options });
      print(c, tools, data, data.done ?? "의결을 요청했습니다.");
    });

  room.command("decide [text...]").description("방의 모두가 앞으로도 따라야 할 결정을 남긴다. 모든 봇이 다음 차례부터 본다")
    .option("--file <path>", "결정을 적은 UTF-8 파일").option("--agenda <n>", "결정이 나온 주제의 번호 (비우면 이 차례의 주제)")
    .action(async (words: string[], o: { file?: string; agenda?: string }, c: Command) => {
      const data = await ask(c, { action: "decide", text: wordsOf(words, o.file, "남길 결정을 적어 주세요: relay room decide \"<결정>\""), ...numberOf(o.agenda) });
      print(c, tools, data, data.done ?? "결정사항을 남겼습니다.");
    });

  room.command("link <kind> <id>").description("이 주제에서 만들거나 참고한 Relay 자료를 주제에 잇는다 (kind: task · note · event)")
    .option("--title <text>", "보일 제목 (비우면 그 자료의 제목을 쓴다)").option("--bot <bot>", "이 자료를 맡은 방의 봇 (이름이나 ID. 비우면 이은 봇이고, 이미 이은 자료면 담당을 그대로 둔다)").option("--agenda <n>", "이을 주제의 번호 (비우면 이 차례의 주제)")
    .action(async (kind: string, id: string, o: { title?: string; bot?: string; agenda?: string }, c: Command) => {
      if (!ROOM_LINK_KINDS.includes(kind as ChatRoomLinkKind)) invalid(`kind는 ${ROOM_LINK_KINDS.join(", ")} 가운데 하나여야 합니다.`);
      // 앞 6자만 받아도 있는 자료를 찾아 전체 ID와 제목을 채운다. 없는 자료는 잇지 않는다.
      const config = loadConfig(c.optsWithGlobals().dataDir);
      let title = o.title ?? "";
      if (kind === "task") {
        const found = resolveTask((await withTasks(config, false, (access) => access.tasks())).items, id);
        id = found.id;
        title ||= found.title;
      } else if (kind === "event") {
        const found = resolveEvent((await withEvents(config, false, (access) => access.events())).items, id);
        id = found.id;
        title ||= found.title;
      } else {
        const index = await tools.memoIndex(config);
        id = noteId(index, id, "메모 ID");
        title ||= (await noteTitles({ ...tools, memoIndex: async () => index }, config, [id])).get(id) ?? "";
      }
      const data = await ask(c, { action: "link", link: { kind: kind as ChatRoomLinkKind, id, title, ...(o.bot === undefined ? {} : { bot: o.bot }) }, ...numberOf(o.agenda) });
      print(c, tools, data, data.done ?? "주제에 이었습니다.");
    });
}

function whole(value: string, name: string): number {
  const number = Number(value.replace(/^#/, ""));
  if (!Number.isSafeInteger(number) || number < 1) invalid(`${name}은(는) 1 이상의 정수여야 합니다.`);
  return number;
}

/** 글을 인자나 파일 가운데 하나로 받는다. */
function wordsOf(words: readonly string[], file: string | undefined, missing: string): string {
  if (file !== undefined && words.length) invalid("글은 인자나 --file 가운데 하나로만 줍니다.");
  let text = words.join(" ");
  if (file !== undefined) { try { text = readFileSync(path.resolve(file), "utf8").replace(/^\uFEFF/, ""); } catch { invalid(`파일을 읽을 수 없습니다: ${file}`); } }
  if (!text.trim()) invalid(missing);
  return text;
}

function numberOf(value: string | undefined): { agenda?: number } {
  if (value === undefined) return {};
  const number = Number(value.replace(/^#/, ""));
  if (!Number.isSafeInteger(number) || number < 1) invalid("--agenda는 주제의 번호여야 합니다.");
  return { agenda: number };
}
