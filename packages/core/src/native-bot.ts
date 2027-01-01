import { invalid } from "./errors.js";

/**
 * Relay 내장 봇: Relay 서버가 에이전트 CLI를 직접 띄워 봇으로 삼는다(Orca가 필요 없다).
 * 봇마다 집 폴더(지침·기억)와 권한 수준이 있고, 채팅 하나는 CLI 세션 하나다.
 */

/** read: 읽기와 검색만 · work: 허락한 폴더 안에서 고치고 허락한 명령을 실행 · full: 묻지 않고 모든 도구 */
export const NATIVE_BOT_LEVELS = ["read", "work", "full"] as const;
export type NativeBotLevel = (typeof NATIVE_BOT_LEVELS)[number];
export const DEFAULT_NATIVE_BOT_LEVEL: NativeBotLevel = "full";
export const NATIVE_BOT_LEVEL_LABELS: Record<NativeBotLevel, string> = { read: "플랜", work: "작업", full: "전체 액세스" };
export const NATIVE_BOT_LEVEL_HINTS: Record<NativeBotLevel, string> = {
  read: "프로젝트 파일은 읽기만 합니다. 코드 변경 요청에는 구현하지 않고 계획을 제시합니다. 모든 Relay 명령은 허용합니다.",
  work: "허락한 폴더 안에서 파일을 고치고(지우기·옮기기 포함), 모든 Relay 명령과 허락한 일반 명령을 실행합니다.",
  full: "에이전트의 도구와 사용자 설정을 그대로 씁니다. 작업 중에 별도 승인 없이 파일을 수정하고 명령을 실행합니다.",
};

/** 봇을 돌리는 에이전트. 봇을 만들 때 고르고, 만든 뒤에는 바꾸지 않는다(채팅이 잇는 세션이 그 에이전트의 것이다). */
export const NATIVE_BOT_ENGINES = ["claude", "codex", "antigravity", "grok"] as const;
export type NativeBotEngine = (typeof NATIVE_BOT_ENGINES)[number];
export const NATIVE_BOT_ENGINE_LABELS: Record<NativeBotEngine, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity", grok: "Grok" };
/** 조사를 붙인 이름(「…를 쓸 수 없습니다」). */
export const NATIVE_BOT_ENGINE_OBJECTS: Record<NativeBotEngine, string> = { claude: "Claude Code를", codex: "Codex를", antigravity: "Antigravity를", grok: "Grok을" };
/** 회사 식별자(아이콘과 세션 기록에 쓰는 것과 같다). */
export const NATIVE_BOT_ENGINE_PROVIDERS = { claude: "anthropic", codex: "openai", antigravity: "google", grok: "xai" } as const satisfies Record<NativeBotEngine, string>;
/**
 * 그 에이전트가 할 수 있는 것. ask: 화면에서 허락받기 · questions: 에이전트의 질문을 화면에서 받아 답하기 · rules: 허락한 명령 목록 · mcp: 봇마다 붙이는 MCP 서버.
 * ask는 실제 CLI로 왕복을 확인한 에이전트만 켠다(Claude Code 2.1.347, Codex 0.177.4의 명령 승인).
 * Codex의 질문은 동기 요청(item/tool/requestUserInput)과 비동기 메시지(agentMessage.questions)로 들어온다.
 */
export const NATIVE_BOT_ENGINE_FEATURES: Record<NativeBotEngine, { ask: boolean; questions: boolean; rules: boolean; mcp: boolean }> = {
  claude: { ask: true, questions: true, rules: true, mcp: true },
  codex: { ask: true, questions: true, rules: false, mcp: false },
  antigravity: { ask: false, questions: false, rules: true, mcp: false },
  grok: { ask: false, questions: false, rules: true, mcp: false },
};

