import { createHash, createPublicKey, sign as signBytes, verify as verifyBytes } from "node:crypto";

/*
 * 후보 목록과 운영 릴리스 목록. CI가 후보를 만들고(scripts/release), 보호된 수동 작업이 그 가운데 하나를 같은 파일 그대로 공개한다.
 * 기기는 서명이 맞는 운영 목록만 믿는다. main의 최신 커밋, 시험 후보, 서버가 답한 빌드는 업데이트 신호가 아니다.
 */

/** 따로 바뀌는 구성. setup은 cli와 app을 한 번에 까는 설치 파일이다. */
export const COMPONENTS = ["api", "web", "cli", "app", "setup"] as const;
export type ComponentName = (typeof COMPONENTS)[number];
/** 이 기기(Windows PC)에 까는 구성. 이것이 바뀐 릴리스만 설치 알림을 낸다. */
export const DEVICE_COMPONENTS: ComponentName[] = ["cli", "app"];

export interface FileRecord { name: string; sha256: string; size: number }
export interface Component {
  version: string;
  /** 실행 중인 것과 대조하는 값. api는 이미지 태그, web·cli는 화면 빌드, app·setup은 비어 있을 수 있다. */
  build: string;
  /** 이 구성을 만드는 소스의 해시(버전 값은 뺀다). 같으면 바뀌지 않은 구성이다. */
  source: string;
  /** 이 파일을 만든 후보. 바뀌지 않은 구성은 앞선 후보의 것을 그대로 쓴다. */
  candidate: string;
  /** api 이미지의 digest. 이미지 경로는 적지 않는다(공개 저장소라 서버 설정에만 둔다). */
  digest?: string;
  files?: FileRecord[];
}
export type Components = Record<ComponentName, Component>;

/** 같은 자료로 확인한 기록. 공개하려면 지금 운영 릴리스를 기준으로 한 통과 기록이 있어야 한다. */
export interface Verification {
  /** 무엇을 확인했나: upgrade(운영 자료에서 올리기) · clients(옛 클라이언트) · staging(시험 앱에서 사람이 확인) · reproduce(긴급 패치 재현) */
  name: string;
  passed: boolean;
  /** 확인할 때의 운영 릴리스. 그 뒤 운영이 바뀌었으면 다시 확인한다. */
  against: string | null;
  snapshot?: string | null;
  at: string;
  note?: string;
}

export interface Candidate {
  schemaVersion: 1;
  id: string;
  kind: "regular" | "hotfix";
  commit: string;
  version: string;
  createdAt: string;
  components: Components;
  database: { migrations: string[]; breaking: { file: string; statement: string }[] };
  /** 새 API와 함께 쓸 수 있는 가장 오래된 클라이언트, 이 설치 파일로 바로 올릴 수 있는 가장 오래된 설치본 */
  clients: { minimum: string; upgradeFrom: string };
  /** 이 커밋에 들어 있는 긴급 수정(커밋의 Relay-Fix 줄) */
  fixes: string[];
  notes: string[];
  /** 운영 커밋과 견줘 손댄 자리. 긴급 패치가 서버만 고쳤는지 가린다. 기준이 없으면 null이다. */
  touched: { server: boolean; client: boolean } | null;
  verification: Verification[];
}

export interface Release {
  id: string;
  version: string;
  kind: "regular" | "hotfix";
  candidate: string;
  commit: string;
  publishedAt: string;
  notes: string[];
  /** 긴급 수정의 까닭 한 줄. 알림에 그대로 보인다. */
  reason: string | null;
  withdrawn: { at: string; reason: string } | null;
  /** 직전 운영과 견줘 이 릴리스가 바꾼 구성 */
  changed: ComponentName[];
  components: Components;
  database: { migrations: string[] };
  clients: { minimum: string; upgradeFrom: string };
  fixes: string[];
  /** 설치가 잘못됐을 때 돌아갈 릴리스 */
  previous: string | null;
}

export interface ReleaseIndex {
  schemaVersion: 1;
  environment: "production";
  /** 공개·철회마다 하나씩 는다. 기기는 본 것보다 작은 번호의 목록을 쓰지 않는다. */
  sequence: number;
  issuedAt: string;
  /** 지금 운영인 릴리스 */
  current: string | null;
  releases: Release[];
  /** 긴급 패치로 먼저 나간 수정. 이것이 빠진 후보는 공개하지 않는다. */
  requiredFixes: string[];
}

export interface ReleaseKey { id: string; n: string; e: string }
interface Envelope { schemaVersion: 1; payload: string; signatures: { key: string; signature: string }[] }

