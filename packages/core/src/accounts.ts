import { invalid } from "./errors.js";
import { NATIVE_BOT_ENGINES, type NativeBotEngine } from "./native-bot.js";

/**
 * 에이전트 다중 계정 관리 계약(Claude Code · Codex · Antigravity · Grok).
 * 실제 토큰·인증 파일은 이 PC의 로컬 폴더에만 보관하고, API와 화면에는 표시용 정보만 주고받는다.
 */

export const SYSTEM_ACCOUNT_ID = "system";
export const AGENT_ACCOUNT_ID = /^acc_[a-f0-9]{12}$/;
export const MAX_ACCOUNT_LABEL = 60;

export type AgentAccount = {
  /** `"system"`(OS 기본 로그인) 또는 `"acc_<12자리 hex>"` */
  id: string;
  engine: NativeBotEngine;
  /** 화면과 CLI에 보일 이름(사용자 지정 이름, 이메일, 또는 「시스템 기본」). */
  label: string;
  email?: string;
  plan?: string;
  /** 이 PC의 기본 로그인(환경변수 재정의 없음)인지. */
  system?: boolean;
  /** 이 에이전트의 전역 활성 계정인지. */
  active: boolean;
  /** 인증 파일 또는 OS 자격 증명이 확인됐는지. */
  signedIn: boolean;
  /** Antigravity처럼 OS 전역 로그인을 교체하는 엔진에서 지금 OS에 로그인된 계정인지. */
  currentOs?: boolean;
  createdAt?: number;
  updatedAt?: number;
};

export type AccountLoginSession = {
  id: string;
  engine: NativeBotEngine;
  status: "running" | "done" | "failed";
  label?: string;
  /** 브라우저로 열어 로그인할 주소(장치 코드·OAuth URL 등). */
  url?: string;
  /** 장치 코드 로그인의 일회용 코드. */
  code?: string;
  message?: string;
  error?: string;
  accountId?: string;
  startedAt: number;
  updatedAt: number;
};

export type EngineAccountsView = {
  engine: NativeBotEngine;
  /** 현재 선택된 전역 활성 계정 ID(`"system"` 또는 `"acc_..."`). */
  selectedId: string;
  /** 전환 시 OS 전역 로그인을 함께 바꾸는지(Antigravity = true). */
  globalSwitch: boolean;
  /** 진행 중이거나 방금 끝난 로그인 흐름 상태. */
  login?: AccountLoginSession | null;
  accounts: AgentAccount[];
};

export type AgentAccountsResponse = {
  schemaVersion: 1;
  engines: EngineAccountsView[];
};

export type AgentAccountSelectResponse = {
  schemaVersion: 1;
  engine: EngineAccountsView;
  resumedRuns?: number;
};

export type AgentAccountSnapshotResponse = {
  schemaVersion: 1;
  account: AgentAccount;
  engine: EngineAccountsView;
};

export type AgentAccountLoginResponse = {
  schemaVersion: 1;
  session: AccountLoginSession;
  engine: EngineAccountsView;
};

export type AgentAccountDeleteResponse = {
  schemaVersion: 1;
  removed: boolean;
  id: string;
  engine: EngineAccountsView;
};

export type RateLimitResumeResponse = {
  schemaVersion: 1;
  resumed: number;
};

const CONTROL = /[\x00-\x1f\x7f]/;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function record(value: unknown, where = "요청"): Record<string, unknown> {
  if (!isRecord(value)) invalid(`${where}: 객체여야 합니다.`);
  return value as Record<string, unknown>;
}

function only(value: Record<string, unknown>, keys: readonly string[], where: string) {
  for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(`${where}: 허용하지 않는 항목입니다: ${key}`);
}

export function parseAccountEngine(value: unknown, field = "engine"): NativeBotEngine {
  if (!(NATIVE_BOT_ENGINES as readonly unknown[]).includes(value)) invalid(`${field}: ${NATIVE_BOT_ENGINES.join("·")} 가운데 하나여야 합니다.`);
  return value as NativeBotEngine;
}

export function parseAccountLabel(value: unknown, required = false, field = "label"): string | undefined {
  if (value === undefined || value === null) {
    if (required) invalid(`${field}: 비워 둘 수 없습니다.`);
    return undefined;
  }
  if (typeof value !== "string" || Array.from(value).length > MAX_ACCOUNT_LABEL || CONTROL.test(value)) {
    invalid(`${field}: ${MAX_ACCOUNT_LABEL}자 이내 한 줄 텍스트를 입력하세요.`);
  }
  const trimmed = (value as string).trim();
  if (required && !trimmed) invalid(`${field}: 비워 둘 수 없습니다.`);
  return trimmed || undefined;
}

