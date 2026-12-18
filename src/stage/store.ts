import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { checkStagingRoot, contains, environment, linkedPart, MARK_FILE, readDataMark, STAGING_PORT, type DataMark, type InstallMark } from "../environment";
import { RelayError } from "../errors";
import { pour, POUR } from "../load/pour";
import { hashFile } from "../release/cli";
import type { Candidate, FileRecord } from "../release/manifest";
import { checksIn, type Checks } from "./status";
import { checkDate } from "./snapshot";
import { readTrial } from "../staging";

/*
 * 시험 환경이 쓰는 자리(%LOCALAPPDATA%\RelayStage)를 만들고 고친다. 운영의 설치 폴더·자료·PATH·레지스트리는 건드리지 않는다.
 *   stage.json                지금 고른 후보와 자료 세대
 *   releases\<후보ID>\         cli(relay.exe)와 desktop(RelayStage.exe). 폴더마다 설치 표식이 있다
 *   data\<세대>\               시험 자료. webview\<세대>는 그 세대의 화면 저장소다
 *   home\                     시험 프로세스가 홈으로 보는 폴더
 *   files\                    파일 앱과 시험 봇이 늘 열 수 있는 폴더
 */

export interface StageState {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  candidate: string | null;
  generation: string | null;
  /** 바꾸기 직전의 세대. 한 벌은 되돌릴 수 있게 남긴다. */
  previous: string | null;
}
export interface StagedCandidate {
  id: string;
  version: string;
  commit: string | null;
  /** candidate: CI가 만든 후보. build: 이 PC에서 만든 임시 빌드라 공개할 수 없다. */
  kind: "candidate" | "build";
  desktop: boolean;
  installedAt: string;
  files: FileRecord[];
  checks?: Checks;
}
export interface Generation extends DataMark { active: boolean }

const STATE = "stage.json";
const SUMMARY = "staged.json";
const windows = process.platform === "win32";
export const CLI_EXE = windows ? "relay.exe" : "relay";
export const DESKTOP_EXE = "RelayStage.exe";
export const stageError = (message: string, details?: Record<string, unknown>): RelayError => new RelayError("STAGE_REFUSED", message, 2, 409, details);
const refuse = (message: string): never => { throw stageError(message); };

/** 이 PC 사용자의 홈과 앱 자료 폴더. 시험 실행 파일로 불렀으면 설치할 때 적어 둔 값이다. */
function production(): InstallMark["production"] {
  const { mark } = environment();
  return mark?.production ?? { home: homedir(), local: process.env.LOCALAPPDATA || path.join(homedir(), ...(windows ? ["AppData", "Local"] : [".local", "share"])) };
}
export const stageRoot = () => environment().mark?.root ?? path.join(production().local, "RelayStage");

