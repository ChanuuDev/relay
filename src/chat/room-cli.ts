import { readFileSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { ROOM_LINK_KINDS, resolveTask, type ChatRoomAgenda, type ChatRoomLinkKind, type ChatRoomSelf, type ChatRoomSelfResponse } from "@relay/core";
import { loadConfig } from "../config";
import { invalid, RelayError } from "../errors";
import { withTasks } from "../planner/task-cli";
import { ChatLink } from "./chat-link";

/*
 * `relay room`: 대화방(Messenger)에서 도는 봇이 그 방을 보고, 안건에 자료를 잇고, 안건을 닫는다.
 * 어느 방인지는 실행 환경에서 읽는다(Relay가 차례를 띄울 때 넣는 RELAY_BOT_ID·RELAY_CHAT_ID). 다른 방은 가리킬 수 없고,
 * 방을 만들거나 봇을 넣고 빼는 일은 주인이 Messenger에서 한다.
 */

type Tools = { asciiJson: (value: unknown) => string };
type Action = ChatRoomSelf extends infer T ? T extends { chatId: string; botId: string } ? Omit<T, "chatId" | "botId"> : never : never;

const print = (command: Command, tools: Tools, data: unknown, text: string): void =>
  void process.stdout.write(command.optsWithGlobals().json ? `${tools.asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));

async function ask(command: Command, action: Action): Promise<ChatRoomSelfResponse> {
  const botId = process.env.RELAY_BOT_ID?.trim(), chatId = process.env.RELAY_CHAT_ID?.trim();
  if (!botId || !chatId) throw new RelayError("FORBIDDEN", "relay room은 대화방에서 도는 Relay 봇의 차례 안에서만 씁니다(RELAY_BOT_ID·RELAY_CHAT_ID가 없습니다). 주인은 Messenger에서 방을 다룹니다.", 2, 403);
  const config = loadConfig(command.optsWithGlobals().dataDir);
  if (!config.chat) throw new RelayError("FORBIDDEN", "이 차례는 대화방의 차례가 아닙니다(채팅 저장소가 대화방을 두지 않습니다).", 2, 403);
  return new ChatLink(config).call<ChatRoomSelfResponse>("/api/v1/chats/rooms/self", { chatId, botId, ...action });
}

const two = (value: number) => String(value).padStart(2, "0");
const when = (at: number) => { const d = new Date(at); return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const LINK_LABELS: Record<ChatRoomLinkKind, string> = { task: "Task", note: "메모", event: "일정" };

function agendaLines(agenda: ChatRoomAgenda, current: boolean): string[] {
  return [
    `- 안건 #${agenda.number} ${agenda.title} · ${agenda.state === "open" ? "진행 중" : "끝남"}${current ? " · 이 차례의 안건" : ""}`,
    ...(agenda.result ? [`  결과: ${agenda.result.replace(/\n/g, " ")}`] : []),
    ...agenda.links.map((link) => `  이은 ${LINK_LABELS[link.kind]}: ${link.title || "(제목 없음)"} · ${link.id}`),
  ];
}

function roomText(data: ChatRoomSelfResponse): string {
  const { room } = data;
  return [
    `대화방 「${room.name}」`,
    `- 방장: ${room.host ?? "없음"}`,
    `- 참여 봇: ${room.bots.map((bot) => `${bot.name}${bot.host ? "(방장)" : ""}${bot.self ? "(나)" : ""}${bot.description ? ` — ${bot.description}` : ""}`).join(" / ")}`,
    `- 스페이스: ${room.space ? `${room.space}${room.workDirName ? ` · 작업 디렉토리 ${room.workDirName}` : ""}` : "미지정(봇마다의 기본 작업 환경)"}`,
    "",
    ...(data.agendas.length ? data.agendas.flatMap((agenda) => agendaLines(agenda, agenda.id === data.agenda?.id)) : ["열린 안건이 없습니다."]),
    "",
    "지난 대화: relay room history · 자료 잇기: relay room link task|note|event <ID> · 안건 닫기: relay room agenda done --result \"<결과>\"",
  ].join("\n");
}

