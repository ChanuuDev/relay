import { invalid } from "./errors.js";
import type { BotAdapterStatus, BotStatus } from "./blueprint.js";

/** Relay Chat: 봇 하나와 채팅하듯 말을 주고받는다. 기록은 봇이 있는 PC의 Relay 저장소에 둔다. */

export const CHAT_ROLES = ["user", "assistant"] as const;
export type ChatRole = (typeof CHAT_ROLES)[number];

/** 채팅의 상태. working은 봇의 답을 기다리는 중, failed는 마지막 말을 보내지 못했거나 봇이 차례를 끝내지 못한 것이다. */
export const CHAT_THREAD_STATES = ["idle", "working", "failed"] as const;
export type ChatThreadState = (typeof CHAT_THREAD_STATES)[number];

export const CHAT_MESSAGE_STATES = ["done", "working", "failed"] as const;
export type ChatMessageState = (typeof CHAT_MESSAGE_STATES)[number];

/**
 * 첨부의 종류. note·folder는 Relay 메모와 메모 폴더(본문이 아니라 ID를 전한다),
 * file·directory는 이 PC의 파일과 폴더(경로를 전한다), image·upload는 붙여 넣거나 끌어 놓아 이 PC에 저장한 그림과 파일이다.
 */
export const CHAT_ATTACHMENT_KINDS = ["note", "folder", "file", "directory", "image", "upload"] as const;
export type ChatAttachmentKind = (typeof CHAT_ATTACHMENT_KINDS)[number];

export type ChatAttachment = {
  kind: ChatAttachmentKind;
  /** 화면에 보이는 이름: 메모 제목, 폴더 이름, 파일 이름. */
  name: string;
  /** note·folder의 메모 ID. */
  id?: string;
  /** file·directory·image·upload의 이 PC 절대 경로. */
  path?: string;
  size?: number;
  type?: string;
};

/** 봇이 답을 만드는 동안 한 일. 답의 마지막 글을 뺀 중간 글(notes)과 도구 호출 수, 방금 쓴 도구, 오류 줄이다. */
export type ChatActivity = {
  tools: number;
  lastTool?: string;
  notes: string[];
  errors: string[];
};

export type ChatThread = {
  id: string;
  adapterId: string;
  targetId: string;
  targetName: string;
  /** 봇을 돌리는 에이전트(claude·codex·antigravity 등). 모르면 null. */
  agent: string | null;
  title: string;
  state: ChatThreadState;
  /** 목록에 보일 마지막 말의 앞부분. */
  preview: string;
  /** 봇 쪽 채팅을 가리키는 값(Orca의 채팅 ID 등). 어댑터만 읽는다. */
  externalRef: Record<string, unknown> | null;
  error: string | null;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
  lastMessageAt: number;
};

export type ChatMessage = {
  id: string;
  threadId: string;
  seq: number;
  role: ChatRole;
  state: ChatMessageState;
  text: string;
  attachments: ChatAttachment[];
  activity: ChatActivity | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
};

/** 채팅할 수 있는 봇 하나. id는 봇 목록의 대상 ID(`orca:<봇 ID>`, `webhook:<프로필 ID>`)다. */
export type ChatBot = {
  id: string;
  adapterId: string;
  name: string;
  agent?: string;
  description?: string;
  status: BotStatus;
};

export type ChatBotsResponse = { schemaVersion: 1; adapters: BotAdapterStatus[]; items: ChatBot[]; refreshedAt: number };
export type ChatListResponse = { schemaVersion: 1; revision: number; items: ChatThread[] };
export type ChatDetailResponse = { schemaVersion: 1; revision: number; thread: ChatThread; messages: ChatMessage[] };
export type ChatUploadResponse = { schemaVersion: 1; id: string; name: string; path: string; size: number; type: string; image: boolean };

export const MAX_CHAT_TEXT = 100_000;
export const MAX_CHAT_TITLE = 120;
export const MAX_CHAT_ATTACHMENTS = 20;
export const MAX_CHAT_NAME = 260;
export const MAX_CHAT_PATH = 4096;
/** 올리는 그림·파일 하나의 크기 한도(바이트). */
export const MAX_CHAT_UPLOAD_BYTES = 20 * 1024 * 1024;
/** 올리기 요청 본문(base64 JSON)의 크기 한도. base64는 원본의 4/3이다. */
export const MAX_CHAT_UPLOAD_BODY = Math.ceil(MAX_CHAT_UPLOAD_BYTES / 3) * 4 + 4096;
export const CHAT_PREVIEW_LENGTH = 140;
/** 올린 파일의 ID 길이: 내용 SHA-256의 앞 32자(16진수). 디스크의 파일 이름은 `<ID>-<이름>`이다. */
export const CHAT_UPLOAD_ID_LENGTH = 32;
/** 화면에 그림으로 보일 수 있는 올린 파일의 형식. */
export const CHAT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const LINE_CONTROL = /[\x00-\x1f\x7f]/;

