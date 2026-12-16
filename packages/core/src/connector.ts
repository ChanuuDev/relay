import { invalid, RelayError } from "./errors.js";

/**
 * 커넥터: 사용자가 Relay에 등록한 외부 서비스 계정과, 봇마다 쓸 계정·허용 행동의 계약.
 *
 * - 계정은 사용자의 것이다. 봇 전용 계정을 만들지 않고, 같은 서비스의 계정 여러 개를 한 봇에 함께 줄 수 있다.
 * - 토큰과 OAuth 클라이언트 비밀은 그 PC의 로컬 폴더에만 두고, API와 화면에는 표시용 정보만 주고받는다.
 * - 봇은 `relay connector …`로 Relay를 거쳐서만 계정을 쓴다. Relay가 계정마다 허용한 행동인지 확인한다.
 */

export const CONNECTOR_SERVICES = ["gmail", "google-drive"] as const;
export type ConnectorService = typeof CONNECTOR_SERVICES[number];
export const CONNECTOR_SERVICE_LABELS: Record<ConnectorService, string> = { gmail: "Gmail", "google-drive": "Google Drive" };

/** 계정에서 할 수 있는 일. 서비스마다 쓰는 것이 다르다. */
export type ConnectorAction = "read" | "draft" | "send" | "write";
export const CONNECTOR_ACTIONS: Record<ConnectorService, readonly ConnectorAction[]> = { gmail: ["read", "draft", "send"], "google-drive": ["read", "write"] };
export const CONNECTOR_ACTION_LABELS: Record<ConnectorService, Partial<Record<ConnectorAction, string>>> = {
  gmail: { read: "조회", draft: "초안 작성", send: "발송" },
  "google-drive": { read: "조회", write: "올리기·고치기" },
};
export const CONNECTOR_ACTION_HINTS: Record<ConnectorService, Partial<Record<ConnectorAction, string>>> = {
  gmail: { read: "메일을 찾고 읽습니다", draft: "임시보관함에 초안을 만듭니다(보내지 않습니다)", send: "이 계정으로 메일을 보냅니다" },
  "google-drive": { read: "파일을 찾고 내용을 읽습니다", write: "새 파일을 올리고 Relay가 올린 파일을 고칩니다" },
};
export const connectorActionLabel = (service: ConnectorService, action: ConnectorAction) => CONNECTOR_ACTION_LABELS[service][action] ?? action;

/** OAuth 클라이언트를 등록하는 곳. Gmail과 Google Drive는 Google의 클라이언트 하나를 함께 쓴다. */
export const CONNECTOR_PROVIDERS = ["google"] as const;
export type ConnectorProvider = typeof CONNECTOR_PROVIDERS[number];
export const CONNECTOR_PROVIDER_OF: Record<ConnectorService, ConnectorProvider> = { gmail: "google", "google-drive": "google" };

export const CONNECTOR_ACCOUNT_ID = /^con_[a-f0-9]{12}$/;
export const MAX_CONNECTOR_ACCOUNTS = 20;
export const MAX_CONNECTOR_LABEL = 40;

export type ConnectorAccount = {
  /** `con_<12자리 hex>` */
  id: string;
  service: ConnectorService;
  /** 그 서비스의 계정 주소(메일 주소). */
  address: string;
  /** 사용자가 붙인 이름(「업무」「개인」). 붙이지 않았으면 주소다. 봇은 이 이름이나 주소로 계정을 가리킨다. */
  label: string;
  /** 계정의 주인이 Relay에 동의해 준 일. 봇에 주는 허용 행동은 이 안에서 고른다. */
  actions: ConnectorAction[];
  /** expired면 동의가 끊겼다. 다시 연결하기 전에는 쓸 수 없다. */
  state: "ready" | "expired";
  createdAt: number;
  updatedAt: number;
};

/** 봇 하나에 준 계정 하나와 그 계정에서 허용한 행동. */
export type ConnectorGrant = { accountId: string; actions: ConnectorAction[] };