export function roomCommands(program: Command, tools: Tools) {
  const room = program.command("room").description("대화방(Messenger)에서 도는 봇이 그 방과 안건을 보고, 자료를 잇고, 안건을 닫는다 (Relay 봇의 차례 안에서만)");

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
      const lines = (data.messages ?? []).map((item) => `[${when(item.at)}${item.agenda ? ` · 안건 #${item.agenda}` : ""}] ${item.from}${item.to.length ? ` → ${item.to.join(", ")}` : ""}: ${item.text}`);
      print(c, tools, data, lines.length ? [`대화방 「${data.room.name}」의 최근 말 ${lines.length}건`, "", ...lines].join("\n") : "아직 오간 말이 없습니다.");
    });

  const agenda = room.command("agenda").description("이 방의 안건");
  agenda.action(async (_o, c: Command) => {
    const data = await ask(c, { action: "show" });
    print(c, tools, data, data.agendas.length ? data.agendas.flatMap((item) => agendaLines(item, item.id === data.agenda?.id)).join("\n") : "열린 안건이 없습니다.");
  });
  agenda.command("done").description("안건의 일이 끝났을 때 닫는다. 번호를 주지 않으면 이 차례의 안건이다 (다른 안건은 방장만 닫는다)")
    .option("--result <text>", "결과 한두 문장").option("--result-file <path>", "결과를 적은 UTF-8 파일").option("--agenda <n>", "닫을 안건의 번호")
    .action(async (o: { result?: string; resultFile?: string; agenda?: string }, c: Command) => {
      if (o.result !== undefined && o.resultFile !== undefined) invalid("--result와 --result-file은 하나만 줄 수 있습니다.");
      let result = o.result ?? null;
      if (o.resultFile !== undefined) { try { result = readFileSync(path.resolve(o.resultFile), "utf8").replace(/^﻿/, ""); } catch { invalid(`파일을 읽을 수 없습니다: ${o.resultFile}`); } }
      const data = await ask(c, { action: "agenda-done", result, ...numberOf(o.agenda) });
      print(c, tools, data, data.done ?? "안건을 닫았습니다.");
    });

  room.command("link <kind> <id>").description("이 안건에서 만들거나 참고한 Relay 자료를 안건에 잇는다 (kind: task · note · event)")
    .option("--title <text>", "보일 제목 (Task는 비우면 Task의 제목을 쓴다)").option("--agenda <n>", "이을 안건의 번호 (비우면 이 차례의 안건)")
    .action(async (kind: string, id: string, o: { title?: string; agenda?: string }, c: Command) => {
      if (!ROOM_LINK_KINDS.includes(kind as ChatRoomLinkKind)) invalid(`kind는 ${ROOM_LINK_KINDS.join(", ")} 가운데 하나여야 합니다.`);
      let title = o.title ?? "";
      // Task는 앞 6자만 받아도 찾아 전체 ID와 제목을 채운다.
      if (kind === "task") {
        const config = loadConfig(c.optsWithGlobals().dataDir);
        const found = resolveTask((await withTasks(config, false, (access) => access.tasks())).items, id);
        id = found.id;
        title ||= found.title;
      }
      const data = await ask(c, { action: "link", link: { kind: kind as ChatRoomLinkKind, id, title }, ...numberOf(o.agenda) });
      print(c, tools, data, data.done ?? "안건에 이었습니다.");
    });
}

function numberOf(value: string | undefined): { agenda?: number } {
  if (value === undefined) return {};
  const number = Number(value.replace(/^#/, ""));
  if (!Number.isSafeInteger(number) || number < 1) invalid("--agenda는 안건의 번호여야 합니다.");
  return { agenda: number };
}