/**
 * 그 에이전트가 그 수준에서 화면의 허락을 받을 수 있는지. 봇 설정·에이전트 전환·지침·실제 실행이 모두 이 판정을 쓴다.
 * Codex는 작업 수준에서만 묻는다: 샌드박스 밖에서 돌리려는 명령을 한 번씩 허락받고, 플랜 수준의 읽기 전용 샌드박스는 넓히지 않는다.
 */
export const nativeBotCanAsk = (engine: NativeBotEngine, level: NativeBotLevel): boolean =>
  NATIVE_BOT_ENGINE_FEATURES[engine].ask && (engine !== "codex" || level !== "read");

/** 차례의 종류. chat은 사람이 화면에서 보낸 말, delivery는 블루프린트 전달, schedule은 예약이다. */
export type NativeBotTurnKind = "chat" | "delivery" | "schedule";
/** 이 차례에 화면이 받는 물음. permission은 도구 호출의 허락, question은 에이전트의 질문이다. 둘은 따로 정한다. */
export type NativeBotAsks = { permission: boolean; question: boolean };

/**
 * 이 봇의 이 차례가 화면에 물을 수 있는 것.
 * - 허락: 「화면에서 허락받기」를 켠 봇이 전체 액세스가 아닐 때. 예약은 사람이 없을 수 있어 묻지 않고, Codex는 일반 채팅에서만 묻는다.
 * - 질문: 일반 채팅이면 권한 수준이나 「화면에서 허락받기」와 상관없이 받는다(질문은 권한을 넓히지 않는다). 예약과 전달은 받지 않는다.
 */
export function nativeBotAsks(bot: { engine: NativeBotEngine; level: NativeBotLevel; ask: boolean }, kind: NativeBotTurnKind): NativeBotAsks {
  const permission = bot.ask && bot.level !== "full" && nativeBotCanAsk(bot.engine, bot.level) && kind !== "schedule" && (bot.engine !== "codex" || kind === "chat");
  return { permission, question: kind === "chat" && NATIVE_BOT_ENGINE_FEATURES[bot.engine].questions };
}
/** 그 에이전트를 그 수준으로 쓸 때 알아 둘 것. 없으면 덧붙일 말이 없다. */
export function nativeBotEngineNote(engine: NativeBotEngine, level: NativeBotLevel): string | null {
  if (level === "full") return null;
  if (engine === "codex") return level === "read"
    ? "Codex는 샌드박스 안에서 돕니다. 이 PC의 파일을 모두 읽을 수 있습니다. 인터넷이 막혀 있어, 원격 서버에 둔 Relay 메모·Task도 다루지 못합니다."
    : "Codex는 샌드박스 안에서 돕니다. 허락한 폴더만 고치고 명령은 자유롭게 실행합니다. 인터넷이 막혀 있어, 원격 서버에 둔 Relay 메모·Task는 다루지 못합니다.";
  if (engine === "grok") return "Grok은 이 PC의 파일을 모두 읽을 수 있습니다. 허락하지 않은 일을 하려 하면 답이 거기서 멈추고, 무엇이 막혔는지 알려 줍니다.";
  if (engine === "antigravity") return "Antigravity는 허락하지 않은 일을 하려 하면 답이 거기서 멈추고, 무엇이 막혔는지 알려 줍니다.";
  return null;
}

/** 추론 강도. 모델마다 받는 값이 달라, 화면은 그 모델이 받는 것만 보인다. */
export const NATIVE_BOT_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const;
export type NativeBotEffort = (typeof NATIVE_BOT_EFFORTS)[number];

/** 추론 강도 하나. 비어 있으면 null(정하지 않음)이다. */
export function parseNativeBotEffort(value: unknown): NativeBotEffort | null {
  if (value === undefined || value === null || value === "") return null;
  if (!(NATIVE_BOT_EFFORTS as readonly unknown[]).includes(value)) invalid(`effort: ${NATIVE_BOT_EFFORTS.join("·")} 가운데 하나여야 합니다.`);
  return value as NativeBotEffort;
}

