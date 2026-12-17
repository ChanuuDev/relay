import { RelayError, integer, parseEmbeddingConfig, type EmbeddingConfig, type RelayEnvironment } from "@relay/core";

export interface ServerConfig {
  /** PostgreSQL 연결 문자열. 테스트는 비워 두고 PGlite를 쓴다. */
  databaseUrl: string | null;
  port: number;
  retentionDays: number;
  /** 원격 파일 폴더. 없거나 비어 있으면 파일 API를 끈다. */
  filesRoot: string | null;
  /** 빌드 식별자(컨테이너 빌드 때 git 짧은 해시). */
  build: string;
  /** 부트스트랩 때 만들 기본 사용자 이름. */
  bootstrapUser: string;
  logLevel: "debug" | "info" | "warn" | "error";
  /** 브라우저 모드 화면이 다른 출처에서 이 서버를 부를 때 허용할 출처(`https://host`). 비우면 CORS를 열지 않는다. */
  corsOrigins?: string[];
  /** 공휴일 공공 API(한국천문연구원 특일 정보) 인증키(HOLIDAY_API_KEY). 없으면 매일 00시 동기화를 하지 않고 계산만 쓴다. */
  holidayApiKey?: string | null;
  /** 공휴일 API 주소(HOLIDAY_API_URL). 시험용이며 기본은 공공데이터포털 주소다. */
  holidayApiUrl?: string | null;
  /** 서버가 검색 질의를 직접 임베딩할 임베딩 서버(RELAY_EMBED_URL·RELAY_EMBED_MODEL·RELAY_EMBED_DIMENSIONS, 선택: RELAY_EMBED_PROMPT·RELAY_EMBED_STYLE·RELAY_EMBED_NAME·RELAY_EMBED_API_KEY).
   *  없어도 된다: 임베딩 서버가 있는 PC의 relay가 질의 벡터를 실어 보내고, 벡터가 없는 요청에는 낱말 검색으로 답한다. 사설망·터널로 임베딩 서버에 닿을 때만 둔다. */
  embedding?: EmbeddingConfig | null;
  /** Web Push를 보낼 때 푸시 서비스에 밝히는 연락처(RELAY_PUSH_SUBJECT, `mailto:` 또는 `https:`). 비우면 중립적인 기본값을 쓴다. */
  pushSubject?: string | null;
  /** 이 서버의 환경(RELAY_ENVIRONMENT: production | staging). 비우면 운영이다. health로 알리고, 스키마를 바꾸기 전에 DB의 표식과 대조한다. */
  environment?: RelayEnvironment;
  /** 시험 서버에서 켠 바깥 호출(RELAY_STAGING_ALLOW, 쉼표로 구분). 시험 서버는 적은 것만 바깥으로 보낸다. 운영에는 뜻이 없다. */
  stagingAllow?: Outbound[];
  /** 이 PC만 쓰는 데이터 서비스(local-main.ts). 서버 파일과 PC 중계 경로를 열지 않는다. */
  local?: boolean;
}

/** push: 푸시 알림 발송 · external: Webhook과 공휴일 API */
export type Outbound = "push" | "external";
const OUTBOUND: readonly Outbound[] = ["push", "external"];
/** 이 서버가 그 바깥 호출을 해도 되는가. 시험 서버는 켜 준 것만 한다. 가져온 운영 자료의 구독이나 주소로 실제 사람에게 닿지 않게 한다. */
export const allowsOutbound = (config: Pick<ServerConfig, "environment" | "stagingAllow">, name: Outbound): boolean => config.environment !== "staging" || config.stagingAllow?.includes(name) === true;

/** RELAY_CORS_ORIGINS(쉼표로 구분). 출처 형식만 받고, http는 이 컴퓨터만 허용한다. */
export function parseCorsOrigins(value: string | undefined): string[] {
  const origins: string[] = [];
  for (const item of (value ?? "").split(",").map((part) => part.trim()).filter(Boolean)) {
    let url: URL;
    try { url = new URL(item); } catch { throw new RelayError("INVALID_CONFIG", "RELAY_CORS_ORIGINS에는 https://host 형식의 출처만 쉼표로 적습니다."); }
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.origin !== item.replace(/\/$/, "") || !(url.protocol === "https:" || (url.protocol === "http:" && local))) {
      throw new RelayError("INVALID_CONFIG", "RELAY_CORS_ORIGINS에는 https://host 형식의 출처만 쉼표로 적습니다.");
    }
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  return origins;
}