export class ReleaseError extends Error {
  constructor(readonly code: "FORMAT" | "SIGNATURE" | "ENVIRONMENT" | "STALE", message: string) { super(message); this.name = "ReleaseError"; }
}

export const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
export const isVersion = (value: unknown): value is string => typeof value === "string" && SEMVER.test(value);
export function compareVersions(a: string, b: string): number {
  const left = SEMVER.exec(a), right = SEMVER.exec(b);
  if (!left || !right) throw new ReleaseError("FORMAT", "버전 형식이 X.Y.Z가 아닙니다.");
  for (let i = 1; i <= 3; i++) if (left[i] !== right[i]) return Number(left[i]) - Number(right[i]);
  return 0;
}

const publicKey = (key: ReleaseKey) => {
  const url = (value: string) => value.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return createPublicKey({ key: { kty: "RSA", n: url(key.n), e: url(key.e) }, format: "jwk" });
};

/** 목록을 서명한 봉투로 만든다. 파일 하나에 내용과 서명이 함께 들어가 둘이 어긋나지 않는다. */
export function sealIndex(index: ReleaseIndex, keyId: string, privateKey: string): string {
  const payload = Buffer.from(JSON.stringify(index), "utf8");
  return `${JSON.stringify({ schemaVersion: 1, payload: payload.toString("base64"),
    signatures: [{ key: keyId, signature: signBytes("sha256", payload, privateKey).toString("base64") }] } satisfies Envelope)}\n`;
}

const HEX64 = /^[0-9a-f]{64}$/;
const fail = (message: string): never => { throw new ReleaseError("FORMAT", message); };
const text = (value: unknown, max = 500) => typeof value === "string" && value.length > 0 && value.length <= max;

function checkComponents(value: unknown): Components {
  const source = value as Partial<Record<ComponentName, Partial<Component>>> | null;
  if (!source || typeof source !== "object") return fail("구성 목록이 없습니다.");
  for (const name of COMPONENTS) {
    const item = source[name];
    if (!item || !isVersion(item.version) || typeof item.build !== "string" || !text(item.source, 64) || !text(item.candidate, 120)) return fail(`${name} 구성의 버전이나 출처가 없습니다.`);
    if (name === "api" && !/^sha256:[0-9a-f]{64}$/.test(item.digest ?? "")) return fail("api 이미지의 digest가 없습니다.");
    if (name !== "api" && (!Array.isArray(item.files) || !item.files.length)) return fail(`${name} 구성의 파일이 없습니다.`);
    for (const file of item.files ?? []) if (!text(file.name, 120) || /[\\/:]/.test(file.name) || !HEX64.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size <= 0) return fail(`${name} 구성의 파일 기록이 잘못됐습니다.`);
  }
  return source as Components;
}

/** 서명·환경·형식을 확인하고 목록을 돌려준다. 하나라도 어긋나면 던진다. */
export function openIndex(envelopeText: string, keys: ReleaseKey[], options: { atLeast?: number } = {}): ReleaseIndex {
  let envelope: Envelope;
  try { envelope = JSON.parse(envelopeText) as Envelope; } catch { throw new ReleaseError("FORMAT", "운영 목록을 읽을 수 없습니다."); }
  if (envelope?.schemaVersion !== 1 || typeof envelope.payload !== "string" || !Array.isArray(envelope.signatures)) throw new ReleaseError("FORMAT", "운영 목록의 형식을 모릅니다.");
  const payload = Buffer.from(envelope.payload, "base64");
  const signed = envelope.signatures.some((item) => {
    const key = keys.find((one) => one.id === item?.key);
    try { return Boolean(key) && verifyBytes("sha256", payload, publicKey(key!), Buffer.from(String(item.signature), "base64")); } catch { return false; }
  });
  if (!signed) throw new ReleaseError("SIGNATURE", "운영 목록의 서명이 맞지 않습니다.");
  const index = JSON.parse(payload.toString("utf8")) as ReleaseIndex;
  if (index.schemaVersion !== 1 || !Number.isSafeInteger(index.sequence) || index.sequence < 0 || !Array.isArray(index.releases)) throw new ReleaseError("FORMAT", "운영 목록의 형식을 모릅니다.");
  if (index.environment !== "production") throw new ReleaseError("ENVIRONMENT", "운영용 목록이 아닙니다.");
  if (options.atLeast !== undefined && index.sequence < options.atLeast) throw new ReleaseError("STALE", "이미 본 것보다 오래된 운영 목록입니다.");
  for (const release of index.releases) {
    if (!text(release.id, 120) || !isVersion(release.version) || !text(release.candidate, 120) || !Array.isArray(release.notes) || !Array.isArray(release.changed)) throw new ReleaseError("FORMAT", "릴리스 기록이 잘못됐습니다.");
    checkComponents(release.components);
  }
  if (index.current !== null && !index.releases.some((release) => release.id === index.current)) throw new ReleaseError("FORMAT", "지금 운영인 릴리스가 목록에 없습니다.");
  return index;
}