/** 모델 이름 하나. 비어 있으면 null(정하지 않음)이다. 명령 인자로 가므로 글자·숫자·`.`·`-`·`_`·`:`·`[`·`]`만 받는다. */
export function parseNativeBotModel(value: unknown): string | null {
  const model = text(value, "model", MAX_NATIVE_BOT_MODEL, false);
  if (model && !/^[A-Za-z0-9][A-Za-z0-9._:\[\]-]*$/.test(model)) invalid("model: 모델 이름 형식이 아닙니다.");
  return model || null;
}

/** 에이전트가 쓸 수 있는 모델 하나. efforts가 비면 추론 강도를 고를 수 없다. */
export type NativeBotModel = { id: string; label: string; efforts: NativeBotEffort[] };
/** 에이전트 하나의 모델. base는 모델을 고르지 않았을 때(에이전트의 기본값)의 이름과 추론 강도다. */
export type NativeBotModels = { engine: NativeBotEngine; models: NativeBotModel[]; base: { label?: string; efforts: NativeBotEffort[] }; error?: string };
export type NativeBotModelsResponse = { schemaVersion: 1; engines: NativeBotModels[] };
/** 에이전트 CLI 하나의 상태. ok가 아니면 reason에 까닭이 있다. */
export type NativeBotEngineStatus = { engine: NativeBotEngine; ok: boolean; version?: string; reason?: string; testedVersion?: string };

export const MAX_NATIVE_BOT_NAME = 60;
export const MAX_NATIVE_BOT_DESCRIPTION = 300;
export const MAX_NATIVE_BOT_MODEL = 80;
export const MAX_NATIVE_BOT_PATHS = 12;
export const MAX_NATIVE_BOT_TOOLS = 40;
export const MAX_NATIVE_BOT_TOOL = 200;
export const MAX_NATIVE_BOT_SOUL = 50_000;
export const MAX_NATIVE_BOT_MEMORY = 200_000;
/** SOUL.md 가운데 봇이 스스로 다듬는 자율 영역의 길이. */
export const MAX_NATIVE_BOT_SOUL_OWN = 20_000;
/** 스킬 하나의 지침(SKILL.md) 길이와, 봇 하나에 배정할 수 있는 스킬 수. */
export const MAX_NATIVE_BOT_SKILL = 60_000;
export const MAX_NATIVE_BOT_SKILLS = 30;
/** 성격·기억 파일마다 남겨 두는 변경 이력의 수. 넘으면 오래된 것부터 지운다. */
export const MAX_NATIVE_BOT_REVISIONS = 40;
export const MAX_NATIVE_BOT_MCP = 20_000;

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
  /** 봇이 쓸 MCP 서버(`{"mcpServers": {…}}` JSON). 비면 없다. Claude Code 봇만 쓴다. */
  mcp: string;
  /** 허락하지 않은 일을 하려 할 때 채팅 화면에서 물어본다. 꺼져 있으면 묻지 않고 거부한다. */
  ask: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
};

/** 봇 설정 화면이 받는 봇 하나. home은 집 폴더의 절대 경로, running은 지금 도는(줄 선 것 포함) 실행 수다. */
export type NativeBotView = NativeBot & {
  home: string; running: number;
  /** 다른 PC에서 실행되는 봇일 때만 채운다. */
  peer?: { id: string; name: string; ready: boolean };
  /** 배정한 스킬의 이름. 옛 서버는 주지 않는다. */
  skills?: string[];
  /** 선택한 프로필의 버전. null이면 기본 아이콘, 옛 서버에서는 생략한다. */
  profile?: string | null;
};

/** 한도 정보의 한 구간(5시간·7일). utilization은 0–1, resetsAt은 epoch 초다. */
export type NativeBotRateWindow = { utilization?: number; resetsAt?: number; status?: string };
export type NativeBotRate = { status?: string; resetsAt?: number; fiveHour?: NativeBotRateWindow; sevenDay?: NativeBotRateWindow; at: number };

