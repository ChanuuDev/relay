import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { checkDataDirectory, checkPort, isStaging, type DataMark } from "./environment";
import { openTrial } from "./staging";
import { RelayError, storageError } from "./errors";
import { parseStorage, readLocalService, readMarker, usesPc, type StorageProfile } from "./storage/profile";
import { directory, integer } from "./validation";

export interface OrcaBotConfig { enabled?: boolean; acceptRemote?: boolean; cli?: string | null; allowedBots?: string[]; pollSeconds?: number }
/**
 * Relay 내장 봇(Relay가 에이전트 CLI를 직접 띄우는 봇). claudeCli: Claude Code 실행 파일 경로(비면 PATH에서 찾는다),
 * maxRuns: 한 번에 도는 차례 수(기본 5), idleMinutes: 응답이 없을 때 멈추는 시간(기본 30분, 0이면 제한 없음),
 * turnMinutes/deliveryMinutes: 필요할 때만 거는 총 실행 시간 제한(기본 제한 없음), journalDays: 끝난 차례의 일지를 두는 날 수,
 * acceptRemote: 다른 기기에서 온 전달을 받을지(기본 받지 않는다).
 * antigravityTransport: Antigravity와 말을 주고받는 방식. 기본은 stream-json이다. acp로 두면 전체 액세스의 일반 채팅만 `agy acp`로 돌려
 * 에이전트의 질문을 화면에서 받고, 도는 중에 더한 말을 같은 세션에 바로 넣는다. 그 밖의 차례는 늘 stream-json이다.
 * warmIdleSeconds: (시험 기능) 답이 끝난 Codex 프로세스를 이 시간(초, 0~120) 동안 열어 두고 같은 채팅의 다음 말을 그 프로세스로 돌린다.
 * 기본은 0(쓰지 않음)이다. 이 PC의 relay.db에 채팅을 두는 구성의 일반 채팅에만 듣는다.
 */
export interface NativeBotConfig { enabled?: boolean; acceptRemote?: boolean; claudeCli?: string | null; codexCli?: string | null; antigravityCli?: string | null; grokCli?: string | null; maxRuns?: number; turnMinutes?: number; deliveryMinutes?: number; idleMinutes?: number; journalDays?: number; antigravityTransport?: "acp" | "stream-json"; warmIdleSeconds?: number }
/** 에이전트 CLI마다 실행 파일의 경로를 적는 자리. 비우면 PATH와 기본 설치 자리에서 찾는다. */
const NATIVE_CLI_KEYS = ["claudeCli", "codexCli", "antigravityCli", "grokCli"] as const;
export interface BotsConfig { orca?: OrcaBotConfig; native?: NativeBotConfig }
/** local: 이 PC의 데이터 서비스(루프백)를 가리킨다. 중앙 서버와 같은 API이지만 PC 중계·HTTPS 검사·서버 파일은 없다.
 *  shareFiles: 브라우저 모드 화면에서 이 PC의 파일을 보게 할지(기본 켜짐, false면 끔). shareChat: 이 PC의 봇과 채팅하게 할지(기본은 shareFiles와 같음). src/remote/agent.ts */
export interface RemoteConfig { url: string; token: string; deviceId?: string | null; deviceName?: string; shareFiles?: boolean; shareChat?: boolean; local?: boolean }
/** holidayApiKey: 공휴일 공공 API(한국천문연구원 특일 정보) 인증키. 로컬 모드에서 매일 00시에 공휴일을 받는다(src/planner/holidays.ts).
 *  holidayApiUrl은 시험용으로 RELAY_HOLIDAY_API_URL에서만 읽는다. */
export interface Config { dataDirectory: string; databasePath: string; webHost: "127.0.0.1"; webPort: number; retentionDays: number; mode?: "local" | "remote"; remote?: RemoteConfig;
  holidayApiKey?: string; holidayApiUrl?: string; bots?: BotsConfig;
  /** 시험 환경의 저장소면 그 표식. 운영에는 없다. */
  staging?: DataMark;
  /** 저장 프로필. 없으면 이관 전 방식이다(채팅과 봇은 relay.db). 있으면 mode와 remote는 **일반 자료에 닿는 방법**으로 풀어 둔 값이라,
   *  이 PC의 PostgreSQL에 두는 설정도 mode는 remote이고 remote.local이 참이다. 사용자가 고른 모드는 modeOf로 읽는다. */
  storage?: StorageProfile;
  /** 채팅·봇 실행에 닿는 방법. storage가 있을 때만 있다. */
  chat?: RemoteConfig }