export type ConnectorAppView = { configured: boolean; /** 등록한 클라이언트 ID의 끝 몇 글자(알아보기 위한 것). */ hint: string | null };
export type ConnectorsResponse = {
  schemaVersion: 1;
  apps: Record<ConnectorProvider, ConnectorAppView>;
  accounts: ConnectorAccount[];
  /** 봇 ID → 그 봇에 준 계정들. */
  grants: Record<string, ConnectorGrant[]>;
};
export type ConnectorGrantsResponse = { schemaVersion: 1; grants: ConnectorGrant[]; accounts: ConnectorAccount[] };
/** 계정 연결을 시작한 결과. 사용자가 url을 브라우저로 열어 동의하면 그 PC의 Relay가 받아 계정을 더한다. */
export type ConnectorConnectResponse = { schemaVersion: 1; url: string; state: string; expiresAt: number };

const record = (value: unknown, where: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${where}: 요청 본문이 객체여야 합니다.`);
  return value as Record<string, unknown>;
};
const only = (given: Record<string, unknown>, keys: readonly string[], where: string) => {
  for (const key of Object.keys(given)) if (!keys.includes(key)) invalid(`${where}: 허용하지 않는 항목입니다: ${key}`);
};

export function parseConnectorService(value: unknown): ConnectorService {
  if (!(CONNECTOR_SERVICES as readonly unknown[]).includes(value)) invalid(`service: ${CONNECTOR_SERVICES.join("·")} 가운데 하나여야 합니다.`);
  return value as ConnectorService;
}
export function parseConnectorProvider(value: unknown): ConnectorProvider {
  if (!(CONNECTOR_PROVIDERS as readonly unknown[]).includes(value)) invalid(`provider: ${CONNECTOR_PROVIDERS.join("·")} 가운데 하나여야 합니다.`);
  return value as ConnectorProvider;
}
export function parseConnectorAccountId(value: unknown): string {
  if (typeof value !== "string" || !CONNECTOR_ACCOUNT_ID.test(value)) invalid("account: 연결 계정 ID 형식이 아닙니다.");
  return value as string;
}
/** 계정에 붙이는 이름. 봇이 명령 줄에서 가리키므로 줄바꿈과 따옴표를 받지 않는다. */
export function parseConnectorLabel(value: unknown, required = false): string | undefined {
  if (value === undefined || value === null || value === "") { if (required) invalid("label: 이름이 필요합니다."); return undefined; }
  if (typeof value !== "string") invalid("label: 문자열이어야 합니다.");
  const label = (value as string).trim().replace(/\s+/g, " ");
  if (!label) { if (required) invalid("label: 이름이 필요합니다."); return undefined; }
  if (label.length > MAX_CONNECTOR_LABEL) invalid(`label: ${MAX_CONNECTOR_LABEL}자까지 쓸 수 있습니다.`);
  if (/["'`\\\u0000-\u001f]/.test(label)) invalid("label: 따옴표·역슬래시·제어 문자는 쓸 수 없습니다.");
  return label;
}
/** 그 서비스에 있는 행동만, 정해진 순서로. */
export function parseConnectorActions(service: ConnectorService, value: unknown): ConnectorAction[] {
  if (!Array.isArray(value)) invalid("actions: 배열이어야 합니다.");
  const known = CONNECTOR_ACTIONS[service];
  for (const item of value as unknown[]) if (!(known as readonly unknown[]).includes(item)) invalid(`actions: ${CONNECTOR_SERVICE_LABELS[service]}에는 ${known.join("·")}만 있습니다.`);
  return known.filter((action) => (value as unknown[]).includes(action));
}