export const emptyIndex = (): ReleaseIndex => ({ schemaVersion: 1, environment: "production", sequence: 0, issuedAt: new Date(0).toISOString(), current: null, releases: [], requiredFixes: [] });
export const currentRelease = (index: ReleaseIndex) => index.releases.find((release) => release.id === index.current) ?? null;

// ── 기기가 보는 쪽 ─────────────────────────────────────────

/** 이 기기에 깔린 것. 화면만 있는 기기(브라우저·휴대폰)는 web만 준다. */
export interface Installed { cli?: string | null; app?: string | null; web?: { version: string; build: string } | null }
export interface Offer {
  release: string; version: string; from: string; kind: "regular" | "hotfix"; reason: string | null; notes: string[]; publishedAt: string;
  /** 내려받을 크기(바이트). 화면만 바꾸는 기기는 웹 묶음의 크기다. */
  size: number;
  /** 무엇이 바뀌나 */
  components: ComponentName[];
  /** 바로 올릴 수 없으면 그 까닭 */
  blocked: string | null;
}

/**
 * 이 기기에 권할 릴리스. 운영에 공개돼 있고, 철회되지 않았고, 이 기기에 깔린 구성이 실제로 바뀐 것만 권한다.
 * 이미 깔린 버전이거나 더 새 버전을 쓰고 있으면 아무것도 권하지 않는다(긴급 수정이 든 상위 버전에 옛 버전을 권하지 않는다).
 */
export function offerFor(index: ReleaseIndex, installed: Installed): Offer | null {
  const release = currentRelease(index);
  if (!release || release.withdrawn) return null;
  const { components } = release;
  const common = { release: release.id, kind: release.kind, reason: release.reason, notes: release.notes, publishedAt: release.publishedAt };
  if (installed.web) {
    if (components.web.build === installed.web.build || compareVersions(components.web.version, installed.web.version) < 0) return null;
    return { ...common, version: components.web.version, from: installed.web.version, size: total(components.web), components: ["web"], blocked: null };
  }
  const behind = DEVICE_COMPONENTS.filter((name) => {
    const current = name === "cli" ? installed.cli : installed.app;
    return isVersion(current) && compareVersions(components[name].version, current) > 0;
  });
  if (!behind.length) return null;
  // 앱이 있으면 설치 파일 하나로 둘을 함께 바꾼다. CLI만 쓰는 기기는 CLI 파일만 받는다.
  const from = [installed.app, installed.cli].find(isVersion)!;
  const oldest = [installed.app, installed.cli].filter(isVersion).sort(compareVersions)[0]!;
  return { ...common, version: components[installed.app ? "app" : "cli"].version, from, size: total(components[installed.app ? "setup" : "cli"]), components: behind,
    blocked: compareVersions(oldest, release.clients.upgradeFrom) < 0 ? `${release.clients.upgradeFrom}보다 오래된 설치본이라 바로 올릴 수 없습니다. 설치 파일로 직접 설치해 주세요.` : null };
}
const total = (component: Component) => (component.files ?? []).reduce((sum, file) => sum + file.size, 0);

// ── 공개하는 쪽 ─────────────────────────────────────────