/**
 * 에이전트에 로그인한 구독의 한도 한 구간. ratio는 쓴 만큼(0–1), resetsAt은 다시 차는 시각(epoch 초)이다.
 * group은 한도가 모델마다 따로인 에이전트(Antigravity)의 모델 묶음 이름이다.
 */
export type AgentUsageWindow = { label: string; ratio: number; resetsAt?: number; group?: string };
/** 이 PC에 로그인한 에이전트의 구독 사용량. 알 수 없으면 windows가 비고 reason에 까닭이 있다. */
export type AgentUsage = { engine: NativeBotEngine; plan?: string; windows: AgentUsageWindow[]; at: number; reason?: string; accountId?: string; accountLabel?: string };
export type AgentUsageResponse = { schemaVersion: 1; usage: AgentUsage };

/** 봇을 만들고 설정할 수 있는 다른 PC. engines는 그 PC의 에이전트 CLI 상태다. */
export type NativeBotPc = { id: string; name: string; engines: NativeBotEngineStatus[] };
export type NativeBotListResponse = {
  schemaVersion: 1;
  items: NativeBotView[];
  /** 채팅 공유를 켜고 연결돼 있는 다른 PC와, 이 목록을 준 PC의 이름. 중앙 채팅을 쓰지 않거나 옛 PC면 생략한다. */
  pcs?: NativeBotPc[];
  pcName?: string;
  /** 에이전트 CLI들의 상태. */
  engines: NativeBotEngineStatus[];
  /** Claude Code의 마지막 실행이 알려 준 구독 한도와 로그인 종류(apiKeySource가 none이 아니면 API 요금으로 나간다). */
  rate: NativeBotRate | null;
  apiKeySource: string | null;
};
export type NativeBotResponse = { schemaVersion: 1; bot: NativeBotView };
/** version은 지금 글의 버전이다. 고쳐 보낼 때 base로 돌려주면 그 사이 다른 쪽이 고친 것을 덮어쓰지 않는다. 옛 서버는 주지 않는다. */
export type NativeBotTextResponse = { schemaVersion: 1; text: string; version?: string };
export type NativeBotMemoryFile = { name: string; size: number; updatedAt: number; version?: string };
export type NativeBotMemoryResponse = { schemaVersion: 1; files: NativeBotMemoryFile[] };
/**
 * 기억의 범위. bot은 그 봇의 어느 채팅에서나 보는 기억, project는 그 프로젝트 폴더를 맡은 봇들이 함께 보는 기억, room은 그 봇이 대화방 하나(와 그 방의 스페이스)에서 쌓은 기억이다.
 * detail은 프로젝트의 경로나 방의 스페이스 이름이다.
 */
export type BotMemoryScope = { id: string; kind: "bot" | "project" | "room"; title: string; detail: string; files: number; updatedAt: number | null };
export type BotMemoryScopesResponse = { schemaVersion: 1; scopes: BotMemoryScope[] };

/**
 * SOUL.md의 두 영역. fixed는 주인이 정하는 정체성·역할·필수 원칙이고 봇은 바꿀 수 없다.
 * own은 봇이 피드백과 경험으로 다듬는 말투와 일하는 방식이다(`relay self soul`). 파일에서는 SOUL_SELF_MARK 줄이 둘을 가른다.
 */
export type NativeBotSoul = { fixed: string; own: string; version: string; baseSkill?: { body: string; revision: string; saved: boolean } };
export type NativeBotSoulResponse = { schemaVersion: 1; text: string } & NativeBotSoul;

