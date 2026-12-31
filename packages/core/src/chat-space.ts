import { RelayError, invalid } from "./errors.js";
import { DEVICE_PATH, MAX_CHAT_PATH } from "./chat.js";
import type { ChatTargetOption } from "./chat-routing.js";
import type { NativeBotEffort, NativeBotEngine } from "./native-bot.js";

/*
 * 스페이스: 채팅을 묶는 자리. 스페이스에는 봇을 여럿 배치하고, 그 안의 채팅은 질문마다 배치된 봇 가운데 하나를 골라 보낸다.
 * 작업 디렉토리를 정하면 그 스페이스의 채팅은 어느 봇이 받든 그 폴더에서 시작한다(봇의 지침과 기억은 봇의 집 폴더에 그대로 둔다).
 * 스페이스는 실행 PC 하나에 묶인다. 작업 디렉토리의 경로는 그 PC만 알고, 저장소에는 `relay-device://<PC>/<키>`와 폴더 이름만 둔다.
 */

export const MAX_SPACE_NAME = 60;
export const MAX_SPACE_BOTS = 40;
export const MAX_SPACES = 200;
/** 화면이 정사각형으로 잘라 보내는 이미지의 최대 길이(base64). 실행 PC가 작은 WebP로 줄여 저장소에 넘긴다. */
export const MAX_SPACE_IMAGE = 2 * 1024 * 1024;

/** 스페이스에 배치한 봇 하나. missing은 지워졌거나 실행 PC에 없는 봇이다(배치는 남아 있지만 보낼 수 없다). */
export type ChatSpaceBot = { botId: string; name: string; description: string; engine: NativeBotEngine; enabled: boolean; missing?: boolean };

/** 작업 디렉토리를 지금 쓸 수 없는 까닭. 실행 PC가 살펴 붙인다(저장소는 모른다). */
export type WorkDirIssue = { kind: WorkDirProblem; message: string };

export type ChatSpace = {
  id: string;
  name: string;
  /** 이 스페이스의 채팅을 실행하는 PC. */
  deviceId: string;
  /** 작업 디렉토리. 그 PC의 화면에는 절대 경로로, 다른 곳에는 `relay-device://`로 보인다. 정하지 않았으면 null이다(봇의 기본 위치에서 돈다). */
  workDir: string | null;
  /** 작업 디렉토리의 폴더 이름(경로를 모르는 화면이 보일 표시). */
  workDirName: string | null;
  workDirIssue?: WorkDirIssue;
  /** 이름·작업 디렉토리·배치가 바뀔 때마다 오른다. */
  version: number;
  bots: ChatSpaceBot[];
  /** 이 스페이스에 있는 채팅 수. */
  chats: number;
  /** 지정한 이미지의 버전. 없으면 이름의 첫 글자를 보인다. 그림은 `/chats/spaces/<ID>/image`로 읽는다. */
  image?: string;
  createdAt: number;
  updatedAt: number;
};

/** supported가 false면 이 저장소(SQLite)는 스페이스를 두지 않는다. 화면은 미분류만 보인다. */
export type ChatSpacesResponse = { schemaVersion: 1; revision: number; items: ChatSpace[]; supported?: boolean };
export type ChatSpaceResponse = { schemaVersion: 1; revision: number; space: ChatSpace };
export type ChatSpaceImage = { schemaVersion: 1; version: string; /** WebP(base64) */ data: string };
export type ChatSpaceDeleted = { schemaVersion: 1; revision: number; deleted: boolean; moved: number };

/** id는 응답을 잃고 다시 보내도 스페이스가 둘 생기지 않게 보내는 쪽이 정한다(없으면 저장소가 만든다). */
export type ChatSpaceInput = { id?: string; name: string; workDir: string | null; workDirName: string | null; bots: string[]; image?: string | null };
/** 준 항목만 바꾼다. workDir에 null을 주면 작업 디렉토리를 풀고, image에 null을 주면 이미지를 지운다. expectedVersion을 주면 그 사이 다른 곳에서 바뀌었을 때 거절한다. */
export type ChatSpacePatch = { name?: string; workDir?: string | null; workDirName?: string | null; bots?: string[]; image?: string | null; expectedVersion?: number };
/** 채팅을 스페이스로 옮기거나(spaceId) 스페이스에서 뺀다(null). */
export type ChatSpaceMove = { spaceId: string | null };

/** 봇에게 보낼 때의 에이전트·모델·강도. null은 그 에이전트의 기본값이다. */
export type ChatBotSetting = { engine: NativeBotEngine; model: string | null; effort: NativeBotEffort | null };

/** 스페이스의 채팅에서 고를 수 있는 봇 하나와, 그 봇으로 쓸 수 있는 에이전트들. */
export type ChatBotTarget = {
  botId: string;
  name: string;
  description: string;
  /** 봇에 정해 둔 기본값. */
  defaults: ChatBotSetting;
  /** 이 채팅에서 이 봇이 마지막으로 받아들인 설정. 아직 없으면 null이다. */
  last: ChatBotSetting | null;
  choices: ChatTargetOption[];
  /** 지금 이 봇에게 보낼 수 있는지. 아니면 reason에 까닭이 있다. */
  available: boolean;
  reason?: string;
};

