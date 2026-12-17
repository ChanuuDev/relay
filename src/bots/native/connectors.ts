import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import {
  CONNECTOR_ACTIONS, CONNECTOR_PROVIDER_OF, CONNECTOR_SERVICE_LABELS, MAX_CONNECTOR_ACCOUNTS, connectorAccountRequired, connectorActionLabel, connectorDenied, connectorExpired, connectorFailed,
  parseConnectorActions,
  type ConnectorAccount, type ConnectorAction, type ConnectorAppInput, type ConnectorConnectInput, type ConnectorConnectResponse, type ConnectorGrant, type ConnectorProvider,
  type ConnectorService, type ConnectorsResponse,
} from "@relay/core";
import { RelayError } from "../../errors";
import { outward, requireTrial } from "../../staging";
import { localDirectory, writeJson } from "../../storage/profile";

/**
 * 커넥터의 PC 쪽 저장소: 등록한 외부 서비스 계정, 봇마다 준 계정과 허용 행동, OAuth 동의 흐름, 토큰.
 *
 * - 자리: `<저장소>/local/connectors/`. `registry.json`(OAuth 클라이언트·계정·부여)과 `tokens/<계정 ID>.json`(갱신 토큰).
 *   이 PC에만 두고 사용자만 읽는다. 원격 서버·브라우저·봇의 지침에는 토큰을 보내지 않는다.
 * - 봇은 `relay connector …`로만 계정을 쓴다. 그때마다 pick()이 그 봇에 준 계정인지, 허용한 행동인지 본다.
 * - 어느 계정인지 봇이 밝히지 않았고 고를 수 있는 계정이 여럿이면 고르지 않는다. 사용자에게 확인하게 한다.
 */

const SCOPE = "https://www.googleapis.com/auth/";
/** 동의를 청할 범위. Gmail의 compose는 초안과 발송을, Drive의 drive.file은 Relay가 올린 파일만 다룬다. */
const REQUESTED: Record<ConnectorService, string[]> = {
  gmail: [`${SCOPE}gmail.readonly`, `${SCOPE}gmail.compose`],
  "google-drive": [`${SCOPE}drive.readonly`, `${SCOPE}drive.file`],
};
/** 행동마다 그 일을 할 수 있게 하는 범위들. 사용자가 동의 화면에서 일부만 골랐으면 그만큼만 할 수 있다. */
const ENABLES: Record<ConnectorService, Partial<Record<ConnectorAction, string[]>>> = {
  gmail: {
    read: [`${SCOPE}gmail.readonly`, `${SCOPE}gmail.modify`, "https://mail.google.com/"],
    draft: [`${SCOPE}gmail.compose`, `${SCOPE}gmail.modify`, "https://mail.google.com/"],
    send: [`${SCOPE}gmail.send`, `${SCOPE}gmail.compose`, `${SCOPE}gmail.modify`, "https://mail.google.com/"],
  },
  "google-drive": { read: [`${SCOPE}drive.readonly`, `${SCOPE}drive`], write: [`${SCOPE}drive.file`, `${SCOPE}drive`] },
};
const actionsOf = (service: ConnectorService, scopes: readonly string[]): ConnectorAction[] =>
  CONNECTOR_ACTIONS[service].filter((action) => ENABLES[service][action]!.some((scope) => scopes.includes(scope)));

export type GoogleEndpoints = { auth: string; token: string; revoke: string; gmail: string; drive: string; upload: string };
/** Google의 주소. 시험에서는 `RELAY_CONNECTOR_GOOGLE_BASE`로 이 PC의 가짜 서버를 가리킨다(루프백 주소만 받는다). */
export function googleEndpoints(env: NodeJS.ProcessEnv = process.env): GoogleEndpoints {
  const base = env.RELAY_CONNECTOR_GOOGLE_BASE?.trim().replace(/\/+$/, "");
  if (base) {
    if (!/^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(base)) throw new RelayError("INVALID_CONFIG", "RELAY_CONNECTOR_GOOGLE_BASE는 이 PC의 주소(http://127.0.0.1:<포트>)만 받습니다.");
    return { auth: `${base}/o/oauth2/v2/auth`, token: `${base}/token`, revoke: `${base}/revoke`, gmail: `${base}/gmail/v1`, drive: `${base}/drive/v3`, upload: `${base}/upload/drive/v3` };
  }
  return {
    auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", revoke: "https://oauth2.googleapis.com/revoke",
    gmail: "https://gmail.googleapis.com/gmail/v1", drive: "https://www.googleapis.com/drive/v3", upload: "https://www.googleapis.com/upload/drive/v3",
  };
}