/** 누가 바꿨는지. owner: 주인(화면·CLI) · bot: 봇이 `relay self`로 · direct: 파일을 직접 고친 것을 Relay가 알아챔 */
export const NATIVE_BOT_REVISION_BY = ["owner", "bot", "direct"] as const;
export type NativeBotRevisionBy = (typeof NATIVE_BOT_REVISION_BY)[number];
export const NATIVE_BOT_REVISION_BY_LABELS: Record<NativeBotRevisionBy, string> = { owner: "주인", bot: "봇", direct: "파일을 직접 고침" };
/** 변경 이력 한 건. rev는 그 글(성격 또는 기억 파일 하나) 안에서 1부터 오르는 번호다. removed는 지운 기록이다. */
export type NativeBotRevision = { rev: number; at: number; by: NativeBotRevisionBy; note: string; size: number; version: string; removed?: boolean; runId?: string; chatId?: string };
export type NativeBotHistoryResponse = { schemaVersion: 1; items: NativeBotRevision[] };
export type NativeBotRevisionResponse = { schemaVersion: 1; revision: NativeBotRevision; text: string; fixed?: string; own?: string };

/** Bots에서 관리하는 스킬 하나. bots는 이 스킬을 배정한 봇의 ID다. */
export type NativeBotSkill = { name: string; description: string; size: number; updatedAt: number; files: number; bots: string[] };
export type NativeBotSkillsResponse = { schemaVersion: 1; skills: NativeBotSkill[] };
export type NativeBotSkillResponse = { schemaVersion: 1; skill: NativeBotSkill; text: string };
export type NativeBotAssignedResponse = { schemaVersion: 1; names: string[]; skills: NativeBotSkill[] };

export type NativeBotInput = {
  name: string; description: string; engine: NativeBotEngine; model: string | null; effort: NativeBotEffort | null; level: NativeBotLevel;
  projectPaths: string[]; allowedTools: string[]; mcp: string; ask: boolean; enabled: boolean;
};

const CONTROL = /[\x00-\x1f\x7f]/;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const KEYS = ["name", "description", "engine", "model", "effort", "level", "projectPaths", "allowedTools", "mcp", "ask", "enabled"] as const;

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

/** MCP 서버 이름은 도구 이름(`mcp__<서버>__<도구>`)에 들어간다. */
const MCP_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]|_(?!_)){0,39}$/;

/** 봇이 쓸 MCP 설정 글을 검사하고 가지런히 한다. 서버가 없으면 빈 글이다. */
function mcpText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > MAX_NATIVE_BOT_MCP) invalid(`mcp: ${MAX_NATIVE_BOT_MCP.toLocaleString("en-US")}자 이내의 JSON이어야 합니다.`);
  if (!(value as string).trim()) return "";
  let parsed: unknown;
  try { parsed = JSON.parse(value as string); } catch { invalid("mcp: JSON을 읽을 수 없습니다. 쉼표와 따옴표를 확인해 주세요."); }
  if (!isRecord(parsed)) invalid("mcp: { \"mcpServers\": { … } } 꼴이어야 합니다.");
  for (const key of Object.keys(parsed)) if (key !== "mcpServers") invalid(`mcp: 모르는 항목입니다: ${clipKey(key)}. 서버는 mcpServers 안에 적습니다.`);
  const servers = parsed.mcpServers ?? {};
  if (!isRecord(servers)) invalid("mcp: mcpServers는 이름과 설정의 묶음이어야 합니다.");
  for (const [name, server] of Object.entries(servers)) {
    if (!MCP_NAME.test(name)) invalid(`mcp: 서버 이름은 영문·숫자·-·_로 40자까지 적습니다(__는 쓸 수 없습니다): ${clipKey(name)}`);
    if (!isRecord(server)) invalid(`mcp.${name}: 설정은 객체여야 합니다.`);
    const local = typeof server.command === "string" && server.command.trim() !== "";
    const remote = typeof server.url === "string" && /^https?:\/\//.test(server.url);
    if (local === remote) invalid(`mcp.${name}: 실행할 command나 http로 시작하는 url 가운데 하나를 적습니다.`);
    if (remote && server.type !== "http" && server.type !== "sse") invalid(`mcp.${name}: url을 쓰는 서버는 type에 http나 sse를 적습니다.`);
    if (server.args !== undefined && (!Array.isArray(server.args) || server.args.some((item) => typeof item !== "string"))) invalid(`mcp.${name}.args: 글의 목록이어야 합니다.`);
    for (const field of ["env", "headers"] as const) {
      const entries = server[field];
      if (entries !== undefined && (!isRecord(entries) || Object.values(entries).some((item) => typeof item !== "string"))) invalid(`mcp.${name}.${field}: 이름과 글의 묶음이어야 합니다.`);
    }
  }
  return Object.keys(servers).length ? JSON.stringify({ mcpServers: servers }, null, 2) : "";
}

