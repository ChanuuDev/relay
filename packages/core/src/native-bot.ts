import { invalid } from "./errors.js";

/**
 * Relay 내장 봇: Relay 서버가 에이전트 CLI를 직접 띄워 봇으로 삼는다(Orca가 필요 없다).
 * 봇마다 집 폴더(지침·기억)와 권한 수준이 있고, 채팅 하나는 CLI 세션 하나다.
 */

/** read: 읽기와 검색만 · work: 허락한 폴더 안에서 고치고 허락한 명령을 실행 · full: 묻지 않고 모든 도구 */
export const NATIVE_BOT_LEVELS = ["read", "work", "full"] as const;
export type NativeBotLevel = (typeof NATIVE_BOT_LEVELS)[number];
export const NATIVE_BOT_LEVEL_LABELS: Record<NativeBotLevel, string> = { read: "읽기", work: "작업", full: "전부" };
export const NATIVE_BOT_LEVEL_HINTS: Record<NativeBotLevel, string> = {
  read: "집 폴더와 허락한 폴더를 읽고 찾습니다. 파일을 고치거나 명령을 실행하지 않습니다.",
  work: "허락한 폴더 안에서 파일을 고치고(지우기·옮기기 포함), 허락한 명령을 실행합니다.",
  full: "묻지 않고 모든 도구를 씁니다. 이 PC에서 내가 할 수 있는 일을 모두 할 수 있습니다.",
};

export const NATIVE_BOT_ENGINES = ["claude"] as const;
export type NativeBotEngine = (typeof NATIVE_BOT_ENGINES)[number];
export const NATIVE_BOT_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type NativeBotEffort = (typeof NATIVE_BOT_EFFORTS)[number];

export const MAX_NATIVE_BOT_NAME = 60;
export const MAX_NATIVE_BOT_DESCRIPTION = 300;
export const MAX_NATIVE_BOT_MODEL = 80;
export const MAX_NATIVE_BOT_PATHS = 12;
export const MAX_NATIVE_BOT_TOOLS = 40;
export const MAX_NATIVE_BOT_TOOL = 200;
export const MAX_NATIVE_BOT_SOUL = 50_000;
export const MAX_NATIVE_BOT_MEMORY = 200_000;
export const MAX_NATIVE_BOT_BUDGET = 1_000;

export type NativeBot = {
  id: string;
  name: string;
  description: string;
  engine: NativeBotEngine;
  /** 비면 CLI의 기본 모델. */
  model: string | null;
  effort: NativeBotEffort | null;
  level: NativeBotLevel;
  /** 봇이 읽고(작업 수준부터는 고칠) 수 있는 프로젝트 폴더의 절대 경로. 집 폴더는 늘 들어 있다. */
  projectPaths: string[];
  /** 더 허락한 도구 규칙(`Bash(git status *)` 꼴). 작업 수준에서만 쓴다. */
  allowedTools: string[];
  /** 한 차례에 쓸 수 있는 추정 비용(USD). 비면 묶지 않는다. */
  budgetUsd: number | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
};

/** 봇 설정 화면이 받는 봇 하나. home은 집 폴더의 절대 경로, running은 지금 도는(줄 선 것 포함) 실행 수다. */
export type NativeBotView = NativeBot & { home: string; running: number };

/** 한도 정보의 한 구간(5시간·7일). utilization은 0–1, resetsAt은 epoch 초다. */
export type NativeBotRateWindow = { utilization?: number; resetsAt?: number; status?: string };
export type NativeBotRate = { status?: string; resetsAt?: number; fiveHour?: NativeBotRateWindow; sevenDay?: NativeBotRateWindow; at: number };

export type NativeBotListResponse = {
  schemaVersion: 1;
  items: NativeBotView[];
  /** 에이전트 CLI의 상태. ok가 아니면 reason에 까닭이 있다. */
  cli: { ok: boolean; version?: string; reason?: string; testedVersion?: string };
  /** 마지막 실행이 알려 준 구독 한도와 로그인 종류(apiKeySource가 none이 아니면 API 요금으로 나간다). */
  rate: NativeBotRate | null;
  apiKeySource: string | null;
};
export type NativeBotResponse = { schemaVersion: 1; bot: NativeBotView };
export type NativeBotTextResponse = { schemaVersion: 1; text: string };
export type NativeBotMemoryFile = { name: string; size: number; updatedAt: number };
export type NativeBotMemoryResponse = { schemaVersion: 1; files: NativeBotMemoryFile[] };

export type NativeBotInput = {
  name: string; description: string; model: string | null; effort: NativeBotEffort | null; level: NativeBotLevel;
  projectPaths: string[]; allowedTools: string[]; budgetUsd: number | null; enabled: boolean;
};

const CONTROL = /[\x00-\x1f\x7f]/;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const KEYS = ["name", "description", "model", "effort", "level", "projectPaths", "allowedTools", "budgetUsd", "enabled"] as const;

function text(value: unknown, field: string, max: number, required: boolean): string {
  if (value === undefined || value === null) { if (required) invalid(`${field}: 필요한 값입니다.`); return ""; }
  if (typeof value !== "string" || Array.from(value).length > max || CONTROL.test(value)) invalid(`${field}: ${max}자 이내 한 줄 텍스트를 입력하세요.`);
  const trimmed = (value as string).trim();
  if (required && !trimmed) invalid(`${field}: 비워 둘 수 없습니다.`);
  return trimmed;
}

