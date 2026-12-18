import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { productionPorts } from "../environment";
import { portFailure, probe, reservedPortRange } from "../web/control";
import { processesIn, processInfo } from "../process-info";
import { launchEnv } from "../staging";
import { RelayError } from "../errors";
import { checkDate } from "./snapshot";
import { Stage, stageError, type StagedCandidate, type StageState } from "./store";

/* 시험 환경을 열고 닫는다. 시험 프로세스에만 환경 변수를 주고, 운영의 PATH·전역 변수·프로세스는 건드리지 않는다. */

export interface Running { desktop: number[]; server: number | null; others: number[]; build: string | null; version: string | null; generation: string | null }
export interface Opened { url: string; port: number; already: boolean; desktop: boolean; candidate: string; generation: string }

const label = (state: StageState) => `staging:${state.id}`;
const url = (port: number) => `http://127.0.0.1:${port}`;
const refuse = (message: string, details?: Record<string, unknown>): never => { throw stageError(message, details); };
/** 시험 앱이 시작하지 못한 까닭을 적어 두는 파일(desktop-tauri/src/stage.rs). */
export const START_REPORT = "last-start.json";

export function stageEnv(stage: Stage, candidate: string, generation: string): Record<string, string> {
  return launchEnv({
    RELAY_DATA_DIR: stage.data(generation), RELAY_TAURI_PROFILE: stage.profile(generation), RELAY_CLI_PATH: stage.cli(candidate),
    RELAY_USER_HOME: stage.at("home"), RELAY_SKIP_HOOK_INSTALL: "1", RELAY_STAGE_LAUNCH: "1",
  });
}

interface Health { status?: string; appVersion?: string; build?: string; dataDirectory?: string }
async function health(port: number): Promise<Health | null> {
  try { return await (await fetch(`${url(port)}/api/v1/health`, { signal: AbortSignal.timeout(1500), redirect: "manual" })).json() as Health; } catch { return null; }
}
const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** 지금 도는 시험 프로세스. 실행 파일이 시험 자리 안에 있는 것만 본다. */
export async function running(stage: Stage, state: StageState): Promise<Running> {
  const found: Running = { desktop: [], server: null, others: [], build: null, version: null, generation: null };
  for (const item of processesIn(stage.at("releases"))) {
    if (item.pid === process.pid) continue;
    (/[\\/]desktop[\\/]/i.test(item.path) ? found.desktop : found.others).push(item.pid);
  }
  for (const item of stage.generations()) {
    const port = stage.port(item.generation), answer = await probe(url(port), 800);
    if (answer.kind !== "relay" || answer.environment !== label(state)) continue;
    const body = await health(port);
    if (!body?.dataDirectory || !samePath(body.dataDirectory, stage.data(item.generation))) continue;
    Object.assign(found, { server: answer.pid, build: body.build ?? null, version: body.appVersion ?? null, generation: item.generation, others: found.others.filter((pid) => pid !== answer.pid) });
    break;
  }
  return found;
}

/** 이 세대가 쓸 포트. 비어 있지 않으면 그다음을 쓴다. 이미 이 세대의 서버가 떠 있으면 그 포트다. */
async function choosePort(stage: Stage, state: StageState, generation: string): Promise<{ port: number; already: boolean }> {
  const first = stage.port(generation), taken = [...productionPorts()];
  // 서비스와 DB는 화면보다 늦게 뜬다. 아직 비어 있어도 이 세대에 배정한 포트는 비워 둔다.
  for (const [file, key] of [["service.json", "port"], ["database.json", "databasePort"]]) {
    const location = path.join(stage.data(generation), "local", file);
    if (existsSync(location)) taken.push(JSON.parse(readFileSync(location, "utf8"))[key]);
  }
  for (let port = first; port < Math.min(first + 40, 65536); port += 1) {
    if (taken.includes(port)) continue;
    const found = await probe(url(port), 800);
    if (found.kind === "relay" && found.environment === label(state)) {
      const body = await health(port);
      if (body?.dataDirectory && samePath(body.dataDirectory, stage.data(generation))) return { port, already: true };
      continue;
    }
    if (found.kind === "none" && !(reservedPortRange(port))) return { port, already: false };
  }
  throw portFailure(first, "PORT_IN_USE", `시험 환경이 쓸 포트를 찾지 못했습니다(${first}번부터 40개). 운영 포트와 남의 서버는 비우지 않았습니다.`);
}