/** 사용자가 고른 모드. 이 PC의 데이터 서비스를 쓰는 설정은 local이다. */
export const modeOf = (config: Config): "local" | "remote" => config.mode === "remote" && !config.remote?.local ? "remote" : "local";

export function remoteUrl(input: unknown): string {
  if (typeof input !== "string" || !input.trim()) throw new RelayError("INVALID_CONFIG", "원격 서버 주소가 필요합니다.");
  let url: URL;
  try { url = new URL(/^[a-z]+:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`); }
  catch { throw new RelayError("INVALID_CONFIG", "원격 서버 주소 형식을 확인하세요."); }
  if ((url.protocol !== "https:" && !((process.env.RELAY_ALLOW_HTTP === "1" || isStaging()) && url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) || url.username || url.password || url.search || url.hash) {
    throw new RelayError("INVALID_CONFIG", "원격 서버는 인증 정보·query가 없는 HTTPS 주소여야 합니다.");
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}

export const DEFAULT_RETENTION_DAYS = 30;

/** lenient: 저장 위치를 고치는 명령(relay storage)이 쓴다. 데이터 서비스 설정이 없거나 표시와 어긋나도 읽는다. */
export function loadConfig(dataDir?: string, port?: string, options: { lenient?: boolean } = {}): Config {
  const given = dataDir ?? (process.env.RELAY_DATA_DIR?.trim() || undefined);
  const dataDirectory = directory(given ?? path.join(homedir(), ".relay"), false);
  // 설정을 읽기 전에 실행 파일과 저장소의 환경이 맞는지 본다. 어긋나면 DB를 열지 않는다.
  const staging = checkDataDirectory(dataDirectory, given !== undefined);
  if (staging) openTrial(dataDirectory);
  // UNC/network databases are not supported. Mapped/synced drives remain an operator constraint.
  if (dataDirectory.startsWith("//")) throw new RelayError("INVALID_CONFIG", "저장소는 로컬 디스크를 사용하세요.");
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(readFileSync(path.join(dataDirectory, "config.json"), "utf8"));
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error();
    raw = parsed;
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") throw new RelayError("INVALID_CONFIG", "config.json을 읽을 수 없거나 JSON 형식이 잘못되었습니다.");
  }
  if (Object.keys(raw).some(k => !["webHost", "webPort", "retentionDays", "schemaVersion", "mode", "remote", "desktop", "holidayApiKey", "bots", "storage"].includes(k)) ||
    (raw.webHost !== undefined && raw.webHost !== "127.0.0.1") ||
    (raw.schemaVersion !== undefined && raw.schemaVersion !== 1 && raw.schemaVersion !== 2) ||
    (raw.mode !== undefined && raw.mode !== "local" && raw.mode !== "remote") ||
    (raw.webPort !== undefined && typeof raw.webPort !== "number") ||
    (raw.retentionDays !== undefined && typeof raw.retentionDays !== "number")) {
    throw new RelayError("INVALID_CONFIG", "config.json의 키·버전·webHost/webPort/retentionDays 설정을 확인하세요.");
  }
  let configPort: number;
  try { configPort = integer(raw.webPort, "webPort", 7474, 1, 65535); }
  catch { throw new RelayError("INVALID_CONFIG", "config webPort는 1~65535 정수여야 합니다."); }
  let retentionDays: number;
  try { retentionDays = integer(raw.retentionDays, "retentionDays", DEFAULT_RETENTION_DAYS, 0, 3650); }
  catch { throw new RelayError("INVALID_CONFIG", "config retentionDays는 0~3650 정수여야 합니다. 0은 자동 삭제를 하지 않습니다."); }
  let remote: RemoteConfig | undefined;
  if (raw.mode === "remote") {
    const value = raw.remote as Partial<RemoteConfig> | undefined;
    if (!value || typeof value.token !== "string" || !value.token.trim() || /[\r\n]/.test(value.token) ||
      (value.deviceId != null && typeof value.deviceId !== "string") || (value.shareFiles !== undefined && typeof value.shareFiles !== "boolean") || (value.shareChat !== undefined && typeof value.shareChat !== "boolean")) throw new RelayError("INVALID_CONFIG", "원격 서버 토큰·기기 설정을 확인하세요.");
    remote = { url: remoteUrl(value.url), token: value.token.trim(), deviceId: value.deviceId, deviceName: value.deviceName, ...(value.shareFiles === false ? { shareFiles: false } : {}), ...(value.shareChat !== undefined ? { shareChat: value.shareChat } : {}) };
  }
  const storage = raw.storage === undefined ? undefined : parseStorage(raw.storage, raw.mode);
  if (!storage && !options.lenient && readMarker(dataDirectory)) {
    throw new RelayError("INVALID_CONFIG", "이 폴더의 기록은 PostgreSQL로 옮겼는데 config.json에 저장 위치(storage)가 없습니다. 예전 저장소를 다시 열지 않도록 멈췄습니다. `relay storage status`로 확인하고 `relay storage repair`로 되살리세요.");
  }
  let mode = raw.mode as "local" | "remote" | undefined, chat: RemoteConfig | undefined;
  if (storage) {
    const service = usesPc(storage) ? readLocalService(dataDirectory) : null;
    if (usesPc(storage) && !service && !options.lenient) throw new RelayError("INVALID_CONFIG", "이 PC의 데이터 서비스를 아직 준비하지 않았습니다. `relay storage setup`을 실행하세요.");
    const local: RemoteConfig | undefined = service ? { url: `http://127.0.0.1:${service.port}`, token: service.token, deviceId: service.deviceId, deviceName: service.deviceName, local: true } : undefined;
    chat = storage.chat === "pc-postgres" ? local : remote;
    if (storage.general === "pc-postgres" && local) { mode = "remote"; remote = local; }
  }
  const holidayKey = raw.holidayApiKey ?? process.env.RELAY_HOLIDAY_API_KEY;
  if (holidayKey !== undefined && (typeof holidayKey !== "string" || /\s/.test(holidayKey.trim()) || holidayKey.length > 500)) {
    throw new RelayError("INVALID_CONFIG", "holidayApiKey는 공백 없는 공공데이터포털 인증키 문자열이어야 합니다.");
  }
  const holidayUrl = process.env.RELAY_HOLIDAY_API_URL?.trim();
  let bots: BotsConfig | undefined;
  if (raw.bots !== undefined) {
    if (!raw.bots || Array.isArray(raw.bots) || typeof raw.bots !== "object") throw new RelayError("INVALID_CONFIG", "config.json의 bots 설정은 객체여야 합니다.");
    const rawBots = raw.bots as Record<string, unknown>;
    if (Object.keys(rawBots).some(k => k !== "orca" && k !== "native")) throw new RelayError("INVALID_CONFIG", "config.json의 bots에서 알 수 없는 키가 있습니다.");
    let orca: OrcaBotConfig | undefined;
    if (rawBots.orca !== undefined) {
      if (!rawBots.orca || Array.isArray(rawBots.orca) || typeof rawBots.orca !== "object") throw new RelayError("INVALID_CONFIG", "bots.orca는 객체여야 합니다.");
      const o = rawBots.orca as Record<string, unknown>;
      if (Object.keys(o).some(k => !["enabled", "acceptRemote", "cli", "allowedBots", "pollSeconds"].includes(k))) {
        throw new RelayError("INVALID_CONFIG", "bots.orca에 허용하지 않는 키가 있습니다.");
      }
      if (o.enabled !== undefined && typeof o.enabled !== "boolean") throw new RelayError("INVALID_CONFIG", "bots.orca.enabled는 boolean이어야 합니다.");
      if (o.acceptRemote !== undefined && typeof o.acceptRemote !== "boolean") throw new RelayError("INVALID_CONFIG", "bots.orca.acceptRemote는 boolean이어야 합니다.");
      if (o.cli !== undefined && o.cli !== null && (typeof o.cli !== "string" || !o.cli.trim())) throw new RelayError("INVALID_CONFIG", "bots.orca.cli는 문자열 또는 null이어야 합니다.");
      if (o.allowedBots !== undefined && (!Array.isArray(o.allowedBots) || !o.allowedBots.every(v => typeof v === "string"))) {
        throw new RelayError("INVALID_CONFIG", "bots.orca.allowedBots는 문자열 배열이어야 합니다.");
      }
      const pollSeconds = o.pollSeconds === undefined ? undefined : integer(o.pollSeconds, "bots.orca.pollSeconds", 5, 2, 300);
      orca = {
        ...(o.enabled !== undefined ? { enabled: o.enabled } : {}),
        ...(o.acceptRemote !== undefined ? { acceptRemote: o.acceptRemote } : {}),
        ...(o.cli !== undefined ? { cli: o.cli === null ? null : o.cli.trim() } : {}),
        ...(o.allowedBots !== undefined ? { allowedBots: o.allowedBots as string[] } : {}),
        ...(pollSeconds !== undefined ? { pollSeconds } : {}),
      };
    }
    let native: NativeBotConfig | undefined;
    if (rawBots.native !== undefined) {
      if (!rawBots.native || Array.isArray(rawBots.native) || typeof rawBots.native !== "object") throw new RelayError("INVALID_CONFIG", "bots.native는 객체여야 합니다.");
      const n = rawBots.native as Record<string, unknown>;
      if (Object.keys(n).some(k => !["enabled", "acceptRemote", ...NATIVE_CLI_KEYS, "maxRuns", "turnMinutes", "deliveryMinutes", "idleMinutes", "journalDays", "antigravityTransport", "warmIdleSeconds"].includes(k))) {
        throw new RelayError("INVALID_CONFIG", "bots.native에 허용하지 않는 키가 있습니다.");
      }
      if (n.enabled !== undefined && typeof n.enabled !== "boolean") throw new RelayError("INVALID_CONFIG", "bots.native.enabled는 boolean이어야 합니다.");
      if (n.acceptRemote !== undefined && typeof n.acceptRemote !== "boolean") throw new RelayError("INVALID_CONFIG", "bots.native.acceptRemote는 boolean이어야 합니다.");
      const clis: Pick<NativeBotConfig, (typeof NATIVE_CLI_KEYS)[number]> = {};
      for (const key of NATIVE_CLI_KEYS) {
        const value = n[key];
        if (value === undefined) continue;
        if (value !== null && (typeof value !== "string" || !value.trim())) throw new RelayError("INVALID_CONFIG", `bots.native.${key}는 문자열 또는 null이어야 합니다.`);
        clis[key] = value === null ? null : (value as string).trim();
      }
      if (n.antigravityTransport !== undefined && n.antigravityTransport !== "acp" && n.antigravityTransport !== "stream-json") throw new RelayError("INVALID_CONFIG", "bots.native.antigravityTransport는 acp 또는 stream-json이어야 합니다.");
      const maxRuns = n.maxRuns === undefined ? undefined : integer(n.maxRuns, "bots.native.maxRuns", 5, 1, 16);
      const turnMinutes = n.turnMinutes === undefined ? undefined : integer(n.turnMinutes, "bots.native.turnMinutes", 0, 0, 720);
      const deliveryMinutes = n.deliveryMinutes === undefined ? undefined : integer(n.deliveryMinutes, "bots.native.deliveryMinutes", 0, 0, 1440);
      const idleMinutes = n.idleMinutes === undefined ? undefined : integer(n.idleMinutes, "bots.native.idleMinutes", 30, 0, 1440);
      const journalDays = n.journalDays === undefined ? undefined : integer(n.journalDays, "bots.native.journalDays", 7, 0, 365);
      const warmIdleSeconds = n.warmIdleSeconds === undefined ? undefined : integer(n.warmIdleSeconds, "bots.native.warmIdleSeconds", 0, 0, 120);
      native = {
        ...(n.enabled !== undefined ? { enabled: n.enabled } : {}),
        ...(n.acceptRemote !== undefined ? { acceptRemote: n.acceptRemote } : {}),
        ...clis,
        ...(maxRuns !== undefined ? { maxRuns } : {}),
        ...(turnMinutes !== undefined ? { turnMinutes } : {}),
        ...(deliveryMinutes !== undefined ? { deliveryMinutes } : {}),
        ...(idleMinutes !== undefined ? { idleMinutes } : {}),
        ...(journalDays !== undefined ? { journalDays } : {}),
        ...(n.antigravityTransport !== undefined ? { antigravityTransport: n.antigravityTransport as "acp" | "stream-json" } : {}),
        ...(warmIdleSeconds !== undefined ? { warmIdleSeconds } : {}),
      };
    }
    bots = { ...(orca ? { orca } : {}), ...(native ? { native } : {}) };
  }
  const webPort = integer(port, "port", configPort, 1, 65535);
  checkPort(webPort);
  return { dataDirectory, databasePath: path.join(dataDirectory, "relay.db"),
    webHost: "127.0.0.1", webPort, retentionDays, ...(staging ? { staging } : {}),
    ...(mode ? { mode } : {}), ...(remote ? { remote } : {}), ...(storage ? { storage } : {}), ...(chat ? { chat } : {}),
    ...(typeof holidayKey === "string" && holidayKey.trim() ? { holidayApiKey: holidayKey.trim() } : {}),
    ...(holidayUrl ? { holidayApiUrl: holidayUrl } : {}),
    ...(bots ? { bots } : {}) };
}

export function ensureDataDirectory(config: Config) {
  try { mkdirSync(config.dataDirectory, { recursive: true, mode: 0o700 }); }
  catch (error) { throw storageError(error); }
}
