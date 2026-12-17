import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { RelayError } from "./errors";

/*
 * 이 실행 파일과 저장소가 어느 환경의 것인지 가린다. 운영(production)은 표식이 없고, 시험(staging)은 실행 파일 옆과 데이터 루트 양쪽에 같은 표식이 있다.
 * 개발 산출물(dist/relay.exe, 소스 실행)은 build다. 어긋나면 DB를 열거나 서버를 건드리기 전에 멈춘다. 조용히 운영 기본값으로 돌아가지 않는다.
 */

export type EnvironmentKind = "production" | "staging" | "build";
export const MARK_FILE = "relay-environment.json";
/** 시험 화면이 쓰는 기본 포트. 운영 포트(7474~7476)와 겹치지 않는다. */
export const STAGING_PORT = 17474;
const PRODUCTION_PORTS = [7474, 7475, 7476];

/** 시험 설치 표식. 후보의 cli·desktop 폴더에 같은 내용으로 둔다. */
export interface InstallMark {
  schemaVersion: 1; environment: "staging";
  /** 이 시험 환경의 이름표. 데이터 루트의 표식과 같아야 한다. */
  id: string;
  /** %LOCALAPPDATA%\RelayStage */
  root: string;
  candidate: string;
  /** 설치할 때 본 이 PC 사용자의 홈과 앱 자료 폴더. 시험 프로세스는 자기 홈만 보므로 운영 자리를 여기서 안다. */
  production: { home: string; local: string };
  /** 그 밖에 겹치면 안 되는 자리. 시험 환경이 이 안이나 바깥으로 겹치면 열지 않는다. */
  avoid: string[];
}
/** 시험 저장소 표식. 세대마다 하나다. */
export interface DataMark { schemaVersion: 1; environment: "staging"; id: string; generation: string; snapshot: string | null; takenAt: string | null; createdAt: string }

const refuse = (message: string): never => { throw new RelayError("ENVIRONMENT_MISMATCH", message, 2, 409); };
const windows = process.platform === "win32";
const fold = (value: string) => { const full = path.resolve(value).replace(/[\\/]+$/, ""); return windows ? full.toLowerCase() : full; };

/** 있는 데까지 실제 경로로 푼다. 아직 없는 폴더도 어디에 생길지 안다. */
export function realPath(value: string): string {
  let current = path.resolve(value);
  const rest: string[] = [];
  for (;;) {
    try { return path.join(realpathSync.native(current), ...rest.reverse()); }
    catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(value);
      rest.push(path.basename(current));
      current = parent;
    }
  }
}
export const samePath = (a: string, b: string) => fold(realPath(a)) === fold(realPath(b));
/** b가 a이거나 a 안에 있는가 */
export function contains(a: string, b: string): boolean {
  const outer = fold(realPath(a)), inner = fold(realPath(b));
  return inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep);
}
/** 링크나 정션을 거치는 자리가 있으면 그 경로. 시험 루트부터 본다. */
export function linkedPart(root: string, target: string): string | null {
  for (let current = path.resolve(target); ; current = path.dirname(current)) {
    try { if (lstatSync(current).isSymbolicLink() || fold(realpathSync.native(current)) !== fold(current)) return current; } catch { /* 아직 없는 자리 */ }
    if (fold(current) === fold(root) || path.dirname(current) === current) return null;
  }
}