type Stored = ConnectorAccount & { scopes: string[] };
type App = { clientId: string; clientSecret: string };
type Registry = { version: 1; apps: Partial<Record<ConnectorProvider, App>>; accounts: Stored[]; grants: Record<string, ConnectorGrant[]> };
type Tokens = { refreshToken: string; accessToken?: string; expiresAt?: number };
type Pending = { service: ConnectorService; verifier: string; redirectUri: string; label?: string; account?: string; expiresAt: number };

const EMPTY: Registry = { version: 1, apps: {}, accounts: [], grants: {} };
const BOT_ID = /^bot_[a-f0-9]{12}$/;
const LOCK_MS = 5_000;
const PENDING_MS = 10 * 60_000;
const MAX_PENDING = 8;
const TIMEOUT_MS = 30_000;
const pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const b64url = (value: Buffer) => value.toString("base64url");
const view = ({ scopes: _scopes, ...account }: Stored): ConnectorAccount => account;
const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/** 봇의 지침에 싣는 「연결 계정」 절. 토큰은 싣지 않는다. */
export function connectorGuide(accounts: readonly PickedAccount[]): string {
  const has = (service: ConnectorService) => accounts.some((item) => item.account.service === service);
  return [
    "## 연결 계정",
    "",
    "주인이 이 봇에 준 외부 서비스 계정입니다. `relay connector`로만 쓰고, 계정마다 허용한 일만 할 수 있습니다(`relay connector list`가 지금의 목록입니다).",
    "",
    ...accounts.map(({ account, actions }) => `- ${CONNECTOR_SERVICE_LABELS[account.service]} 「${account.label}」${account.label === account.address ? "" : ` ${account.address}`} — ${account.state === "expired" ? "동의가 끊겨 쓸 수 없음(주인이 다시 연결해야 합니다)" : actions.map((action) => connectorActionLabel(account.service, action)).join("·") || "허용한 일 없음"}`),
    "- 같은 서비스의 계정이 여럿이면 사용자가 밝힌 계정을 `--account <이름|주소>`로 줍니다. 밝히지 않았으면 짐작해 고르지 말고 어느 계정인지 사용자에게 묻습니다. 메일을 보낼 때는 발신 계정이 분명해야 합니다.",
    ...(has("gmail") ? ["- Gmail: `relay connector gmail search \"<Gmail 검색 식>\"` · `read <메일 ID>` · `draft --to <주소> --subject <제목> --body-file <파일>`(임시보관함에 둠) · `send`(같은 옵션, 또는 `--draft <초안 ID>`). 답장은 `--reply-to <메일 ID>`, 첨부는 `--attach <파일>`입니다."] : []),
    ...(has("google-drive") ? ["- Google Drive: `relay connector drive search \"<낱말>\"` · `read <파일 ID> [--out <저장할 경로>]` · `upload <파일> [--name <이름>] [--folder <폴더 ID>]` · `update <파일 ID> <파일>`."] : []),
    "- 보낸 결과를 받지 못했다고 나오면 같은 명령을 그대로 다시 부릅니다(먼저 보냈는지 확인하고, 안 보냈을 때만 보냅니다). 허용하지 않은 일은 다른 길로 돌아가지 말고 무엇이 필요했는지 답에 적습니다. 계정과 허용 범위는 주인만 바꿉니다.",
  ].join("\n");
}

export const connectorsRoot = (dataDirectory: string) => path.join(localDirectory(dataDirectory), "connectors");
/** 봇들의 집 폴더가 모이는 곳(`<저장소>/bots`)에서 저장소를 찾는다. */
export const connectorsOfBots = (botsDirectory: string, options: ConnectorOptions = {}) => new Connectors(path.dirname(botsDirectory), options);