/** 되돌릴 수 없거나 옛 버전이 읽지 못하게 되는 문장. 추가만 하는 변경은 걸리지 않는다. */
export function breakingStatements(files: Record<string, string>): { file: string; statement: string }[] {
  const found: { file: string; statement: string }[] = [];
  for (const [file, sql] of Object.entries(files)) {
    const created = new Set([...sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([\w]+)"?/gi)].map((match) => match[1]!.toLowerCase()));
    for (const raw of sql.split(/-->\s*statement-breakpoint|;/)) {
      const statement = raw.replace(/--.*$/gm, " ").replace(/\s+/g, " ").trim();
      if (!statement) continue;
      const target = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?"?(\w+)"?/i.exec(statement)?.[1]?.toLowerCase();
      // 같은 파일에서 만든 표를 고치는 것은 옛 버전이 모르는 표라 괜찮다.
      const own = target !== undefined && created.has(target);
      const bad = /\bDROP\s+(TABLE|COLUMN|TYPE|SCHEMA|VIEW)\b/i.test(statement) || /\bRENAME\s+(TO|COLUMN)\b/i.test(statement) || /\bTRUNCATE\b/i.test(statement)
        || (!own && /\bALTER\s+COLUMN\b.*\b(TYPE|SET\s+DATA\s+TYPE|SET\s+NOT\s+NULL)\b/i.test(statement))
        || (!own && /\bADD\s+COLUMN\b(?!.*\bDEFAULT\b).*\bNOT\s+NULL\b/i.test(statement))
        || /^DELETE\s+FROM\b(?!.*\bWHERE\b)/i.test(statement);
      if (bad) found.push({ file, statement: statement.slice(0, 160) });
    }
  }
  return found;
}

export interface Problem { code: string; message: string }
export interface JudgeOptions {
  /** 바꿀 구성. 서버만 고친 긴급 패치는 api만 준다. */
  scope: ComponentName[];
  /** 후보를 고를 때 보고 있던 운영 릴리스. 그 사이 운영이 바뀌었으면 멈춘다. */
  expected: string | null;
  /** 있어야 하는 확인 기록의 이름 */
  required: string[];
}

/** 이 후보를 지금 운영에 올려도 되는지 판정한다. 하나라도 있으면 올리지 않는다. */
export function judge(candidate: Candidate, index: ReleaseIndex, options: JudgeOptions): Problem[] {
  const problems: Problem[] = [];
  const add = (code: string, message: string) => problems.push({ code, message });
  const current = currentRelease(index);
  try { checkComponents(candidate.components); } catch (error) { add("FORMAT", (error as Error).message); return problems; }
  if (!/^[0-9a-f]{40}$/.test(candidate.commit)) add("COMMIT", "후보의 커밋이 전체 SHA가 아닙니다.");
  if ((options.expected ?? null) !== (index.current ?? null)) add("BASE_MOVED", "후보를 고른 뒤 운영 릴리스가 바뀌었습니다. 새 운영을 기준으로 다시 확인하세요.");
  const used = index.releases.find((release) => release.version === candidate.version);
  if (used) add("VERSION_USED", `${candidate.version}은 이미 공개한 번호입니다(철회한 번호도 다시 쓰지 않습니다).`);
  if (index.releases.some((release) => release.candidate === candidate.id && release.withdrawn)) add("WITHDRAWN", "철회한 후보입니다.");
  if (current && compareVersions(candidate.version, current.version) <= 0) add("VERSION_ORDER", `운영(${current.version})보다 새 번호가 아닙니다.`);
  if (current && options.scope.some((name) => compareVersions(candidate.components[name].version, current.components[name].version) < 0)) add("COMPONENT_ORDER", "운영보다 오래된 구성이 들어 있습니다.");
  const missing = index.requiredFixes.filter((fix) => !candidate.fixes.includes(fix));
  if (missing.length) add("FIX_MISSING", `운영에 먼저 나간 긴급 수정이 빠졌습니다: ${missing.join(", ")}. main에 반영한 커밋으로 새 후보를 만드세요.`);
  const applied = new Set(current?.database.migrations ?? []);
  const lost = [...applied].filter((name) => !candidate.database.migrations.includes(name));
  if (lost.length) add("MIGRATION_LOST", `운영에 이미 적용한 DB 변경이 후보에 없습니다: ${lost.join(", ")}`);
  const breaking = candidate.database.breaking.filter((item) => !applied.has(item.file));
  if (breaking.length) add("MIGRATION_BREAKING", `옛 버전이 읽지 못하게 되는 DB 변경이 있습니다(${breaking.map((item) => item.file).join(", ")}). 일반 공개가 아니라 전환 계획이 필요합니다.`);
  if (candidate.kind === "hotfix") {
    if (!candidate.fixes.length) add("FIX_UNNAMED", "긴급 패치인데 수정 이름(커밋의 Relay-Fix 줄)이 없습니다.");
    if (!current) add("HOTFIX_BASE", "기준이 되는 운영 릴리스가 없습니다.");
  }
  if (current && options.scope.includes("api")) {
    // 설정 버튼을 누르지 않은 기기가 남아 있으므로, 운영에 깔린 클라이언트가 새 API에서 돌아야 한다.
    const oldest = [current.components.cli.version, current.components.app.version, current.components.web.version].sort(compareVersions)[0]!;
    if (compareVersions(oldest, candidate.clients.minimum) < 0) add("CLIENT_TOO_OLD", `운영에 깔린 ${oldest}이 후보가 지원하는 범위(${candidate.clients.minimum}부터)보다 오래됐습니다.`);
  }
  for (const name of options.required) {
    const records = candidate.verification.filter((item) => item.name === name);
    const latest = records.at(-1);
    if (!latest) add("UNVERIFIED", `확인 기록이 없습니다: ${name}`);
    else if (!latest.passed) add("FAILED", `확인에 실패했습니다: ${name}`);
    else if ((latest.against ?? null) !== (index.current ?? null)) add("STALE_VERIFICATION", `${name}은 지금과 다른 운영을 기준으로 확인했습니다. 다시 확인하세요.`);
  }
  if (!options.scope.length) add("EMPTY", "바꿀 구성이 없습니다.");
  const device = ["cli", "app", "setup"].filter((name) => options.scope.includes(name as ComponentName)).length;
  if (device && device !== 3) add("SPLIT_DEVICE", "relay.exe·앱·설치 파일은 같은 후보의 것을 함께 바꿉니다.");
  return problems;
}

/**
 * 운영과 견줘 바꿀 구성. 처음 공개면 전부다. 설치 파일이 relay.exe와 앱을 함께 담으므로 셋은 늘 같은 후보의 것으로 움직인다.
 * 긴급 패치가 서버만 고쳤으면 api만 바꾼다(PC에 까는 파일과 설치 알림은 그대로 둔다).
 */
export function changedComponents(candidate: Pick<Candidate, "components" | "kind" | "touched">, current: Release | null): ComponentName[] {
  if (!current) return [...COMPONENTS];
  const differs = (name: ComponentName) => candidate.components[name].source !== current.components[name].source;
  const serverOnly = candidate.kind === "hotfix" && candidate.touched?.server === true && !candidate.touched.client;
  const device = !serverOnly && (differs("cli") || differs("app") || differs("setup"));
  return COMPONENTS.filter((name) => (name === "api" || name === "web" ? differs(name) : device));
}

/** 후보를 공개한 다음 목록. 바꾸지 않는 구성은 직전 운영의 기록을 그대로 둔다. */
export function publish(index: ReleaseIndex, candidate: Candidate, options: { scope: ComponentName[]; notes?: string[]; reason?: string | null; at: string }): ReleaseIndex {
  const current = currentRelease(index);
  const components = Object.fromEntries(COMPONENTS.map((name) => [name, options.scope.includes(name) || !current ? candidate.components[name] : current.components[name]])) as Components;
  const release: Release = {
    id: `r-${candidate.version}`, version: candidate.version, kind: candidate.kind, candidate: candidate.id, commit: candidate.commit, publishedAt: options.at,
    notes: options.notes?.length ? options.notes : candidate.notes, reason: options.reason ?? null, withdrawn: null, changed: COMPONENTS.filter((name) => options.scope.includes(name)),
    components, database: { migrations: candidate.database.migrations }, clients: candidate.clients, fixes: candidate.fixes, previous: current?.id ?? null,
  };
  return { ...index, sequence: index.sequence + 1, issuedAt: options.at, current: release.id, releases: [...index.releases, release],
    requiredFixes: candidate.kind === "hotfix" ? [...new Set([...index.requiredFixes, ...candidate.fixes])] : index.requiredFixes };
}

/** 릴리스를 철회한다. 지금 운영이면 직전의 멀쩡한 릴리스로 돌아가고, 번호와 기록은 남긴다. */
export function withdraw(index: ReleaseIndex, id: string, reason: string, at: string): ReleaseIndex {
  const target = index.releases.find((release) => release.id === id);
  if (!target) throw new ReleaseError("FORMAT", `릴리스가 없습니다: ${id}`);
  const releases = index.releases.map((release) => (release.id === id ? { ...release, withdrawn: release.withdrawn ?? { at, reason } } : release));
  let current = index.current;
  if (current === id) {
    const find = (from: string | null): string | null => {
      const release = releases.find((one) => one.id === from);
      return !release ? null : release.withdrawn ? find(release.previous) : release.id;
    };
    current = find(target.previous);
  }
  return { ...index, sequence: index.sequence + 1, issuedAt: at, releases, current };
}

/** 이 파일이 공개된 릴리스의 구성인지. 설치 문지기와 갱신 프로세스가 함께 쓴다. */
export function approvedFile(index: ReleaseIndex, component: ComponentName, hash: string): Release | null {
  return [...index.releases].reverse().find((release) => !release.withdrawn && release.components[component].files?.some((file) => file.sha256 === hash)) ?? null;
}