const readJson = <T>(file: string): T | null => { try { return JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, "")) as T; } catch { return null; } };
/** 같은 폴더에 다 쓴 뒤 이름을 바꿔, 도중에 꺼져도 앞의 내용이 남는다. */
export function writeJson(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.next`;
  writeFileSync(part, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(part, file);
}

export class Stage {
  readonly root: string;
  constructor(root = stageRoot()) { this.root = path.resolve(root); }
  at(...parts: string[]) { return path.join(this.root, ...parts); }

  /** 지금 상태. 아직 만들지 않았으면 null이다. */
  state(): StageState | null {
    if (!existsSync(this.at(STATE))) return null;
    const raw = readJson<StageState>(this.at(STATE));
    if (!raw || raw.schemaVersion !== 1 || typeof raw.id !== "string") return refuse(`시험 환경의 기록(${this.at(STATE)})을 읽을 수 없습니다. 아무것도 바꾸지 않았습니다.`);
    return raw;
  }
  need(): StageState { return this.state() ?? refuse("시험 환경이 아직 없습니다. relay stage install <후보 폴더>로 먼저 설치하세요."); }
  private save(state: StageState) { writeJson(this.at(STATE), state); }

  /** 처음 만들 때는 빈 폴더여야 한다. 남의 자료가 있는 폴더를 시험 환경으로 삼지 않는다. */
  create(): StageState {
    const found = this.state();
    if (found) return found;
    if (existsSync(this.root) && readdirSync(this.root).length) refuse(`시험 환경을 둘 폴더가 비어 있지 않습니다: ${this.root}`);
    const state: StageState = { schemaVersion: 1, id: `stage-${randomUUID().slice(0, 8)}`, createdAt: new Date().toISOString(), candidate: null, generation: null, previous: null };
    checkStagingRoot(this.mark(state, "none"));
    for (const folder of ["releases", "data", "webview", "home", "files"]) mkdirSync(this.at(folder), { recursive: true });
    this.save(state);
    return state;
  }
  mark(state: StageState, candidate: string): InstallMark {
    // 이 PC가 기본 자리가 아닌 저장소를 쓰면 그 자리도 피한다.
    const custom = [process.env.RELAY_DATA_DIR, process.env.RELAY_TAURI_PROFILE].filter((item): item is string => !!item && path.isAbsolute(item) && !contains(this.root, item));
    return { schemaVersion: 1, environment: "staging", id: state.id, root: this.root, candidate, production: production(), avoid: environment().mark?.avoid ?? custom };
  }

  candidates(): StagedCandidate[] {
    const folder = this.at("releases");
    if (!existsSync(folder)) return [];
    return readdirSync(folder).flatMap((name) => { const item = readJson<StagedCandidate>(path.join(folder, name, SUMMARY)); return item?.id === name ? [item] : []; }).sort((a, b) => b.installedAt.localeCompare(a.installedAt));
  }
  candidate(id: string): StagedCandidate { return this.candidates().find((item) => item.id === id) ?? refuse(`설치하지 않은 후보입니다: ${id}`); }
  /** 짧게 적은 ID도 하나로 좁혀지면 받는다. */
  findCandidate(text: string): StagedCandidate {
    const found = this.candidates().filter((item) => item.id === text || item.id.includes(text));
    if (found.length === 1) return found[0]!;
    return refuse(found.length ? `여러 후보와 겹칩니다: ${found.map((item) => item.id).join(", ")}` : `설치하지 않은 후보입니다: ${text}`);
  }
  cli(id: string) { return this.at("releases", id, "cli", CLI_EXE); }
  desktop(id: string) { return this.at("releases", id, "desktop", DESKTOP_EXE); }

  /**
   * 후보 폴더의 파일을 releases\<후보ID>에 옮겨 담는다. candidate.json이 있으면 그 해시와 대조하고, 없으면 공개할 수 없는 임시 빌드로 적는다.
   * 다 담은 뒤에 이름을 붙이므로 반쯤 담긴 후보는 목록에 나오지 않는다.
   */
  async install(from: string): Promise<StagedCandidate> {
    const source = path.resolve(from), cli = path.join(source, CLI_EXE);
    if (!existsSync(cli)) refuse(`후보 폴더에 ${CLI_EXE}가 없습니다: ${source}`);
    const info = describe(cli);
    const listed = readJson<Candidate>(path.join(source, "candidate.json"));
    const pick = (name: string) => { const file = path.join(source, name); return existsSync(file) && statSync(file).isFile() ? file : null; };
    const app = pick("Relay-App.exe"), loader = pick("WebView2Loader.dll");
    const parts = [{ from: cli, to: path.join("cli", CLI_EXE) }, ...(app && loader ? [{ from: app, to: path.join("desktop", DESKTOP_EXE) }, { from: loader, to: path.join("desktop", "WebView2Loader.dll") }] : [])];
    const hashes = await Promise.all(parts.map(async (part) => ({ name: path.basename(part.from), sha256: await hashFile(part.from), size: statSync(part.from).size })));
    if (listed) {
      if (listed.version !== info.version || (info.revision && listed.commit !== info.revision)) refuse("후보 목록과 실행 파일의 버전이나 커밋이 다릅니다.");
      const known = new Map(Object.values(listed.components).flatMap((item) => item.files ?? []).map((file) => [file.name, file.sha256]));
      const wrong = hashes.find((file) => known.get(file.name) !== file.sha256);
      if (wrong) refuse(`후보 목록과 다른 파일입니다: ${wrong.name}`);
    }
    const id = listed?.id ?? `b-${info.version}-${(info.revision ?? "source").slice(0, 12)}-${hashes[0]!.sha256.slice(0, 8)}`;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/.test(id)) refuse("후보 ID의 꼴이 올바르지 않습니다.");
    const state = this.create(), target = this.at("releases", id);
    const checks = listed ? checksIn(source, listed) : [];
    const existing = this.candidates().find((item) => item.id === id);
    if (existing) {
      if (JSON.stringify(existing.files) !== JSON.stringify(hashes)) refuse(`같은 이름의 다른 후보가 이미 있습니다: ${id}`);
      if (listed) {
        existing.checks = checks;
        writeJson(path.join(target, SUMMARY), existing);
      }
      return existing;
    }
    if (linkedPart(this.root, target)) refuse("시험 환경의 자리에 링크나 정션이 있습니다.");
    const part = `${target}.part`;
    removeTree(part);
    const item: StagedCandidate = { id, version: info.version, commit: info.revision, kind: listed ? "candidate" : "build", desktop: parts.length > 1, installedAt: new Date().toISOString(), files: hashes, checks };
    try {
      for (const file of parts) await pour(file.from, path.join(part, file.to), { perSecond: POUR.copy });
      for (const [index, file] of parts.entries()) if (await hashFile(path.join(part, file.to)) !== hashes[index]!.sha256) refuse(`옮기는 동안 파일이 달라졌습니다: ${hashes[index]!.name}`);
      for (const folder of new Set(parts.map((file) => path.dirname(file.to)))) writeJson(path.join(part, folder, MARK_FILE), this.mark(state, id));
      if (listed) writeJson(path.join(part, "candidate.json"), listed);
      writeJson(path.join(part, SUMMARY), item);
      if (existsSync(target)) removeTree(target);
      renameSync(part, target);
    } catch (error) { removeTree(part); throw error; }
    return item;
  }
  use(id: string): StageState { const state = { ...this.need(), candidate: this.candidate(id).id }; this.save(state); return state; }

  generations(): Generation[] {
    const state = this.state(), folder = this.at("data");
    if (!state || !existsSync(folder)) return [];
    return readdirSync(folder).flatMap((name) => {
      const mark = /\.part$/.test(name) ? null : (() => { try { return readDataMark(path.join(folder, name)); } catch { return null; } })();
      return mark && mark.id === state.id && mark.generation === name ? [{ ...mark, active: state.generation === name }] : [];
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  data(generation: string) { return this.at("data", generation); }
  profile(generation: string) { return this.at("webview", generation); }
  /** 빈 세대를 만든다. 활성으로 바꾸는 일은 따로다. */
  createGeneration(name = `g-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`, change: Partial<DataMark> = {}, pending = false): DataMark {
    const state = this.need(), folder = this.data(name);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,59}$/.test(name) || /\.part$/.test(name)) refuse("세대 이름은 영문·숫자로 시작하는 3~60자입니다.");
    if (existsSync(folder)) refuse(`이미 있는 자료 세대입니다: ${name}`);
    if (linkedPart(this.root, folder)) refuse("시험 환경의 자리에 링크나 정션이 있습니다.");
    const mark: DataMark = { snapshot: null, takenAt: null, createdAt: new Date().toISOString(), ...change, schemaVersion: 1, environment: "staging", id: state.id, generation: name };
    const part = `${folder}.part`;
    removeTree(part);
    if (pending) mark.generation = name + ".part";
    writeJson(path.join(part, MARK_FILE), mark);
    writeJson(path.join(part, "config.json"), { schemaVersion: 2, webPort: STAGING_PORT, mode: "local" });
    if (!pending) renameSync(part, folder);
    return mark;
  }
  /** 활성 세대를 바꾼다. 상태 파일 하나를 바꿔 끝나므로 도중에 꺼져도 앞이나 뒤의 세대 하나가 온전히 열린다. */
  activate(generation: string): StageState {
    const state = this.need();
    const selected = this.generations().find(item => item.generation === generation);
    if (selected?.snapshot) checkDate(selected.takenAt ?? "");
    if (!selected) refuse(`없는 자료 세대입니다: ${generation}`);
    const next = { ...state, generation, previous: state.generation && state.generation !== generation ? state.generation : state.previous };
    this.save(next);
    return next;
  }
  removeGeneration(generation: string) {
    const state = this.need();
    if (state.generation === generation) refuse("지금 쓰는 자료 세대입니다. 다른 세대로 바꾼 뒤 지우세요.");
    if (!this.generations().some((item) => item.generation === generation)) refuse(`없는 자료 세대입니다: ${generation}`);
    for (const folder of [this.data(generation), this.profile(generation)]) this.remove(folder);
    if (state.previous === generation) this.save({ ...state, previous: null });
  }
  removeCandidate(id: string) {
    const state = this.need();
    if (state.candidate === id) refuse("지금 쓰는 후보입니다. 다른 후보로 바꾼 뒤 지우세요.");
    this.remove(this.at("releases", this.candidate(id).id));
  }
  /** 시험 환경 전체를 지운다. 우리가 만든 자리인지 기록으로 확인한다. */
  removeAll() {
    const state = this.need();
    checkStagingRoot(this.mark(state, "none"));
    for (const name of readdirSync(this.root)) if (name !== STATE) this.remove(this.at(name));
    unlinkSync(this.at(STATE));
    try { rmdirSync(this.root); } catch { /* 그 사이 다른 파일이 생겼으면 남긴다 */ }
  }
  private remove(target: string) {
    if (!contains(this.root, target) || path.resolve(target) === this.root) refuse("시험 자리 밖은 지우지 않습니다.");
    removeTree(target);
  }

  port(generation: string): number {
    const port = readJson<{ webPort?: unknown }>(path.join(this.data(generation), "config.json"))?.webPort;
    return typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : STAGING_PORT;
  }
  setPort(generation: string, webPort: number) {
    const file = path.join(this.data(generation), "config.json");
    writeJson(file, { ...(readJson<Record<string, unknown>>(file) ?? { schemaVersion: 2, mode: "local" }), webPort });
  }
  trial(generation: string) { return readTrial(this.data(generation)); }
}

/** 실행 파일이 알리는 버전. 저장소를 열지 않는 명령이고 훅도 등록하지 않는다. */
function describe(cli: string): { version: string; revision: string | null } {
  const run = Bun.spawnSync([cli, "version", "--json", "--capabilities"], { env: { ...process.env, RELAY_SKIP_HOOK_INSTALL: "1" }, stdout: "pipe", stderr: "ignore", windowsHide: true });
  let info: { version?: unknown; revision?: unknown; capabilities?: { staging?: unknown } } = {};
  try { info = JSON.parse(run.stdout.toString()) as typeof info; } catch { /* 아래에서 알린다 */ }
  if (typeof info.version !== "string") return refuse("후보의 relay를 실행해 버전을 확인하지 못했습니다.");
  // 시험 표식을 모르는 예전 빌드를 시험 자리에서 열면 격리가 지켜지지 않는다.
  if (info.capabilities?.staging !== 1) refuse(`Relay ${info.version}은 시험 환경을 모르는 빌드라 시험 자리에 두지 않습니다.`);
  return { version: info.version, revision: typeof info.revision === "string" && info.revision ? info.revision : null };
}

/** 막 끝난 프로세스나 백신이 파일을 잠시 붙잡는 Windows에서는 몇 번 다시 한다. Bun의 rmSync는 maxRetries를 따르지 않는다. */
function retry(work: () => void) {
  for (let attempt = 0; ; attempt += 1) {
    try { return work(); } catch (error) {
      if (attempt >= 40 || !["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      Bun.sleepSync(100);
    }
  }
}
/** 링크나 정션은 가리키는 곳을 따라가지 않고 링크만 뗀다. */
export function removeTree(target: string) {
  let info;
  try { info = lstatSync(target); } catch { return; }
  if (info.isSymbolicLink()) { try { unlinkSync(target); } catch { rmdirSync(target); } return; }
  if (info.isDirectory()) {
    for (const name of readdirSync(target)) removeTree(path.join(target, name));
    retry(() => rmdirSync(target));
  } else retry(() => rmSync(target, { force: true }));
}