export interface ProductionPaths { data: string; bin: string; app: string; webview: string }
export function productionPaths(): ProductionPaths {
  const { mark } = environment();
  const home = mark?.production.home ?? homedir(), local = mark?.production.local ?? (process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"));
  return { data: path.join(home, ".relay"), bin: path.join(home, ".local", "bin"), app: path.join(local, "Programs", "RelayTauri"), webview: path.join(local, "RelayTauri") };
}

/** 컴파일한 실행 파일인가. Bun은 묶은 진입점을 가상 경로로 보여 준다. */
export const compiled = () => /^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(process.argv[1] ?? "") || /^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(import.meta.dir);

function readMark(file: string): Record<string, unknown> | null {
  let text: string;
  try { text = readFileSync(file, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    return refuse("환경 표식을 읽을 수 없어 멈췄습니다. 운영 자료를 열지 않았습니다.");
  }
  try {
    const value = JSON.parse(text.replace(/^﻿/, "")) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { return refuse("환경 표식이 깨졌습니다. 자료를 열지 않고 멈췄습니다."); }
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/;
const places = (value: unknown): value is InstallMark["production"] => ["home", "local"].every((key) => { const item = (value as Record<string, unknown> | null)?.[key]; return typeof item === "string" && path.isAbsolute(item); });
const name = (value: unknown): value is string => typeof value === "string" && ID.test(value);

let cached: { kind: EnvironmentKind; mark: InstallMark | null } | undefined;
/** 이 실행 파일의 환경. 표식을 모르면 운영으로 여기지 않고 멈춘다. */
export function environment(): { kind: EnvironmentKind; mark: InstallMark | null } {
  if (cached) return cached;
  const standalone = compiled();
  // 소스로 돌릴 때는 옆에 표식을 둘 실행 파일이 없으므로 시험이 준 파일을 본다. 설치한 실행 파일은 이 값을 보지 않는다.
  const file = standalone ? path.join(path.dirname(process.execPath), MARK_FILE) : process.env.RELAY_TEST_INSTALL_MARK?.trim();
  const raw = file ? readMark(file) : null;
  if (!raw) return (cached = { kind: standalone ? "production" : "build", mark: null });
  if (raw.schemaVersion !== 1) return refuse("모르는 형식의 환경 표식입니다. 자료를 열지 않았습니다.");
  if (raw.environment === "build") return (cached = { kind: "build", mark: null });
  if (raw.environment !== "staging" || !name(raw.id) || !name(raw.candidate) || typeof raw.root !== "string" || !path.isAbsolute(raw.root) ||
    !Array.isArray(raw.avoid) || !raw.avoid.every((item) => typeof item === "string" && path.isAbsolute(item)) || !places(raw.production)) return refuse("모르는 환경 표식입니다. 자료를 열지 않았습니다.");
  return (cached = { kind: "staging", mark: raw as unknown as InstallMark });
}
/** 시험이 표식을 바꿔 가며 볼 때만 쓴다. */
export const forgetEnvironment = () => { cached = undefined; };
export const isStaging = () => environment().kind === "staging";
/** 설치해 쓰는 운영 실행 파일이 아니다(개발 산출물이나 소스 실행). 시험용 환경 변수는 이때만 듣는다. */
export const isBuild = () => environment().kind === "build";
/** 서버가 응답 머리글로 알리는 환경 이름. 시험 환경은 이름표까지 견줘, 다른 시험 환경의 서버도 건드리지 않는다. */
export const environmentLabel = () => { const { kind, mark } = environment(); return kind === "staging" ? `staging:${mark!.id}` : kind; };
/** 사람이 읽는 환경 이름 */
export const environmentName = (label: string) => label === "production" ? "운영 Relay" : label === "build" ? "개발 중인 빌드" : label.startsWith("staging") ? "시험 환경" : "알 수 없는 환경";
/** 이 PC에 설치해 쓰는 운영 Relay가 있는가 */
export function productionInstalled(): boolean {
  const { bin, app } = productionPaths();
  return existsSync(path.join(bin, windows ? "relay.exe" : "relay")) || existsSync(app);
}

export function readDataMark(dataDirectory: string): DataMark | null {
  const raw = readMark(path.join(dataDirectory, MARK_FILE));
  if (!raw) return null;
  if (raw.schemaVersion !== 1 || raw.environment !== "staging" || !name(raw.id) || !name(raw.generation)) return refuse("모르는 저장소 표식입니다. 자료를 열지 않았습니다.");
  return { snapshot: null, takenAt: null, createdAt: "", ...raw } as DataMark;
}

/** 시험 루트가 운영 자리와 겹치거나 링크를 거치면 멈춘다. */
export function checkStagingRoot(mark: InstallMark) {
  const production = productionPaths();
  for (const place of [...Object.values(production), ...mark.avoid]) {
    if (contains(place, mark.root) || contains(mark.root, place)) refuse("시험 환경의 자리가 운영 설치나 운영 자료와 겹칩니다.");
  }
  const linked = linkedPart(mark.root, mark.root);
  if (linked) refuse("시험 환경의 자리에 링크나 정션이 있습니다.");
}

/** 운영이 쓰는 포트: 기본 포트와 운영 설정의 화면 포트, 이 PC의 데이터 서비스와 PostgreSQL 포트. 비밀이 든 파일은 읽지 않는다. */
export function productionPorts(): number[] {
  const ports = new Set(PRODUCTION_PORTS), { data } = productionPaths();
  const add = (value: unknown) => { if (typeof value === "number" && Number.isInteger(value)) ports.add(value); };
  const json = (file: string) => { try { return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>; } catch { return {}; } };
  add(json(path.join(data, "config.json")).webPort);
  add(json(path.join(data, "local", "service.json")).port);
  try { add(Number(/^port = (\d+)$/m.exec(readFileSync(path.join(data, "postgres", "data", "postgresql.auto.conf"), "utf8"))?.[1] ?? NaN)); } catch { /* 이 PC의 PostgreSQL을 쓰지 않는다. */ }
  return [...ports];
}
/** 시험 환경이 운영 포트로 서버를 띄우거나 끄려 하면 멈춘다. */
export function checkPort(port: number) {
  if (isStaging() && productionPorts().includes(port)) refuse(`포트 ${port}는 운영 Relay가 쓰는 포트입니다. 시험 환경은 이 포트를 쓰지 않습니다.`);
}
/** 서버를 띄우기 전에 본다. 개발 중인 빌드도 설치해 쓰는 Relay의 포트를 먼저 차지하지 않는다. */
export function checkServe(port: number) {
  checkPort(port);
  if (isBuild() && productionInstalled() && productionPorts().includes(port)) refuse(`포트 ${port}는 설치해 쓰는 Relay의 자리입니다. 개발 중인 빌드는 --port로 다른 포트를 주세요(예: ${STAGING_PORT}).`);
}
/** 이 PC 전체에 남는 일(포트 예약 풀기, 기본 링크 처리)은 설치해 쓰는 Relay만 한다. */
export function checkMachineWide(what: string) {
  if (isStaging() || (isBuild() && productionInstalled())) refuse(`${what}은(는) 설치해 쓰는 Relay에서만 합니다. 시험 환경과 개발 중인 빌드는 이 PC의 설정을 바꾸지 않습니다.`);
}

/**
 * 저장소를 열기 전에 실행 파일과 저장소의 환경이 맞는지 본다. explicit은 경로를 옵션이나 환경 변수로 분명히 주었는지다.
 * config.ts가 설정 파일을 읽기도 전에 부르므로, 어긋나면 첫 읽기와 쓰기가 모두 일어나지 않는다.
 */
export function checkDataDirectory(dataDirectory: string, explicit: boolean): DataMark | null {
  const { kind, mark } = environment();
  const data = readDataMark(dataDirectory);
  if (kind === "staging") {
    if (!explicit) refuse("시험 환경은 전용 실행기(relay stage open)로 엽니다. 저장소 경로가 없어 멈췄습니다.");
    checkStagingRoot(mark!);
    for (const key of ["RELAY_USER_HOME", "RELAY_SKIP_HOOK_INSTALL"]) if (!process.env[key]?.trim()) refuse(`시험 환경에 필요한 값(${key})이 없습니다. 전용 실행기(relay stage open)로 여세요.`);
    if (!contains(mark!.root, process.env.RELAY_USER_HOME!)) refuse("시험 환경의 홈 폴더가 시험 자리 밖을 가리킵니다.");
    if (!contains(path.join(mark!.root, "data"), dataDirectory) || samePath(path.join(mark!.root, "data"), dataDirectory)) refuse("시험 환경은 시험 저장소만 엽니다. 준 경로가 시험 자리 밖입니다.");
    if (linkedPart(mark!.root, dataDirectory)) refuse("시험 저장소의 경로에 링크나 정션이 있습니다.");
    if (!data) return refuse("시험 저장소 표식이 없습니다. relay stage data로 만든 저장소만 엽니다.");
    if (data.id !== mark!.id) refuse("다른 시험 환경의 저장소입니다.");
    return data;
  }
  if (data) refuse("시험 환경의 저장소입니다. 시험 실행기(relay stage open)로 여세요.");
  // 개발 산출물이 이 PC에 설치해 쓰는 운영 자료를 여는 일을 막는다. 설치본이 없으면 소스 실행이 곧 이 PC의 Relay다.
  if (kind === "build") {
    if (productionInstalled() && contains(productionPaths().data, dataDirectory)) refuse("개발 중인 빌드는 설치해 쓰는 Relay의 자료를 열지 않습니다. --data-dir로 시험 폴더를 주거나 relay stage open을 쓰세요.");
  }
  return null;
}

/** 평소 쓰는 도구의 훅·스킬·안내를 고치기 전에 본다. 개발 산출물과 시험 환경은 자기 홈만 고친다. */
export function checkHomeWrite(...targets: string[]) {
  const { kind, mark } = environment();
  if (kind === "production") return;
  if (kind === "staging") {
    if (targets.some((target) => !contains(mark!.root, target))) refuse("시험 환경은 평소 쓰는 도구의 훅과 스킬을 바꾸지 않습니다.");
    return;
  }
  const home = homedir(), { bin } = productionPaths();
  if (!existsSync(path.join(bin, windows ? "relay.exe" : "relay"))) return;
  const everyday = [bin, ...[".claude", ".codex", ".grok", ".gemini", ".cursor"].map((name) => path.join(home, name))];
  if (targets.some((target) => samePath(target, home) || everyday.some((place) => contains(place, target)))) {
    refuse("개발 중인 빌드는 평소 쓰는 도구의 훅과 스킬을 바꾸지 않습니다. 운영 업데이트 때 함께 바뀝니다. 시험하려면 RELAY_USER_HOME으로 다른 홈을 주세요.");
  }
}