function line(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || Array.from(value).length > max || LINE_CONTROL.test(value)) invalid(`${field}: 비어 있지 않은 ${max}자 이내 한 줄 텍스트를 입력하세요.`);
  return (value as string).trim();
}

function only(value: Record<string, unknown>, keys: readonly string[], where: string) {
  for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(`${where}: 허용하지 않는 항목입니다: ${key}`);
}

export function parseChatAttachment(value: unknown, field = "attachment"): ChatAttachment {
  if (!isRecord(value)) invalid(`${field}: 객체여야 합니다.`);
  only(value, ["kind", "name", "id", "path", "size", "type"], field);
  const kind = value.kind as ChatAttachmentKind;
  if (!(CHAT_ATTACHMENT_KINDS as readonly string[]).includes(kind)) invalid(`${field}.kind: ${CHAT_ATTACHMENT_KINDS.join("·")} 가운데 하나여야 합니다.`);
  const name = line(value.name, `${field}.name`, MAX_CHAT_NAME);
  const result: ChatAttachment = { kind, name };
  if (kind === "note" || kind === "folder") {
    const id = line(value.id, `${field}.id`, 64);
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) invalid(`${field}.id: 메모 ID 형식이 아닙니다.`);
    result.id = id;
  } else {
    const path = line(value.path, `${field}.path`, MAX_CHAT_PATH);
    if (!/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(path)) invalid(`${field}.path: 절대 경로여야 합니다.`);
    result.path = path;
  }
  if (value.size !== undefined && value.size !== null) {
    if (typeof value.size !== "number" || !Number.isSafeInteger(value.size) || value.size < 0) invalid(`${field}.size: 0 이상의 정수여야 합니다.`);
    result.size = value.size;
  }
  if (value.type !== undefined && value.type !== null) result.type = line(value.type, `${field}.type`, 120);
  return result;
}