export type ConnectorOptions = { fetch?: typeof fetch; env?: NodeJS.ProcessEnv; now?: () => number };
/** 봇이 고른 계정 하나: 표시용 정보와 그 계정으로 Google을 부르는 길. */
export type PickedAccount = { account: ConnectorAccount; actions: ConnectorAction[] };

export class Connectors {
  readonly root: string;
  private readonly file: string;
  private readonly fetcher: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly pending = new Map<string, Pending>();

  constructor(dataDirectory: string, options: ConnectorOptions = {}) {
    this.root = connectorsRoot(dataDirectory);
    this.file = path.join(this.root, "registry.json");
    this.fetcher = options.fetch ?? outward;
    this.env = options.env ?? process.env;
    this.now = options.now ?? Date.now;
  }

  get endpoints(): GoogleEndpoints { return googleEndpoints(this.env); }

  // ── 저장 ──────────────────────────────────────────────────────────────

  private read(): Registry {
    let text: string;
    try { text = readFileSync(this.file, "utf8"); } catch { return structuredClone(EMPTY); }
    try {
      const data = JSON.parse(text) as Partial<Registry>;
      return { version: 1, apps: data.apps ?? {}, accounts: Array.isArray(data.accounts) ? data.accounts : [], grants: data.grants && typeof data.grants === "object" ? data.grants : {} };
    } catch { throw new RelayError("STORAGE_ERROR", "연결 계정 정보를 읽을 수 없습니다(registry.json이 깨졌습니다).", 5, 503); }
  }