const clipKey = (key: string) => (key.length > 40 ? `${key.slice(0, 40)}…` : key);

/** MCP 설정에 든 서버 이름. */
export function nativeBotMcpServers(mcp: string): string[] {
  if (!mcp) return [];
  try { return Object.keys((JSON.parse(mcp) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {}); } catch { return []; }
}

/**
 * 봇 만들기·고치기의 본문. partial이면 준 항목만 돌려준다(고치기).
 */
export function parseNativeBotInput(value: unknown, partial = false): Partial<NativeBotInput> {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  for (const key of Object.keys(value)) if (!(KEYS as readonly string[]).includes(key)) invalid(`요청: 허용하지 않는 항목입니다: ${key}`);
  const has = (key: (typeof KEYS)[number]) => value[key] !== undefined;
  const result: Partial<NativeBotInput> = {};
  if (!partial || has("name")) result.name = text(value.name, "name", MAX_NATIVE_BOT_NAME, true);
  if (!partial || has("description")) result.description = text(value.description, "description", MAX_NATIVE_BOT_DESCRIPTION, false);
  if (has("engine") && partial) invalid("engine: 에이전트는 봇을 만들 때만 고릅니다.");
  if (!partial) {
    const engine = value.engine ?? "claude";
    if (!(NATIVE_BOT_ENGINES as readonly unknown[]).includes(engine)) invalid(`engine: ${NATIVE_BOT_ENGINES.join("·")} 가운데 하나여야 합니다.`);
    result.engine = engine as NativeBotEngine;
  }
  if (!partial || has("model")) result.model = parseNativeBotModel(value.model);
  if (!partial || has("effort")) {
    result.effort = parseNativeBotEffort(value.effort);
  }
  if (!partial || has("level")) {
    // 승인이나 허용 목록을 지정한 기존 호출은 제한된 작업 권한을 유지한다.
    const restricted = value.ask === true || (Array.isArray(value.allowedTools) && value.allowedTools.length > 0);
    const level = value.level === undefined && !partial ? (restricted ? "work" : DEFAULT_NATIVE_BOT_LEVEL) : value.level;
    if (!(NATIVE_BOT_LEVELS as readonly unknown[]).includes(level)) invalid(`level: ${NATIVE_BOT_LEVELS.join("·")} 가운데 하나여야 합니다.`);
    result.level = level as NativeBotLevel;
  }
  if (!partial || has("projectPaths")) result.projectPaths = list(value.projectPaths, "projectPaths", MAX_NATIVE_BOT_PATHS, projectPath);
  if (!partial || has("allowedTools")) result.allowedTools = list(value.allowedTools, "allowedTools", MAX_NATIVE_BOT_TOOLS, toolRule);
  if (!partial || has("mcp")) result.mcp = mcpText(value.mcp);
  if (!partial || has("ask")) {
    if (value.ask !== undefined && typeof value.ask !== "boolean") invalid("ask: boolean이어야 합니다.");
    result.ask = value.ask === true;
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
  for (const key of Object.keys(value)) if (key !== "text" && key !== "name" && key !== "base" && key !== "scope") invalid(`요청: 허용하지 않는 항목입니다: ${key}`);
  if (typeof value.text !== "string") invalid("text: 문자열이어야 합니다.");
  const body = (value.text as string).replace(/\r\n?/g, "\n");
  if (Array.from(body).length > max) invalid(`text: ${max.toLocaleString("en-US")}자 이내여야 합니다.`);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body)) invalid("text: 제어 문자는 쓸 수 없습니다.");
  return body;
}