export type ConnectorAppInput = { provider: ConnectorProvider; clientId: string; clientSecret: string };
export function parseConnectorApp(value: unknown): ConnectorAppInput {
  const body = record(value, "OAuth 클라이언트"); only(body, ["provider", "clientId", "clientSecret"], "OAuth 클라이언트");
  const text = (key: "clientId" | "clientSecret", max: number) => {
    const given = body[key];
    if (typeof given !== "string" || !given.trim()) invalid(`${key}: 값이 필요합니다.`);
    const trimmed = (given as string).trim();
    if (trimmed.length > max || /\s/.test(trimmed)) invalid(`${key}: 공백 없이 ${max}자까지입니다.`);
    return trimmed;
  };
  return { provider: parseConnectorProvider(body.provider), clientId: text("clientId", 200), clientSecret: text("clientSecret", 200) };
}
export function parseConnectorAppDelete(value: unknown): { provider: ConnectorProvider } {
  const body = record(value, "OAuth 클라이언트 지우기"); only(body, ["provider"], "OAuth 클라이언트 지우기");
  return { provider: parseConnectorProvider(body.provider) };
}

/** 새 계정을 연결하거나(service), 있는 계정의 동의를 다시 받는다(account). */
export type ConnectorConnectInput = { service: ConnectorService; label?: string; account?: string };
export function parseConnectorConnect(value: unknown): ConnectorConnectInput {
  const body = record(value, "계정 연결"); only(body, ["service", "label", "account"], "계정 연결");
  const label = parseConnectorLabel(body.label);
  return { service: parseConnectorService(body.service), ...(label ? { label } : {}), ...(body.account !== undefined ? { account: parseConnectorAccountId(body.account) } : {}) };
}
export function parseConnectorRename(value: unknown): { account: string; label: string } {
  const body = record(value, "계정 이름 바꾸기"); only(body, ["account", "label"], "계정 이름 바꾸기");
  return { account: parseConnectorAccountId(body.account), label: parseConnectorLabel(body.label, true)! };
}
export function parseConnectorDelete(value: unknown): { account: string } {
  const body = record(value, "계정 지우기"); only(body, ["account"], "계정 지우기");
  return { account: parseConnectorAccountId(body.account) };
}
/** 봇에 줄 계정들을 통째로 바꾼다. 행동이 서비스에 맞는지는 계정을 아는 쪽(PC)이 본다. */
export function parseConnectorGrants(value: unknown): { accountId: string; actions: string[] }[] {
  const body = record(value, "계정 부여"); only(body, ["grants"], "계정 부여");
  if (!Array.isArray(body.grants)) invalid("grants: 배열이어야 합니다.");
  const seen = new Set<string>();
  return (body.grants as unknown[]).map((item) => {
    const one = record(item, "grants"); only(one, ["accountId", "actions"], "grants");
    const accountId = parseConnectorAccountId(one.accountId);
    if (seen.has(accountId)) invalid("grants: 같은 계정이 두 번 들어 있습니다.");
    seen.add(accountId);
    if (!Array.isArray(one.actions) || one.actions.some((action) => typeof action !== "string")) invalid("actions: 문자열 배열이어야 합니다.");
    return { accountId, actions: one.actions as string[] };
  });
}

/** 봇이 쓸 수 없는 계정이거나 허용하지 않은 행동이다. */
export const connectorDenied = (message: string, details?: Record<string, unknown>) => new RelayError("CONNECTOR_DENIED", message, 2, 403, details);
/** 어느 계정으로 할지 분명하지 않다. 사용자에게 확인한 뒤 `--account`로 다시 부른다. */
export const connectorAccountRequired = (message: string, details?: Record<string, unknown>) => new RelayError("CONNECTOR_ACCOUNT_REQUIRED", message, 2, 409, details);
/** 계정의 동의가 끊겼다. 주인이 다시 연결해야 한다. */
export const connectorExpired = (message: string) => new RelayError("CONNECTOR_EXPIRED", message, 4, 409, { retryable: false });
/** 보냈는지 알 수 없다. 다시 보내기 전에 확인이 필요하다. */
export const connectorUncertain = (message: string, details?: Record<string, unknown>) => new RelayError("CONNECTOR_UNCERTAIN", message, 4, 409, details);
/** 외부 서비스가 거절했거나 닿지 않았다. */
export const connectorFailed = (message: string, status = 502, details?: Record<string, unknown>) => new RelayError("CONNECTOR_FAILED", message, 4, status, details);