function list(value: unknown, field: string, maxItems: number, each: (item: unknown, at: string) => string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) invalid(`${field}: 배열이어야 합니다.`);
  if ((value as unknown[]).length > maxItems) invalid(`${field}: ${maxItems}개까지 넣을 수 있습니다.`);
  const seen = new Set<string>();
  for (const [index, item] of (value as unknown[]).entries()) { const parsed = each(item, `${field}[${index}]`); if (parsed) seen.add(parsed); }
  return [...seen];
}

/** 도구 규칙 한 줄. `Bash(git status *)`·`WebFetch`·`Read(//c/work/**)` 꼴이며, 인자 경계를 넘지 않게 줄바꿈과 따옴표는 받지 않는다. */
function toolRule(value: unknown, field: string): string {
  const rule = text(value, field, MAX_NATIVE_BOT_TOOL, true);
  if (!/^[A-Za-z][A-Za-z0-9_]*(\([^()"'`]+\))?$/.test(rule)) invalid(`${field}: 도구 규칙은 Bash(git status *) 꼴로 적습니다.`);
  return rule;
}

function projectPath(value: unknown, field: string): string {
  const folder = text(value, field, 1024, true);
  if (!/^(\/|[A-Za-z]:[\\/])/.test(folder)) invalid(`${field}: 절대 경로여야 합니다.`);
  return folder.replace(/[\\/]+$/, "") || folder;
}

/**
 * 봇 만들기·고치기의 본문. partial이면 준 항목만 돌려준다(고치기).
 * 모델 이름은 명령 인자로 가므로 글자·숫자·`.`·`-`·`_`·`:`·`[`·`]`만 받는다.
 */
export function parseNativeBotInput(value: unknown, partial = false): Partial<NativeBotInput> {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  for (const key of Object.keys(value)) if (!(KEYS as readonly string[]).includes(key)) invalid(`요청: 허용하지 않는 항목입니다: ${key}`);
  const has = (key: (typeof KEYS)[number]) => value[key] !== undefined;
  const result: Partial<NativeBotInput> = {};
  if (!partial || has("name")) result.name = text(value.name, "name", MAX_NATIVE_BOT_NAME, true);
  if (!partial || has("description")) result.description = text(value.description, "description", MAX_NATIVE_BOT_DESCRIPTION, false);
  if (!partial || has("model")) {
    const model = text(value.model, "model", MAX_NATIVE_BOT_MODEL, false);
    if (model && !/^[A-Za-z0-9][A-Za-z0-9._:\[\]-]*$/.test(model)) invalid("model: 모델 이름 형식이 아닙니다.");
    result.model = model || null;
  }
  if (!partial || has("effort")) {
    const effort = value.effort === undefined || value.effort === null || value.effort === "" ? null : value.effort;
    if (effort !== null && !(NATIVE_BOT_EFFORTS as readonly unknown[]).includes(effort)) invalid(`effort: ${NATIVE_BOT_EFFORTS.join("·")} 가운데 하나여야 합니다.`);
    result.effort = effort as NativeBotEffort | null;
  }
  if (!partial || has("level")) {
    const level = value.level ?? "work";
    if (!(NATIVE_BOT_LEVELS as readonly unknown[]).includes(level)) invalid(`level: ${NATIVE_BOT_LEVELS.join("·")} 가운데 하나여야 합니다.`);
    result.level = level as NativeBotLevel;
  }
  if (!partial || has("projectPaths")) result.projectPaths = list(value.projectPaths, "projectPaths", MAX_NATIVE_BOT_PATHS, projectPath);
  if (!partial || has("allowedTools")) result.allowedTools = list(value.allowedTools, "allowedTools", MAX_NATIVE_BOT_TOOLS, toolRule);
  if (!partial || has("budgetUsd")) {
    const budget = value.budgetUsd === undefined || value.budgetUsd === null || value.budgetUsd === "" ? null : value.budgetUsd;
    if (budget !== null && (typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0 || budget > MAX_NATIVE_BOT_BUDGET)) invalid(`budgetUsd: 0보다 크고 ${MAX_NATIVE_BOT_BUDGET} 이하인 수여야 합니다.`);
    result.budgetUsd = budget as number | null;
  }
  if (!partial || has("enabled")) {
    if (value.enabled !== undefined && typeof value.enabled !== "boolean") invalid("enabled: boolean이어야 합니다.");
    result.enabled = value.enabled !== false;
  }
  return result;
}

/** SOUL.md·기억 파일의 본문. 여러 줄 글이며 한도를 넘지 않아야 한다. */
export function parseNativeBotText(value: unknown, max = MAX_NATIVE_BOT_SOUL): string {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  for (const key of Object.keys(value)) if (key !== "text" && key !== "name") invalid(`요청: 허용하지 않는 항목입니다: ${key}`);
  if (typeof value.text !== "string") invalid("text: 문자열이어야 합니다.");
  const body = (value.text as string).replace(/\r\n?/g, "\n");
  if (Array.from(body).length > max) invalid(`text: ${max.toLocaleString("en-US")}자 이내여야 합니다.`);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body)) invalid("text: 제어 문자는 쓸 수 없습니다.");
  return body;
}

/** 기억 폴더 안의 파일 이름. 폴더를 벗어나지 못하게 한 층의 `.md` 이름만 받는다. */
export function nativeBotMemoryName(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9가-힣][A-Za-z0-9가-힣._ -]{0,118}\.md$/.test(value) || value.includes("..")) invalid("name: 기억 파일 이름은 .md로 끝나는 한 층의 이름이어야 합니다.");
  return value as string;
}
