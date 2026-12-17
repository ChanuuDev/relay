/*
 * 운영 릴리스 목록의 모양과, 기기가 무엇을 권할지 정하는 규칙. 화면(브라우저 모드)도 그대로 쓰므로 Node 모듈을 부르지 않는다.
 * 목록을 믿을 수 있는지(서명)는 src/release/manifest.ts와 src/web/lib/web-update.ts가 먼저 본다.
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

export class ReleaseError extends Error {
  constructor(readonly code: "FORMAT" | "SIGNATURE" | "ENVIRONMENT" | "STALE", message: string) { super(message); this.name = "ReleaseError"; }
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
export const isVersion = (value: unknown): value is string => typeof value === "string" && SEMVER.test(value);
export function compareVersions(a: string, b: string): number {
  const left = SEMVER.exec(a), right = SEMVER.exec(b);
  if (!left || !right) throw new ReleaseError("FORMAT", "버전 형식이 X.Y.Z가 아닙니다.");
  for (let i = 1; i <= 3; i++) if (left[i] !== right[i]) return Number(left[i]) - Number(right[i]);
  return 0;
}

const HEX64 = /^[0-9a-f]{64}$/;
const fail = (message: string): never => { throw new ReleaseError("FORMAT", message); };
const text = (value: unknown, max = 500) => typeof value === "string" && value.length > 0 && value.length <= max;

export function checkComponents(value: unknown): Components {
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

/** 서명을 확인한 목록의 글을 읽는다. 운영용이 아니거나, 이미 본 것보다 오래됐거나, 형식이 어긋나면 던진다. */
export function readIndex(payload: string, options: { atLeast?: number } = {}): ReleaseIndex {
  const index = JSON.parse(payload) as ReleaseIndex;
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

export const currentRelease = (index: ReleaseIndex) => index.releases.find((release) => release.id === index.current) ?? null;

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