const BODY_CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
/** SOUL.md에서 고정 영역과 자율 영역을 가르는 줄. 이 줄부터 아래가 자율 영역이다. */
export const SOUL_SELF_MARK = "<!-- relay:self 아래는 봇이 스스로 다듬는 자율 영역입니다. 봇은 `relay self soul`로 고칩니다. 위쪽은 주인만 고칩니다. -->";
const SOUL_SELF_LINE = /^[ \t]*<!--\s*relay:self\b[^\n]*-->[ \t]*$/m;
/** 글에 영역을 가르는 줄이 들어 있는지. 영역 안의 글에는 둘 수 없다. */
export const hasSoulMark = (text: string) => SOUL_SELF_LINE.test(text);

/** SOUL.md를 두 영역으로 가른다. 가르는 줄이 없으면 모두 고정 영역이다. */
export function splitSoul(text: string): { fixed: string; own: string } {
  const body = text.replace(/\r\n?/g, "\n");
  const match = SOUL_SELF_LINE.exec(body);
  if (!match) return { fixed: body, own: "" };
  // 자율 영역에 가르는 줄이 또 있으면 글로 남기지 않는다(영역이 다시 갈리지 않게 한다).
  const own = body.slice(match.index + match[0].length).split("\n").filter((line) => !SOUL_SELF_LINE.test(line)).join("\n").trim();
  return { fixed: `${body.slice(0, match.index).trimEnd()}\n`, own };
}

/** 두 영역을 SOUL.md 한 파일로 잇는다. 자율 영역이 비면 가르는 줄을 두지 않는다. */
export function composeSoul(fixed: string, own: string): string {
  const head = `${fixed.replace(/\r\n?/g, "\n").trimEnd()}\n`;
  const tail = own.replace(/\r\n?/g, "\n").trim();
  return tail ? `${head}\n${SOUL_SELF_MARK}\n\n${tail}\n` : head;
}

/** 버전(base)의 꼴. 글의 SHA-256 앞 12자이고, 아직 없는 파일은 `new`다. */
export const NATIVE_BOT_NEW = "new";
export function nativeBotBase(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !/^(?:[a-f0-9]{12}|new)$/.test(value)) invalid("base: 읽을 때 받은 버전을 그대로 주세요.");
  return value as string;
}

const body = (value: unknown, field: string, max: number): string => {
  if (typeof value !== "string") invalid(`${field}: 문자열이어야 합니다.`);
  const text = (value as string).replace(/\r\n?/g, "\n");
  if (Array.from(text).length > max) invalid(`${field}: ${max.toLocaleString("en-US")}자 이내여야 합니다.`);
  if (BODY_CONTROL.test(text)) invalid(`${field}: 제어 문자는 쓸 수 없습니다.`);
  return text;
};