/** 시험 CLI를 부른다. 서버를 켜고 끄는 판정은 시험 CLI가 자기 표식으로 다시 한다. */
async function cli(stage: Stage, candidate: string, generation: string, args: string[]): Promise<string> {
  const child = Bun.spawn([stage.cli(candidate), ...args, "--data-dir", stage.data(generation)], { env: stageEnv(stage, candidate, generation), cwd: stage.root, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  const [out, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (await child.exited !== 0) throw new RelayError("STAGE_FAILED", error.trim().replace(/^[A-Z_]+: /, "") || "시험 Relay가 실패했습니다.", 6, 500);
  return out;
}

export async function openStage(stage: Stage, options: { web?: boolean } = {}): Promise<Opened> {
  const state = stage.need();
  if (!state.candidate) return refuse("고른 후보가 없습니다. relay stage use <후보ID>로 고르세요.");
  const candidate = stage.candidate(state.candidate);
  const generation = state.generation ?? stage.activate(stage.createGeneration().generation).generation!;
  const data = stage.generations().find(item => item.generation === generation);
  if (data?.snapshot) checkDate(data.takenAt ?? "");
  const now = await running(stage, state);
  if (now.server !== null && now.generation !== generation) refuse("다른 자료 세대의 시험 서버가 돌고 있습니다. relay stage close로 닫은 뒤 여세요.");
  const { port, already } = await choosePort(stage, state, generation);
  if (port !== stage.port(generation)) stage.setPort(generation, port);
  const desktop = !options.web && candidate.desktop;
  const opened = (reused: boolean): Opened => ({ url: url(port), port, already: reused, desktop, candidate: candidate.id, generation });
  if (!desktop) {
    if (!already) await cli(stage, candidate.id, generation, ["web", "--headless", "--port", String(port)]);
    return opened(already);
  }
  rmSync(stage.at(START_REPORT), { force: true });
  // 이미 떠 있으면 두 번째 실행이 앞의 창을 앞으로 가져오고 끝난다(instance.rs).
  const child = spawn(stage.desktop(candidate.id), [], { detached: true, stdio: "ignore", env: stageEnv(stage, candidate.id, generation), cwd: stage.root });
  const ended = new Promise<"ended">((resolve) => { child.once("error", () => resolve("ended")); child.once("exit", () => resolve("ended")); });
  child.unref();
  const deadline = Date.now() + 60_000;
  for (;;) {
    const report = startReport(stage);
    if (report) return refuse(`시험 앱이 시작하지 못했습니다: ${report}`);
    const body = await health(port);
    if (body?.status === "ok" && body.dataDirectory && samePath(body.dataDirectory, stage.data(generation)) && (now.desktop.length > 0 || processInfo(child.pid ?? 0))) return opened(now.desktop.length > 0);
    const finished = await Promise.race([ended, Bun.sleep(250)]);
    if (finished === "ended" && !now.desktop.length) return refuse(`시험 앱이 바로 끝났습니다.${startReport(stage) ? ` ${startReport(stage)}` : ""}`);
    if (Date.now() > deadline) return refuse("시험 앱이 60초 안에 서버를 띄우지 못했습니다. 시험 앱의 안내 창을 확인하세요.");
  }
}
function startReport(stage: Stage): string | null {
  const file = stage.at(START_REPORT);
  if (!existsSync(file)) return null;
  try { const value = JSON.parse(readFileSync(file, "utf8")) as { message?: unknown }; return typeof value.message === "string" ? value.message : null; } catch { return null; }
}

const gone = async (check: () => boolean | Promise<boolean>, ms: number) => { for (const until = Date.now() + ms; Date.now() < until; await Bun.sleep(200)) if (await check()) return true; return false; };

/**
 * 시험 앱과 시험 서버를 닫는다. 앱에는 종료를 부탁하므로, 저장하지 않은 편집이나 돌고 있는 봇이 있으면 닫히지 않고 그대로 남는다.
 * force는 시험 자리의 실행 파일로 뜬 프로세스만 끝낸다.
 */
export async function closeStage(stage: Stage, options: { force?: boolean } = {}): Promise<{ closed: number }> {
  const state = stage.need();
  let now = await running(stage, state);
  const before = now.desktop.length + now.others.length + (now.server === null ? 0 : 1);
  if (!before) return { closed: 0 };
  const generation = now.generation ?? state.generation;
  if (now.desktop.length && state.candidate && generation && stage.candidate(state.candidate).desktop) {
    spawn(stage.desktop(state.candidate), ["--quit"], { stdio: "ignore", env: stageEnv(stage, state.candidate, generation), cwd: stage.root }).unref();
    const left = await gone(async () => (now = await running(stage, state)).desktop.length === 0, options.force ? 5000 : 20_000);
    if (!left && !options.force) return refuse("시험 앱이 닫히지 않았습니다. 저장하지 않은 편집이나 돌고 있는 시험 봇이 있는지 시험 앱에서 확인하세요. 버려도 되면 relay stage close --force를 쓰세요.");
  }
  if (now.server !== null && now.generation && state.candidate) {
    try { await cli(stage, state.candidate, now.generation, ["web", "--close", "--port", String(stage.port(now.generation))]); } catch (error) { if (!options.force) throw error; }
  }
  if (generation && state.candidate && stage.generations().some(item => item.generation === generation && item.snapshot)) {
    await cli(stage, state.candidate, generation, ["storage", "stop", "--database"]);
  }
  if (options.force) for (const item of processesIn(stage.at("releases"))) {
    if (item.pid === process.pid) continue;
    // 목록을 읽은 뒤 PID가 다른 프로세스로 넘어갔을 수 있어 끝내기 직전에 경로를 다시 본다.
    if (processInfo(item.pid)?.path === item.path) { try { process.kill(item.pid); } catch { /* 이미 끝났다 */ } }
  }
  if (!await gone(async () => { const left = await running(stage, state); return !left.desktop.length && left.server === null && (!options.force || !left.others.length); }, 10_000)) refuse("시험 프로세스가 아직 남아 있습니다. relay stage status로 확인하세요.");
  return { closed: before };
}
/** 파일을 바꾸거나 지우기 전에 시험 환경이 멈춰 있는지 본다. */
export async function needClosed(stage: Stage, state: StageState) {
  const now = await running(stage, state);
  if (now.desktop.length || now.server !== null || now.others.length) refuse("시험 환경이 돌고 있습니다. relay stage close로 닫은 뒤 다시 하세요.");
}
export type { StagedCandidate };