  private mutate<T>(action: (data: Registry) => T): T {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const lock = path.join(this.root, "registry.lock"), deadline = Date.now() + LOCK_MS;
    for (;;) {
      try { mkdirSync(lock); break; } catch {
        try { if (Date.now() - statSync(lock).mtimeMs > LOCK_MS) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
        if (Date.now() > deadline) throw new RelayError("DB_BUSY", "연결 계정 정보를 다른 곳에서 고치는 중입니다. 잠시 뒤 다시 해 주세요.", 5, 503);
        pause(25);
      }
    }
    try {
      const data = this.read(), result = action(data);
      writeJson(this.file, data);
      return result;
    } finally { rmSync(lock, { recursive: true, force: true }); }
  }

  private tokenFile(id: string) { return path.join(this.root, "tokens", `${id}.json`); }
  private tokens(id: string): Tokens | null { try { return JSON.parse(readFileSync(this.tokenFile(id), "utf8")) as Tokens; } catch { return null; } }

  // ── 보기와 관리 ───────────────────────────────────────────────────────

  view(): ConnectorsResponse {
    const data = this.read(), app = data.apps.google;
    const known = new Set(data.accounts.map((account) => account.id));
    return {
      schemaVersion: 1,
      apps: { google: { configured: Boolean(app), hint: app ? `…${app.clientId.replace(/\.apps\.googleusercontent\.com$/, "").slice(-6)}` : null } },
      accounts: data.accounts.map(view),
      grants: Object.fromEntries(Object.entries(data.grants).map(([bot, grants]) => [bot, grants.filter((grant) => known.has(grant.accountId))]).filter(([, grants]) => grants.length)),
    };
  }

  accounts(): ConnectorAccount[] { return this.read().accounts.map(view); }

  setApp(input: ConnectorAppInput): void {
    this.mutate((data) => { data.apps[input.provider] = { clientId: input.clientId, clientSecret: input.clientSecret }; });
  }

  /** OAuth 클라이언트를 지운다. 그 클라이언트로 연결한 계정이 남아 있으면 토큰을 새로 받을 수 없으므로 먼저 지우게 한다. */
  clearApp(provider: ConnectorProvider): void {
    this.mutate((data) => {
      if (data.accounts.some((account) => CONNECTOR_PROVIDER_OF[account.service] === provider)) throw new RelayError("CONFLICT", "이 클라이언트로 연결한 계정이 있습니다. 계정을 먼저 지워 주세요.", 2, 409);
      delete data.apps[provider];
    });
  }

  private app(service: ConnectorService): App {
    const app = this.read().apps[CONNECTOR_PROVIDER_OF[service]];
    if (!app) throw new RelayError("CONFLICT", "Google OAuth 클라이언트를 먼저 등록해 주세요(설정의 「연결 계정」 또는 relay connector app google).", 2, 409);
    return app;
  }

  private one(id: string): Stored {
    const found = this.read().accounts.find((account) => account.id === id);
    if (!found) throw new RelayError("NOT_FOUND", "연결 계정을 찾을 수 없습니다.", 3, 404);
    return found;
  }

  rename(id: string, label: string): ConnectorAccount {
    return this.mutate((data) => {
      const found = data.accounts.find((account) => account.id === id);
      if (!found) throw new RelayError("NOT_FOUND", "연결 계정을 찾을 수 없습니다.", 3, 404);
      if (data.accounts.some((account) => account.id !== id && account.service === found.service && (same(account.label, label) || same(account.address, label)))) throw new RelayError("CONFLICT", `같은 이름의 ${CONNECTOR_SERVICE_LABELS[found.service]} 계정이 있습니다: ${label}`, 2, 409);
      found.label = label; found.updatedAt = this.now();
      return view(found);
    });
  }

  /** 계정을 지운다. 봇에 준 것도 함께 걷고, Google에 준 동의를 거둔다(닿지 않아도 이 PC의 토큰은 지운다). */
  async remove(id: string): Promise<{ removed: ConnectorAccount; bots: string[] }> {
    const tokens = this.tokens(id);
    const result = this.mutate((data) => {
      const index = data.accounts.findIndex((account) => account.id === id);
      if (index < 0) throw new RelayError("NOT_FOUND", "연결 계정을 찾을 수 없습니다.", 3, 404);
      const [removed] = data.accounts.splice(index, 1);
      const bots: string[] = [];
      for (const [bot, grants] of Object.entries(data.grants)) {
        const kept = grants.filter((grant) => grant.accountId !== id);
        if (kept.length !== grants.length) bots.push(bot);
        if (kept.length) data.grants[bot] = kept; else delete data.grants[bot];
      }
      return { removed: view(removed!), bots };
    });
    rmSync(this.tokenFile(id), { force: true });
    if (tokens?.refreshToken) {
      try { await this.fetcher(this.endpoints.revoke, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: tokens.refreshToken }), signal: AbortSignal.timeout(8_000) }); }
      catch { /* 동의를 거두지 못해도 이 PC에는 토큰이 남지 않는다 */ }
    }
    return result;
  }

  // ── 봇에 주기 ─────────────────────────────────────────────────────────

  grantsOf(botId: string): ConnectorGrant[] {
    const data = this.read(), known = new Set(data.accounts.map((account) => account.id));
    return (data.grants[botId] ?? []).filter((grant) => known.has(grant.accountId));
  }

  /** 봇에 준 계정과 그 계정에서 허용한 행동을 함께 돌려준다(지침과 `relay connector list`에 쓴다). */
  grantedTo(botId: string): PickedAccount[] {
    const data = this.read();
    return (data.grants[botId] ?? []).flatMap((grant) => {
      const account = data.accounts.find((item) => item.id === grant.accountId);
      return account ? [{ account: view(account), actions: grant.actions.filter((action) => account.actions.includes(action)) }] : [];
    });
  }

  /** 봇에 줄 계정을 통째로 바꾼다. 행동이 하나도 없는 줄은 주지 않은 것으로 친다. 계정이 동의하지 않은 행동은 줄 수 없다. */
  setGrants(botId: string, grants: readonly { accountId: string; actions: readonly string[] }[]): ConnectorGrant[] {
    if (!BOT_ID.test(botId)) throw new RelayError("INVALID_ARGUMENT", "봇 ID 형식이 아닙니다.");
    return this.mutate((data) => {
      const next: ConnectorGrant[] = [];
      for (const grant of grants) {
        const account = data.accounts.find((item) => item.id === grant.accountId);
        if (!account) throw new RelayError("NOT_FOUND", "연결 계정을 찾을 수 없습니다.", 3, 404);
        const actions = parseConnectorActions(account.service, grant.actions);
        const beyond = actions.find((action) => !account.actions.includes(action));
        if (beyond) throw new RelayError("CONFLICT", `${account.label}: 이 계정은 「${connectorActionLabel(account.service, beyond)}」에 동의하지 않았습니다. 계정을 다시 연결해 동의를 받아 주세요.`, 2, 409);
        if (actions.length) next.push({ accountId: account.id, actions });
      }
      if (next.length) data.grants[botId] = next; else delete data.grants[botId];
      return next;
    });
  }

  /** 봇을 지울 때 그 봇에 준 것도 지운다. */
  forgetBot(botId: string): void {
    if (!existsSync(this.file) || !(botId in this.read().grants)) return;
    this.mutate((data) => { delete data.grants[botId]; });
  }

  /**
   * 봇이 이 일에 쓸 계정을 정한다.
   * 밝힌 계정(이름·주소·ID)이 있으면 그것만 본다. 밝히지 않았으면 그 일을 허용한 계정이 하나일 때만 그 계정을 쓰고,
   * 여럿이면 고르지 않는다(발신 계정이 불분명하면 사용자에게 확인한다).
   */
  pick(botId: string, service: ConnectorService, action: ConnectorAction, explicit?: string): Stored {
    const data = this.read(), name = CONNECTOR_SERVICE_LABELS[service], doing = connectorActionLabel(service, action);
    const mine = (data.grants[botId] ?? []).flatMap((grant) => {
      const account = data.accounts.find((item) => item.id === grant.accountId && item.service === service);
      return account ? [{ account, actions: grant.actions.filter((item) => account.actions.includes(item)) }] : [];
    });
    const listed = (items: typeof mine) => items.map((item) => ({ label: item.account.label, address: item.account.address, actions: item.actions }));
    const ready = (account: Stored) => {
      if (account.state !== "ready") throw connectorExpired(`${account.label}(${account.address}): 동의가 끊겼습니다. 주인이 설정의 「연결 계정」에서 다시 연결해야 합니다.`);
      return account;
    };
    const wanted = explicit?.trim();
    if (wanted) {
      const found = mine.find((item) => item.account.id === wanted || same(item.account.label, wanted) || same(item.account.address, wanted));
      if (!found) throw connectorDenied(`이 봇에 준 ${name} 계정 가운데 「${wanted}」가 없습니다. 주인이 Bots의 「계정」 탭에서 줍니다.`, { accounts: listed(mine) });
      if (!found.actions.includes(action)) throw connectorDenied(`${found.account.label}(${found.account.address}): 이 봇에는 「${doing}」을 허용하지 않았습니다. 허용한 일: ${found.actions.map((item) => connectorActionLabel(service, item)).join("·") || "없음"}`, { accounts: listed([found]) });
      return ready(found.account);
    }
    const able = mine.filter((item) => item.actions.includes(action));
    if (!able.length) throw connectorDenied(mine.length ? `이 봇에 준 ${name} 계정 가운데 「${doing}」을 허용한 것이 없습니다.` : `이 봇에 준 ${name} 계정이 없습니다. 주인이 Bots의 「계정」 탭에서 줍니다.`, { accounts: listed(mine) });
    if (able.length > 1) throw connectorAccountRequired(
      action === "send" ? `발신 계정이 분명하지 않습니다. 「${doing}」을 허용한 ${name} 계정이 ${able.length}개입니다. 어느 계정으로 보낼지 사용자에게 확인한 뒤 --account <이름|주소>로 다시 불러 주세요.`
        : `어느 ${name} 계정인지 분명하지 않습니다(${able.length}개). 사용자가 밝힌 계정을 --account <이름|주소>로 주고, 밝히지 않았으면 사용자에게 확인해 주세요.`,
      { accounts: listed(able) });
    return ready(able[0]!.account);
  }

  // ── 연결(OAuth 동의) ──────────────────────────────────────────────────

  /** 동의 화면의 주소를 만든다. redirectUri는 이 PC의 루프백 주소여야 한다. */
  begin(input: ConnectorConnectInput, redirectUri: string): ConnectorConnectResponse {
    if (!/^http:\/\/127\.0\.0\.1:\d{2,5}\//.test(redirectUri)) throw new RelayError("INVALID_ARGUMENT", "계정 연결은 이 PC의 Relay 화면에서만 할 수 있습니다.");
    requireTrial("external");
    const app = this.app(input.service), data = this.read(), now = this.now();
    const again = input.account ? data.accounts.find((account) => account.id === input.account) : undefined;
    if (input.account && (!again || again.service !== input.service)) throw new RelayError("NOT_FOUND", "다시 연결할 계정을 찾을 수 없습니다.", 3, 404);
    if (!again && data.accounts.length >= MAX_CONNECTOR_ACCOUNTS) throw new RelayError("INVALID_ARGUMENT", `연결 계정은 ${MAX_CONNECTOR_ACCOUNTS}개까지 둘 수 있습니다.`);
    for (const [key, item] of this.pending) if (item.expiresAt <= now) this.pending.delete(key);
    while (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
    const state = b64url(randomBytes(24)), verifier = b64url(randomBytes(48)), expiresAt = now + PENDING_MS;
    this.pending.set(state, { service: input.service, verifier, redirectUri, expiresAt, ...(input.label ? { label: input.label } : {}), ...(again ? { account: again.id } : {}) });
    const url = new URL(this.endpoints.auth);
    for (const [key, value] of Object.entries({
      client_id: app.clientId, redirect_uri: redirectUri, response_type: "code", scope: REQUESTED[input.service].join(" "), access_type: "offline", prompt: "consent", state,
      code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", ...(again ? { login_hint: again.address } : {}),
    })) url.searchParams.set(key, value);
    return { schemaVersion: 1, url: url.toString(), state, expiresAt };
  }

  /** 동의 화면에서 돌아왔다. 코드를 토큰으로 바꾸고, 누구의 계정인지 확인해 계정을 더하거나(같은 주소면) 새 동의로 바꾼다. */
  async finish(state: string, given: { code?: string; error?: string }): Promise<ConnectorAccount> {
    const pending = this.pending.get(state);
    this.pending.delete(state);
    if (!pending || pending.expiresAt <= this.now()) throw new RelayError("FORBIDDEN", "연결 요청을 찾을 수 없거나 시간이 지났습니다. 설정에서 다시 시작해 주세요.", 2, 403);
    if (given.error || !given.code) throw new RelayError("CONFLICT", given.error === "access_denied" ? "동의하지 않아 연결하지 않았습니다." : `Google이 연결을 거절했습니다${given.error ? `: ${given.error.slice(0, 80)}` : "."}`, 2, 409);
    const app = this.app(pending.service);
    const granted = await this.exchange({ code: given.code, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: pending.redirectUri, grant_type: "authorization_code", code_verifier: pending.verifier });
    if (!granted.refresh_token) throw connectorFailed("Google이 갱신 토큰을 주지 않았습니다. Google 계정의 「서드 파티 액세스」에서 Relay를 지운 뒤 다시 연결해 주세요.");
    const scopes = (granted.scope ?? "").split(/\s+/).filter(Boolean), actions = actionsOf(pending.service, scopes);
    if (!actions.length) throw new RelayError("CONFLICT", `${CONNECTOR_SERVICE_LABELS[pending.service]}에 필요한 권한에 동의하지 않았습니다. 다시 연결해 동의 화면에서 권한을 골라 주세요.`, 2, 409);
    const address = await this.whoAmI(pending.service, granted.access_token);
    const now = this.now();
    const account = this.mutate((data) => {
      const target = pending.account ? data.accounts.find((item) => item.id === pending.account) : data.accounts.find((item) => item.service === pending.service && same(item.address, address));
      if (pending.account && !target) throw new RelayError("NOT_FOUND", "다시 연결할 계정이 그사이 지워졌습니다.", 3, 404);
      if (target) {
        if (!same(target.address, address)) throw new RelayError("CONFLICT", `다른 계정(${address})으로 로그인했습니다. ${target.address}로 다시 연결해 주세요.`, 2, 409);
        target.scopes = scopes; target.actions = actions; target.state = "ready"; target.updatedAt = now;
        if (pending.label && !pending.account) target.label = this.freeLabel(data, target.service, pending.label, target.id);
        // 동의가 줄었으면 봇에 준 행동도 그만큼 줄인다.
        for (const [bot, grants] of Object.entries(data.grants)) {
          const kept = grants.map((grant) => (grant.accountId === target.id ? { ...grant, actions: grant.actions.filter((action) => actions.includes(action)) } : grant)).filter((grant) => grant.actions.length);
          if (kept.length) data.grants[bot] = kept; else delete data.grants[bot];
        }
        return target;
      }
      if (data.accounts.length >= MAX_CONNECTOR_ACCOUNTS) throw new RelayError("INVALID_ARGUMENT", `연결 계정은 ${MAX_CONNECTOR_ACCOUNTS}개까지 둘 수 있습니다.`);
      const id = `con_${randomBytes(6).toString("hex")}`;
      const created: Stored = { id, service: pending.service, address, label: this.freeLabel(data, pending.service, pending.label ?? address, id), actions, scopes, state: "ready", createdAt: now, updatedAt: now };
      data.accounts.push(created);
      return created;
    });
    writeJson(this.tokenFile(account.id), { refreshToken: granted.refresh_token, accessToken: granted.access_token, expiresAt: now + Math.max(0, (granted.expires_in ?? 0) - 60) * 1_000 } satisfies Tokens);
    return view(account);
  }

  /** 같은 서비스에서 이름이 겹치면 뒤에 번호를 붙인다(봇이 이름으로 계정을 가리키므로 겹치면 안 된다). */
  private freeLabel(data: Registry, service: ConnectorService, wanted: string, self: string): string {
    const taken = (label: string) => data.accounts.some((account) => account.id !== self && account.service === service && (same(account.label, label) || (same(account.address, label) && account.id !== self)));
    if (!taken(wanted)) return wanted;
    for (let turn = 2; ; turn++) if (!taken(`${wanted} ${turn}`)) return `${wanted} ${turn}`;
  }

  private async exchange(form: Record<string, string>): Promise<{ access_token: string; expires_in?: number; refresh_token?: string; scope?: string }> {
    let response: Response;
    try { response = await this.fetcher(this.endpoints.token, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(form), signal: AbortSignal.timeout(TIMEOUT_MS) }); }
    catch { throw connectorFailed("Google에 닿지 못했습니다. 네트워크를 확인하고 다시 해 주세요.", 502, { retryable: true }); }
    const body = await response.json().catch(() => null) as { access_token?: string; expires_in?: number; refresh_token?: string; scope?: string; error?: string; error_description?: string } | null;
    if (!response.ok || !body?.access_token) {
      if (body?.error === "invalid_grant") throw connectorExpired("Google이 이 동의를 더 받지 않습니다(만료되었거나 거두어졌습니다). 계정을 다시 연결해 주세요.");
      if (body?.error === "invalid_client") throw new RelayError("CONFLICT", "Google이 OAuth 클라이언트를 받지 않습니다. 클라이언트 ID와 보안 비밀을 확인해 주세요.", 2, 409);
      throw connectorFailed(`Google이 토큰을 주지 않았습니다${body?.error ? `: ${String(body.error_description ?? body.error).slice(0, 160)}` : ` (HTTP ${response.status})`}`);
    }
    return body as { access_token: string; expires_in?: number; refresh_token?: string; scope?: string };
  }

  private async whoAmI(service: ConnectorService, accessToken: string): Promise<string> {
    const url = service === "gmail" ? `${this.endpoints.gmail}/users/me/profile` : `${this.endpoints.drive}/about?fields=${encodeURIComponent("user(emailAddress)")}`;
    let response: Response;
    try { response = await this.fetcher(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) }); }
    catch { throw connectorFailed("Google에 닿지 못했습니다. 네트워크를 확인하고 다시 해 주세요.", 502, { retryable: true }); }
    const body = await response.json().catch(() => null) as { emailAddress?: string; user?: { emailAddress?: string }; error?: { message?: string } } | null;
    const address = service === "gmail" ? body?.emailAddress : body?.user?.emailAddress;
    if (!response.ok || typeof address !== "string" || !address.includes("@")) {
      throw connectorFailed(`누구의 계정인지 확인하지 못했습니다${body?.error?.message ? `: ${body.error.message.slice(0, 200)}` : ` (HTTP ${response.status})`}. Google Cloud 프로젝트에서 ${service === "gmail" ? "Gmail API" : "Google Drive API"}를 켰는지 확인해 주세요.`);
    }
    return address.trim().toLowerCase();
  }

  // ── 부르기 ────────────────────────────────────────────────────────────

  /** 그 계정의 접근 토큰. 다 됐으면 갱신 토큰으로 새로 받는다. 동의가 끊겼으면 계정을 expired로 적는다. */
  async accessToken(id: string, fresh = false): Promise<string> {
    const account = this.one(id), tokens = this.tokens(id);
    if (!tokens?.refreshToken) { this.expire(id); throw connectorExpired(`${account.label}(${account.address}): 이 PC에 토큰이 없습니다. 계정을 다시 연결해 주세요.`); }
    if (!fresh && tokens.accessToken && (tokens.expiresAt ?? 0) > this.now()) return tokens.accessToken;
    const app = this.app(account.service);
    let granted: Awaited<ReturnType<Connectors["exchange"]>>;
    try { granted = await this.exchange({ client_id: app.clientId, client_secret: app.clientSecret, refresh_token: tokens.refreshToken, grant_type: "refresh_token" }); }
    catch (error) {
      if (error instanceof RelayError && error.code === "CONNECTOR_EXPIRED") { this.expire(id); throw connectorExpired(`${account.label}(${account.address}): 동의가 끊겼습니다. 주인이 설정의 「연결 계정」에서 다시 연결해야 합니다.`); }
      throw error;
    }
    writeJson(this.tokenFile(id), { refreshToken: granted.refresh_token ?? tokens.refreshToken, accessToken: granted.access_token, expiresAt: this.now() + Math.max(0, (granted.expires_in ?? 0) - 60) * 1_000 } satisfies Tokens);
    return granted.access_token;
  }

  private expire(id: string) {
    try { this.mutate((data) => { const found = data.accounts.find((account) => account.id === id); if (found && found.state !== "expired") { found.state = "expired"; found.updatedAt = this.now(); } }); } catch { /* 다음 부름에 다시 적는다 */ }
  }

  /**
   * 그 계정으로 Google API를 부른다. 접근 토큰이 거절되면 한 번 새로 받아 다시 부른다.
   * 닿지 못했거나 서버 오류(5xx)면 `unsure`를 붙인 오류를 던진다: 그 요청이 처리됐는지 알 수 없다.
   */
  async call(id: string, url: string, init: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; raw?: boolean } = {}): Promise<Response> {
    const send = async (token: string) => {
      try {
        return await this.fetcher(url, {
          method: init.method ?? "GET", signal: AbortSignal.timeout(TIMEOUT_MS * 2),
          headers: { Authorization: `Bearer ${token}`, ...(init.raw ? {} : { Accept: "application/json" }), ...init.headers }, ...(init.body !== undefined ? { body: init.body as BodyInit } : {}),
        });
      } catch { throw connectorFailed("Google에 닿지 못했습니다. 네트워크를 확인하고 다시 해 주세요.", 502, { retryable: true, unsure: true }); }
    };
    let response = await send(await this.accessToken(id));
    if (response.status === 401) response = await send(await this.accessToken(id, true));
    if (response.ok) return response;
    const body = await response.json().catch(() => null) as { error?: { message?: string; status?: string } } | null;
    const said = body?.error?.message ? `: ${body.error.message.slice(0, 300)}` : "";
    if (response.status === 401) { this.expire(id); throw connectorExpired("Google이 이 계정의 토큰을 받지 않습니다. 계정을 다시 연결해 주세요."); }
    if (response.status === 404) throw new RelayError("NOT_FOUND", `Google에서 찾을 수 없습니다${said}`, 3, 404);
    if (response.status === 403) throw connectorFailed(`Google이 거절했습니다${said}`, 403);
    if (response.status === 429) throw connectorFailed(`Google의 사용 한도에 걸렸습니다. 잠시 뒤 다시 해 주세요${said}`, 429, { retryable: true });
    if (response.status >= 500) throw connectorFailed(`Google 서버 오류입니다 (HTTP ${response.status})${said}`, 502, { retryable: true, unsure: true });
    throw new RelayError("INVALID_ARGUMENT", `Google이 요청을 받지 않았습니다 (HTTP ${response.status})${said}`);
  }
}