/** 주인이 SOUL.md를 고치는 본문. 영역을 나눠 주거나({fixed, own}) 통째로 준다({text}, 옛 화면). */
export function parseNativeBotSoul(value: unknown): { fixed: string; own: string; base?: string } {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  for (const key of Object.keys(value)) if (!["text", "fixed", "own", "base"].includes(key)) invalid(`요청: 허용하지 않는 항목입니다: ${key}`);
  const base = nativeBotBase(value.base);
  const whole = value.text !== undefined;
  if (whole && (value.fixed !== undefined || value.own !== undefined)) invalid("text와 fixed·own은 함께 줄 수 없습니다.");
  const parts = whole ? splitSoul(body(value.text, "text", MAX_NATIVE_BOT_SOUL)) : { fixed: body(value.fixed, "fixed", MAX_NATIVE_BOT_SOUL), own: body(value.own ?? "", "own", MAX_NATIVE_BOT_SOUL_OWN) };
  if (!whole && (hasSoulMark(parts.fixed) || hasSoulMark(parts.own))) invalid("영역을 가르는 줄(relay:self)은 글 안에 적을 수 없습니다.");
  if (Array.from(parts.own).length > MAX_NATIVE_BOT_SOUL_OWN) invalid(`own: ${MAX_NATIVE_BOT_SOUL_OWN.toLocaleString("en-US")}자 이내여야 합니다.`);
  if (Array.from(composeSoul(parts.fixed, parts.own)).length > MAX_NATIVE_BOT_SOUL) invalid(`SOUL.md는 ${MAX_NATIVE_BOT_SOUL.toLocaleString("en-US")}자 이내여야 합니다.`);
  return { ...parts, ...(base ? { base } : {}) };
}

/** 봇이 자율 영역에 적는 글. 가르는 줄을 넣어 고정 영역을 건드릴 수 없다. */
export function nativeBotSoulOwn(value: unknown): string {
  const text = body(value, "자율 영역", MAX_NATIVE_BOT_SOUL_OWN).trim();
  if (hasSoulMark(text)) invalid("자율 영역에는 영역을 가르는 줄(relay:self)을 적을 수 없습니다. 고정 영역은 주인만 고칩니다.");
  return text;
}

/** 이력 번호. */
export function nativeBotRevision(value: unknown): number {
  const rev = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : value;
  if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 1) invalid("rev: 이력 번호(1 이상의 정수)가 필요합니다.");
  return rev as number;
}

/** 스킬 이름. 폴더 이름이자 에이전트가 부르는 이름이다. */
export function nativeBotSkillName(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(value) || value.includes("--")) invalid("스킬 이름은 영문 소문자·숫자·-로 63자까지 적습니다.");
  return value as string;
}

/** 봇에 배정할 스킬 이름들. */
export function parseNativeBotSkillNames(value: unknown): string[] {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  for (const key of Object.keys(value)) if (key !== "names") invalid(`요청: 허용하지 않는 항목입니다: ${key}`);
  return list(value.names, "names", MAX_NATIVE_BOT_SKILLS, (item) => nativeBotSkillName(item));
}

/** 스킬 만들기·고치기의 본문. text는 SKILL.md 전체다. */
export function parseNativeBotSkill(value: unknown): { name: string; text: string; base?: string } {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  for (const key of Object.keys(value)) if (!["name", "text", "base"].includes(key)) invalid(`요청: 허용하지 않는 항목입니다: ${key}`);
  const base = nativeBotBase(value.base);
  return { name: nativeBotSkillName(value.name), text: body(value.text, "text", MAX_NATIVE_BOT_SKILL), ...(base ? { base } : {}) };
}

/** 기억의 범위(`project:<16자>`·`room:<16자>`). 없거나 `bot`이면 봇 기억이라 undefined다. */
export function botMemoryScopeId(value: unknown, field = "scope"): string | undefined {
  if (value === undefined || value === null || value === "bot") return undefined;
  if (typeof value !== "string" || !/^(?:project|room):[a-f0-9]{16}$/.test(value)) invalid(`${field}: 기억의 범위가 올바르지 않습니다.`);
  return value as string;
}

/** 기억 폴더 안의 파일 이름. 폴더를 벗어나지 못하게 한 층의 `.md` 이름만 받는다. */
export function nativeBotMemoryName(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9가-힣][A-Za-z0-9가-힣._ -]{0,118}\.md$/.test(value) || value.includes("..")) invalid("name: 기억 파일 이름은 .md로 끝나는 한 층의 이름이어야 합니다.");
  return value as string;
}