function pushSubject(value: string | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  if (!/^(mailto:[^\s<>]+@[^\s<>]+|https:\/\/[^\s<>]+)$/.test(text) || text.length > 200) throw new RelayError("INVALID_CONFIG", "RELAY_PUSH_SUBJECT는 mailto: 주소나 https:// 주소여야 합니다.");
  return text;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  let port: number, retentionDays: number;
  try { port = integer(env.PORT, "PORT", 3000, 1, 65535); }
  catch { throw new RelayError("INVALID_CONFIG", "PORT는 1~65535 정수여야 합니다."); }
  try { retentionDays = integer(env.RELAY_RETENTION_DAYS, "RELAY_RETENTION_DAYS", 30, 0, 3650); }
  catch { throw new RelayError("INVALID_CONFIG", "RELAY_RETENTION_DAYS는 0~3650 정수여야 합니다. 0은 자동 삭제를 하지 않습니다."); }
  // 잘못 적은 환경을 운영으로 여기지 않는다.
  const environment = env.RELAY_ENVIRONMENT?.trim() || "production";
  if (environment !== "production" && environment !== "staging") throw new RelayError("INVALID_CONFIG", "RELAY_ENVIRONMENT는 production 또는 staging입니다.");
  const allow = (env.RELAY_STAGING_ALLOW ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  if (allow.some((item) => !OUTBOUND.includes(item as Outbound))) throw new RelayError("INVALID_CONFIG", `RELAY_STAGING_ALLOW에는 ${OUTBOUND.join("·")}만 쉼표로 적습니다.`);
  const level = env.LOG_LEVEL ?? "info";
  if (!["debug", "info", "warn", "error"].includes(level)) throw new RelayError("INVALID_CONFIG", "LOG_LEVEL은 debug|info|warn|error 중 하나입니다.");
  return {
    databaseUrl: env.DATABASE_URL?.trim() || null,
    port, retentionDays, environment, ...(allow.length ? { stagingAllow: allow as Outbound[] } : {}),
    filesRoot: env.RELAY_FILES_ROOT?.trim() || null,
    build: (env.RELAY_BUILD?.trim() || "dev").replace(/[^0-9A-Za-z._-]/g, "").slice(0, 40) || "dev",
    bootstrapUser: env.RELAY_BOOTSTRAP_USER?.trim() || "relay",
    logLevel: level as ServerConfig["logLevel"],
    corsOrigins: parseCorsOrigins(env.RELAY_CORS_ORIGINS),
    holidayApiKey: env.HOLIDAY_API_KEY?.trim() || null,
    holidayApiUrl: env.HOLIDAY_API_URL?.trim() || null,
    pushSubject: pushSubject(env.RELAY_PUSH_SUBJECT),
    embedding: env.RELAY_EMBED_URL?.trim() ? parseEmbeddingConfig({ url: env.RELAY_EMBED_URL.trim(), model: env.RELAY_EMBED_MODEL?.trim(), dimensions: Number(env.RELAY_EMBED_DIMENSIONS),
      ...(env.RELAY_EMBED_PROMPT?.trim() ? { prompt: env.RELAY_EMBED_PROMPT.trim() } : {}), ...(env.RELAY_EMBED_STYLE?.trim() ? { style: env.RELAY_EMBED_STYLE.trim() } : {}),
      ...(env.RELAY_EMBED_NAME?.trim() ? { name: env.RELAY_EMBED_NAME.trim() } : {}), ...(env.RELAY_EMBED_API_KEY?.trim() ? { apiKey: env.RELAY_EMBED_API_KEY.trim() } : {}) }, { privateNetwork: true }) : null,
  };
}