export function parseAccountSelector(value: unknown, field = "account"): string {
  if (typeof value !== "string" || !value.trim() || value.length > 200 || CONTROL.test(value)) {
    invalid(`${field}: 계정 ID, 이메일, 이름 또는 system을 입력하세요.`);
  }
  return (value as string).trim();
}

export type AccountSelectInput = { engine: NativeBotEngine; account: string; resumeWaiting?: boolean };
export function parseAccountSelectInput(value: unknown): AccountSelectInput {
  const body = record(value);
  only(body, ["engine", "account", "resumeWaiting"], "계정 전환");
  if (body.resumeWaiting !== undefined && typeof body.resumeWaiting !== "boolean") invalid("resumeWaiting: boolean이어야 합니다.");
  return {
    engine: parseAccountEngine(body.engine),
    account: parseAccountSelector(body.account),
    ...(body.resumeWaiting !== undefined ? { resumeWaiting: body.resumeWaiting as boolean } : {}),
  };
}

export type AccountSnapshotInput = { engine: NativeBotEngine; label?: string; select?: boolean };
export function parseAccountSnapshotInput(value: unknown): AccountSnapshotInput {
  const body = record(value);
  only(body, ["engine", "label", "select"], "현재 로그인 저장");
  if (body.select !== undefined && typeof body.select !== "boolean") invalid("select: boolean이어야 합니다.");
  const label = parseAccountLabel(body.label, false);
  return {
    engine: parseAccountEngine(body.engine),
    ...(label ? { label } : {}),
    ...(body.select !== undefined ? { select: body.select as boolean } : {}),
  };
}

export type AccountLoginInput = { engine: NativeBotEngine; label?: string; deviceAuth?: boolean };
export function parseAccountLoginInput(value: unknown): AccountLoginInput {
  const body = record(value);
  only(body, ["engine", "label", "deviceAuth"], "계정 로그인");
  if (body.deviceAuth !== undefined && typeof body.deviceAuth !== "boolean") invalid("deviceAuth: boolean이어야 합니다.");
  const label = parseAccountLabel(body.label, false);
  return {
    engine: parseAccountEngine(body.engine),
    ...(label ? { label } : {}),
    ...(body.deviceAuth !== undefined ? { deviceAuth: body.deviceAuth as boolean } : {}),
  };
}

export type AccountRenameInput = { engine: NativeBotEngine; account: string; label: string };
export function parseAccountRenameInput(value: unknown): AccountRenameInput {
  const body = record(value);
  only(body, ["engine", "account", "label"], "계정 이름 바꾸기");
  return {
    engine: parseAccountEngine(body.engine),
    account: parseAccountSelector(body.account),
    label: parseAccountLabel(body.label, true)!,
  };
}

export type AccountDeleteInput = { engine: NativeBotEngine; account: string };
export function parseAccountDeleteInput(value: unknown): AccountDeleteInput {
  const body = record(value);
  only(body, ["engine", "account"], "계정 삭제");
  return {
    engine: parseAccountEngine(body.engine),
    account: parseAccountSelector(body.account),
  };
}

export type RateLimitResumeInput = { threadId?: string; runId?: string; engine?: NativeBotEngine };
export function parseRateLimitResumeInput(value: unknown): RateLimitResumeInput {
  const body = record(value);
  only(body, ["threadId", "runId", "engine"], "한도 대기 재개");
  const out: RateLimitResumeInput = {};
  if (body.threadId !== undefined) {
    if (typeof body.threadId !== "string" || !body.threadId.trim() || body.threadId.length > 120) invalid("threadId: 올바른 채팅 ID가 아닙니다.");
    out.threadId = body.threadId.trim();
  }
  if (body.runId !== undefined) {
    if (typeof body.runId !== "string" || !body.runId.trim() || body.runId.length > 120) invalid("runId: 올바른 실행 ID가 아닙니다.");
    out.runId = body.runId.trim();
  }
  if (body.engine !== undefined) out.engine = parseAccountEngine(body.engine);
  if (!out.threadId && !out.runId && !out.engine) invalid("threadId, runId, engine 가운데 하나 이상을 주세요.");
  return out;
}