/** 채팅이 속한 스페이스의 요약. 보내는 화면이 작업 디렉토리를 보이고, 설정이 바뀌었는지 version으로 가린다. */
export type ChatSpaceBrief = { id: string; name: string; version: number; workDir: string | null; workDirName: string | null; workDirIssue?: WorkDirIssue };

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
const LINE_CONTROL = /[\x00-\x1f\x7f]/;
const ABSOLUTE = /^(\/|[A-Za-z]:[\\/]|\\\\|relay-device:\/\/)/;

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  return value as Record<string, unknown>;
}
function only(value: Record<string, unknown>, keys: readonly string[]) {
  for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(`요청: 허용하지 않는 항목입니다: ${key}`);
}
function id(value: unknown, field: string): string {
  if (typeof value !== "string" || !ID.test(value)) invalid(`${field}: ID 형식이 아닙니다.`);
  return value as string;
}
function nameOf(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || Array.from(value.trim()).length > MAX_SPACE_NAME || LINE_CONTROL.test(value)) invalid(`name: 비어 있지 않은 ${MAX_SPACE_NAME}자 이내 한 줄로 적어 주세요.`);
  return (value as string).trim();
}
function workDirOf(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > MAX_CHAT_PATH || LINE_CONTROL.test(value) || !ABSOLUTE.test(value)) invalid("workDir: 폴더의 절대 경로여야 합니다.");
  return value as string;
}
function workDirNameOf(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || Array.from(value).length > 260 || LINE_CONTROL.test(value) || /[\\/]/.test(value)) invalid("workDirName: 폴더 이름이어야 합니다.");
  return value as string;
}
function imageOf(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.length > MAX_SPACE_IMAGE || !/^[a-zA-Z0-9+/]+={0,2}$/.test(value)) invalid("image: 이미지를 읽을 수 없습니다.");
  return value as string;
}
function botsOf(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_SPACE_BOTS) invalid(`bots: 봇은 ${MAX_SPACE_BOTS}개까지 배치할 수 있습니다.`);
  return [...new Set((value as unknown[]).map((item, index) => id(item, `bots[${index}]`)))];
}

/** 경로의 마지막 폴더 이름. 드라이브 뿌리처럼 이름이 없으면 경로를 그대로 쓴다. */
export function spaceFolderName(folder: string): string {
  const parts = folder.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? folder;
}

export function parseChatSpaceInput(value: unknown): ChatSpaceInput {
  const body = record(value);
  only(body, ["id", "name", "workDir", "workDirName", "bots", "image"]);
  const workDir = workDirOf(body.workDir);
  return { ...(body.id === undefined || body.id === null ? {} : { id: id(body.id, "id") }), name: nameOf(body.name), workDir, workDirName: workDir ? workDirNameOf(body.workDirName) : null, bots: botsOf(body.bots), ...(body.image === undefined ? {} : { image: imageOf(body.image) }) };
}

export function parseChatSpacePatch(value: unknown): ChatSpacePatch {
  const body = record(value);
  only(body, ["name", "workDir", "workDirName", "bots", "image", "expectedVersion"]);
  const patch: ChatSpacePatch = {};
  if (body.name !== undefined) patch.name = nameOf(body.name);
  if (body.workDir !== undefined) { patch.workDir = workDirOf(body.workDir); patch.workDirName = patch.workDir ? workDirNameOf(body.workDirName) : null; }
  if (body.bots !== undefined) patch.bots = botsOf(body.bots);
  if (body.image !== undefined) patch.image = imageOf(body.image);
  if (body.expectedVersion !== undefined) {
    if (typeof body.expectedVersion !== "number" || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 0) invalid("expectedVersion: 0 이상의 정수여야 합니다.");
    patch.expectedVersion = body.expectedVersion as number;
  }
  if (patch.name === undefined && patch.workDir === undefined && patch.bots === undefined && patch.image === undefined) invalid("바꿀 내용이 없습니다.");
  return patch;
}

export function parseChatSpaceMove(value: unknown): ChatSpaceMove {
  const body = record(value);
  only(body, ["spaceId"]);
  return { spaceId: body.spaceId === null || body.spaceId === undefined || body.spaceId === "" ? null : id(body.spaceId, "spaceId") };
}

/** 저장소에 둘 수 있는 작업 디렉토리인가: 그 PC의 `relay-device://` 참조이거나, 경로를 그대로 두는 그 PC 자신의 저장소다. */
export const isDeviceRef = (value: string, deviceId: string) => value.startsWith(`${DEVICE_PATH}${deviceId}/`);

/** 스페이스 계약의 오류. */
export const spaceStale = (version: number) => new RelayError("STALE_SPACE", "다른 곳에서 이 스페이스가 먼저 바뀌었습니다. 새로 읽은 뒤 다시 해 주세요.", 4, 409, { version, retryable: true });
export const botRequired = () => new RelayError("BOT_REQUIRED", "스페이스의 채팅은 보낼 봇을 골라야 합니다. Relay를 새 버전으로 올린 뒤 다시 보내 주세요.", 4, 409, { retryable: false });
/** 작업 디렉토리를 쓸 수 없다. kind로 까닭을 가린다: missing(지워졌거나 옮겨짐)·denied(권한 부족)·outside(봇의 허용 폴더 밖)·engine(그 에이전트는 다른 폴더에서 띄울 수 없음)·offline(그 PC가 꺼짐)·unknown(이 PC가 모르는 폴더). */
export const WORKDIR_PROBLEMS = ["missing", "denied", "outside", "engine", "offline", "unknown"] as const;
export type WorkDirProblem = (typeof WORKDIR_PROBLEMS)[number];
export const workDirUnusable = (kind: WorkDirProblem, message: string) => new RelayError("WORKDIR_UNUSABLE", message, 4, 409, { kind, retryable: false });