function parseAttachments(value: unknown): ChatAttachment[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) invalid("attachments: 배열이어야 합니다.");
  if (value.length > MAX_CHAT_ATTACHMENTS) invalid(`attachments: 한 번에 ${MAX_CHAT_ATTACHMENTS}개까지 붙일 수 있습니다.`);
  const seen = new Set<string>();
  const result: ChatAttachment[] = [];
  value.forEach((entry, index) => {
    const item = parseChatAttachment(entry, `attachments[${index}]`);
    const key = `${item.kind}\n${item.id ?? item.path}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(item);
  });
  return result;
}

/** 말 한 번의 글과 첨부. 글이 비어 있어도 첨부가 있으면 보낼 수 있다. */
export type ChatSendInput = { text: string; attachments: ChatAttachment[] };

function parseBody(value: Record<string, unknown>): ChatSendInput {
  const raw = value.text ?? "";
  if (typeof raw !== "string") invalid("text: 문자열이어야 합니다.");
  const text = (raw as string).replace(/\r\n?/g, "\n").trim();
  if (Array.from(text).length > MAX_CHAT_TEXT) invalid(`text: ${MAX_CHAT_TEXT.toLocaleString("en-US")}자 이내여야 합니다.`);
  if (CONTROL.test(text)) invalid("text: 제어 문자는 쓸 수 없습니다.");
  const attachments = parseAttachments(value.attachments);
  if (!text && !attachments.length) invalid("보낼 글이나 첨부가 있어야 합니다.");
  return { text, attachments };
}

export function parseChatSend(value: unknown): ChatSendInput {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  only(value, ["text", "attachments"], "요청");
  return parseBody(value);
}

export type ChatStartInput = ChatSendInput & { target: { adapterId: string; targetId: string } };

export function parseChatStart(value: unknown): ChatStartInput {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  only(value, ["target", "text", "attachments"], "요청");
  if (!isRecord(value.target)) invalid("target: 채팅할 봇을 정해야 합니다.");
  only(value.target, ["adapterId", "targetId"], "target");
  return {
    target: { adapterId: line(value.target.adapterId, "target.adapterId", 64), targetId: line(value.target.targetId, "target.targetId", 200) },
    ...parseBody(value),
  };
}

export function parseChatRename(value: unknown): { title: string } {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  only(value, ["title"], "요청");
  return { title: line(value.title, "title", MAX_CHAT_TITLE) };
}

export type ChatUploadInput = { name: string; type: string; data: string };

export function parseChatUpload(value: unknown): ChatUploadInput {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  only(value, ["name", "type", "data"], "요청");
  const name = line(value.name ?? "파일", "name", MAX_CHAT_NAME);
  const type = value.type === undefined || value.type === null || value.type === "" ? "application/octet-stream" : line(value.type, "type", 120);
  if (typeof value.data !== "string" || !value.data || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.data) || value.data.length % 4 !== 0) invalid("data: base64로 보내야 합니다.");
  return { name, type, data: value.data as string };
}

/** 올린 파일을 디스크에 둘 때의 이름. 경로 구분자·예약 문자를 빼고 길이를 줄인다(확장자는 남긴다). */
export function chatUploadName(name: string): string {
  const cleaned = Array.from(name.normalize("NFC").replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, "_").replace(/\s+/g, " ").trim().replace(/^\.+/, "")).join("");
  const safe = cleaned.replace(/[. ]+$/, "") || "file";
  const dot = safe.lastIndexOf(".");
  const ext = dot > 0 && safe.length - dot <= 12 ? safe.slice(dot) : "";
  const stem = Array.from(ext ? safe.slice(0, dot) : safe).slice(0, 80).join("");
  return `${stem || "file"}${ext}`;
}

/** 올린 파일의 경로에서 ID를 읽는다. Relay Chat이 올린 파일이 아니면 null이다. */
export function chatUploadIdOf(filePath: string | undefined): string | null {
  const match = /(?:^|[\\/])([0-9a-f]{32})-[^\\/]+$/.exec(filePath ?? "");
  return match ? match[1]! : null;
}

const squeeze = (value: string) => value.replace(/\s+/g, " ").trim();
const clip = (value: string, max: number) => { const chars = Array.from(value); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value; };

/** 채팅의 제목: 첫 말의 첫 줄. 글이 없으면 첫 첨부의 이름이다. */
export function chatTitleOf(input: ChatSendInput): string {
  const first = input.text.split("\n").map(squeeze).find(Boolean);
  if (first) return clip(first.replace(/^[#>*\-\s]+/, "") || first, 48);
  const attached = input.attachments[0];
  return attached ? clip(attached.name, 48) : "새 채팅";
}

/** 목록에 보일 미리 보기 한 줄. */
export function chatPreviewOf(text: string, attachments: readonly ChatAttachment[] = []): string {
  const body = squeeze(text);
  if (body) return clip(body, CHAT_PREVIEW_LENGTH);
  return attachments.length ? clip(`첨부 ${attachments.length}개 · ${attachments[0]!.name}`, CHAT_PREVIEW_LENGTH) : "";
}

/** 첨부 한 줄. 메모는 본문을 싣지 않고 ID와 읽는 방법만 적는다. */
export function chatAttachmentLine(item: ChatAttachment): string {
  switch (item.kind) {
    case "note": return `- Relay 메모 「${item.name}」 · 메모 ID: ${item.id} (\`relay memo --find ${item.id}\`로 읽습니다. /relay-memo 스킬)`;
    case "folder": return `- Relay 메모 폴더 「${item.name}」 · 폴더 ID: ${item.id} (\`relay memo --find ${item.id}\`로 그 아래 메모를 모두 읽습니다. /relay-memo 스킬)`;
    case "file": return `- 파일: ${item.path}`;
    case "directory": return `- 폴더: ${item.path}`;
    case "image": return `- 그림: ${item.path} (붙여 넣은 그림입니다. 파일을 직접 열어 봅니다)`;
    case "upload": return `- 올린 파일: ${item.path}`;
  }
}

/** 새 채팅의 첫 말 앞에 붙는 머리말. 봇이 이 말이 어디서 왔고 답을 어디에 쓰는지 알게 한다. */
export const CHAT_FIRST_NOTE = [
  "(Relay Chat에서 사용자가 직접 보낸 대화입니다. 답은 이 채팅에 평소처럼 쓰면 Relay Chat 화면에 그대로 보입니다.",
  "Markdown 표·코드 블록·```mermaid 다이어그램·수식을 쓸 수 있고, 그림은 `![설명](이 PC의 절대 경로 또는 https 주소)`로 넣습니다.",
  "`orca orchestration reply`나 `relay inbox reply`로 따로 회신하지 않습니다.)",
].join(" ");

/** 봇에게 가는 글: 사용자의 말 뒤에 첨부 목록을 붙인다. first면 머리말을 앞에 둔다. */
export function composeChatMessage(input: ChatSendInput, options: { first?: boolean } = {}): string {
  const parts: string[] = [];
  if (options.first) parts.push(CHAT_FIRST_NOTE);
  if (input.text) parts.push(input.text);
  else if (input.attachments.length) parts.push("첨부한 자료를 확인해 주세요.");
  if (input.attachments.length) parts.push(["[첨부 — Relay Chat]", ...input.attachments.map(chatAttachmentLine)].join("\n"));
  return parts.join("\n\n");
}

/** 봇이 답하지 않기로 했을 때 채팅에 남기는 표시. */
export const CHAT_NO_REPLY = "NO_REPLY";
export const isChatNoReply = (text: string) => text.trim() === CHAT_NO_REPLY;
