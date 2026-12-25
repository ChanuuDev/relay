import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const binary = path.join(root, "dist", process.platform === "win32" ? "relay.exe" : "relay");
export const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string };
// 이 PC에 로그인한 에이전트 계정의 사용량은 읽지 않는다(가짜 에이전트를 쓰는 시험만 켠다).
export const spawnEnv = { ...process.env, RELAY_BOT_ID: undefined, RELAY_RUN_ID: undefined, RELAY_CHAT_ID: undefined, RELAY_SKIP_HOOK_INSTALL: "1", RELAY_NO_AGENT_USAGE: "1" };

/** 테스트마다 새 저장소·포트·서버를 쓴다. 값은 beforeEach에서 채운다. */
export const env = { dir: "", port: 0, url: "" };
let server: ChildProcess | undefined;
/** 시험 표식을 단 사본으로 서버를 띄울 때의 실행 파일·저장소·환경 변수. null이면 dist의 빌드를 그대로 쓴다. */
let trial: { binary: string; data: string; env: Record<string, string> } | null = null;

/**
 * useRelayServer에 넘기면 시험 환경(스테이징)의 실행 파일과 저장소로 서버를 띄운다. 전용 실행기가 만드는 자리와 같은 모양이다.
 * 운영 홈 노릇을 하는 빈 폴더를 함께 만들어, 시험 서버가 그 폴더를 건드렸는지 볼 수 있다.
 */
export async function trialInstall(): Promise<() => Promise<void>> {
  const stage = path.join(env.dir, "stage"), cli = path.join(stage, "releases", "c-trial", "cli"), data = path.join(stage, "data", "gen-1"), home = path.join(stage, "home"), everyday = path.join(env.dir, "everyday");
  for (const folder of [cli, data, home, path.join(everyday, ".relay"), path.join(stage, "files")]) mkdirSync(folder, { recursive: true });
  const file = path.join(cli, path.basename(binary));
  copyFileSync(binary, file);
  const mark = { schemaVersion: 1, environment: "staging", id: "trial-one" };
  writeFileSync(path.join(cli, "relay-environment.json"), JSON.stringify({ ...mark, root: stage, candidate: "c-trial", production: { home: everyday, local: path.join(everyday, "AppData", "Local") }, avoid: [] }));
  writeFileSync(path.join(data, "relay-environment.json"), JSON.stringify({ ...mark, generation: "gen-1" }));
  trial = { binary: file, data, env: { RELAY_USER_HOME: home } };
  return async () => { trial = null; };
}

export function cli(args: string[]) {
  const result = spawnSync(binary, [...args, "--data-dir", env.dir, "--json"], { cwd: env.dir, encoding: "utf8", timeout: 10000, env: spawnEnv });
  if (result.status !== 0) throw new Error(`CLI failed: ${result.stderr} ${result.error ?? ""}`);
  return JSON.parse(result.stdout);
}

export function record(id: string, name: string, provider = "openai", agent = "codex", summary = "첫 기록") {
  return cli(["record", "--provider", provider, "--agent", agent, "--session-id", id, "--session-name", name, "--cwd", env.dir, "--summary", summary]);
}

/** What a host session hook sends on stdin, through the same binary the hosts call. */
export function hook(alias: string, payload: Record<string, unknown>, end = false) {
  const result = spawnSync(binary, ["hook", alias, ...(end ? ["--end"] : []), "--data-dir", env.dir],
    { cwd: env.dir, encoding: "utf8", timeout: 10000, env: spawnEnv, input: JSON.stringify(payload) });
  if (result.status !== 0) throw new Error(`hook failed: ${result.stderr} ${result.error ?? ""}`);
  const output = JSON.parse(result.stdout);
  if (end || alias === "grok") expect(output).toEqual({});
  else {
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(output.hookSpecificOutput.additionalContext).toContain("relay-session");
  }
}

/** 다음에 써 볼 포트. 워커마다 구간이 다르다. OS에 맡기면 놓아준 포트를 함께 도는 시험의 서버가 먼저 잡아 남의 서버에 말을 걸 수 있고,
 *  fetch와 Chromium이 막는 포트(WHATWG fetch의 bad port)도 나온다. 이 구간은 OS가 내주는 범위와 막힌 포트를 모두 피한다. */
const PORT_SPAN = 1000;
const firstPort = 20000 + (Number(process.env.TEST_PARALLEL_INDEX) || 0) % 20 * PORT_SPAN;
let portStep = Math.floor(Math.random() * PORT_SPAN);

/** 비어 있는 포트 하나. */
export async function freePort(): Promise<number> {
  for (let tries = 0; tries < PORT_SPAN; tries += 1) {
    const port = firstPort + portStep++ % PORT_SPAN;
    const reservation = net.createServer();
    const free = await new Promise<boolean>(resolve => { reservation.once("error", () => resolve(false)); reservation.listen(port, "127.0.0.1", () => resolve(true)); });
    if (!free) continue;
    await new Promise<void>(resolve => reservation.close(() => resolve()));
    return port;
  }
  throw new Error(`${firstPort}~${firstPort + PORT_SPAN - 1}에 빈 포트가 없습니다`);
}

/** 서버를 띄우고 health가 200이 될 때까지 wait밀리초 기다린다. 그 안에 뜨지 않으면 false. */
async function start(wait: number): Promise<boolean> {
  const child = spawn(trial?.binary ?? binary, ["web", "--data-dir", trial?.data ?? env.dir, "--port", String(env.port)], { cwd: env.dir, windowsHide: true, stdio: "pipe", env: { ...spawnEnv, ...trial?.env } });
  server = child;
  let logs = ""; child.stderr?.on("data", chunk => { logs += chunk; });
  for (const deadline = Date.now() + wait; Date.now() < deadline;) {
    if (child.exitCode !== null) throw new Error(`Server exited: ${logs}`);
    try { if ((await fetch(`${env.url}/api/v1/health`, { signal: AbortSignal.timeout(2000) })).status === 200) return true; } catch { /* 아직 뜨지 않았다. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

export async function launch() {
  // 갓 빌드한 exe는 백신 검사나 PC 부하로 처음 뜨는 데 몇 초 더 걸릴 수 있어 넉넉히 기다린다(평소에는 0.2초 안에 뜬다).
  if (await start(12000)) return;
  // 드물게 프로세스는 살아 있는데 응답이 없었다(전체 검증 한 번에 한 건꼴, 매번 다른 테스트). 알아낸 원인은 fetch가 막는 포트였고 이제 freePort가 피한다.
  // 다른 까닭으로 응답이 없을 때를 위해 한 번은 닫고 다시 띄운다.
  await stop();
  if (await start(20000)) return;
  await stop();
  throw new Error(`Server did not answer /api/v1/health on ${env.url} after two starts`);
}

export async function stop() {
  const child = server; server = undefined;
  if (!child || child.exitCode !== null) return;
  const done = new Promise<void>(resolve => child.once("exit", () => resolve()));
  child.kill("SIGTERM"); await done;
}

/** 서버가 다른 화면 빌드로 바뀐 것처럼 답하게 한다. approved면 사용자가 이 기기에서 공개된 파일로 업데이트한 것이다. */
export async function fakeBuild(page: Page) {
  const state = { build: null as string | null, approved: true };
  await page.route("**/api/v1/health", async (route) => {
    const response = await route.fetch(), body = await response.json();
    await route.fulfill({ response, json: state.build ? { ...body, build: state.build } : body });
  });
  await page.route("**/api/v1/update", async (route) => {
    const response = await route.fetch(), body = await response.json();
    await route.fulfill({ response, json: state.build && body.server ? { ...body, server: { build: state.build, approved: state.approved } } : body });
  });
  return state;
}

/** 화면을 눈으로 볼 때만 찍는다: RELAY_SHOTS=<폴더>. 평소에는 찍지 않고 기다리지도 않는다. */
export async function shot(target: Page | Locator, name: string, options: { clip?: { x: number; y: number; width: number; height: number }; fullPage?: boolean } = {}) {
  const folder = process.env.RELAY_SHOTS;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await ("page" in target ? target.page() : target).waitForTimeout(350);
  await target.screenshot({ path: path.join(folder, `${name}.png`), ...options });
}

export async function ready(page: Page) {
  await page.goto(env.url);
  await expect(page.locator("#connection-state")).toContainText("연결됨");
}

// 화면 테스트는 파일마다 다른 프로세스에서 함께 돈다(playwright.config.ts의 workers). 저장소·포트·서버는 테스트마다 따로지만
// 클립보드는 PC에 하나뿐이라 그대로 두면 서로의 복사가 섞인다. 그래서 화면의 글 복사(writeText·readText)는 테스트마다 따로 둔
// 메모리 클립보드로 돌리고, 진짜 클립보드가 있어야 하는 테스트(그림을 넣고 Ctrl+V)만 realClipboard로 차례를 지켜 쓴다.
const CLIPBOARD_LOCK = path.join(tmpdir(), "relay-test-clipboard.lock");
let holdsClipboard = false;
let realMode = false;

/** 이 테스트의 모든 창에 메모리 클립보드를 건다. 창을 열기 전에 부른다. */
async function fakeClipboard(context: BrowserContext) {
  let memory = "";
  realMode = false;
  await context.exposeFunction("__relayClipboard", (action: string, value?: string) => {
    if (action === "real") return realMode ? "1" : "";
    if (action === "set") memory = String(value ?? "");
    return memory;
  });
  await context.addInitScript(() => {
    const real = navigator.clipboard;
    if (!real) return;
    const bridge = (action: string, value?: string) => (window as unknown as { __relayClipboard(action: string, value?: string): Promise<string> }).__relayClipboard(action, value);
    const fake = {
      writeText: async (value: string) => { if (await bridge("real")) return real.writeText(value); await bridge("set", String(value)); },
      readText: async () => (await bridge("real") ? real.readText() : bridge("get")),
      write: (items: ClipboardItems) => real.write(items),
      read: () => real.read(),
    };
    Object.defineProperty(navigator, "clipboard", { configurable: true, get: () => fake });
  });
}

/** 클립보드 읽기·쓰기를 허용한다. 글 복사는 메모리 클립보드로 가므로 다른 테스트와 겹치지 않는다. */
export async function grantClipboard(context: BrowserContext) {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: env.url });
}

/** PC의 진짜 클립보드를 쓴다(그림 붙여 넣기). 다른 테스트가 쓰는 중이면 끝나기를 기다리고, 기다린 만큼 이 테스트의 제한 시간을 늘린다. */
export async function realClipboard(context: BrowserContext) {
  const started = Date.now();
  while (!holdsClipboard) {
    try {
      mkdirSync(CLIPBOARD_LOCK);
      writeFileSync(path.join(CLIPBOARD_LOCK, "pid"), String(process.pid));
      holdsClipboard = true;
    } catch {
      // 죽은 프로세스가 남긴 잠금은 걷는다. pid를 아직 쓰지 못한 잠금은 방금 만든 것이라 잠깐 기다린다.
      let owner = 0, age = 0;
      try { owner = Number(readFileSync(path.join(CLIPBOARD_LOCK, "pid"), "utf8")); } catch { /* 아직 쓰는 중이다. */ }
      try { age = Date.now() - statSync(CLIPBOARD_LOCK).mtimeMs; } catch { continue; }
      let alive = owner > 0 || age < 5000;
      if (owner > 0) try { process.kill(owner, 0); } catch (error) { alive = (error as NodeJS.ErrnoException).code !== "ESRCH"; }
      if (!alive || age > 180_000) { rmSync(CLIPBOARD_LOCK, { recursive: true, force: true }); continue; }
      if (Date.now() - started > 150_000) throw new Error("다른 테스트가 클립보드를 놓지 않습니다.");
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  const waited = Date.now() - started;
  if (waited > 500) test.setTimeout(test.info().timeout + waited);
  realMode = true;
  await grantClipboard(context);
}

function releaseClipboard() {
  realMode = false;
  if (!holdsClipboard) return;
  holdsClipboard = false;
  rmSync(CLIPBOARD_LOCK, { recursive: true, force: true });
}

/** 채팅 입력칸에 적힌 글. 입력칸은 줄마다 문단 하나라, 줄바꿈으로 이으면 봇에게 보낼 원문이다. */
export const typedText = (input: Locator) => input.evaluate((element) => Array.from(element.children, (line) => line.textContent ?? "").join("\n"));
export const expectTyped = (input: Locator, text: string) => expect.poll(() => typedText(input)).toBe(text);

export async function clipboardText(page: Page) {
  // Windows' native clipboard converts LF to CRLF; compare text using LF on every OS.
  return (await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n");
}

/**
 * 채팅과 저장소를 PostgreSQL에 두는 PC로 준비한다. 데이터 서비스는 메모리 PGlite를 쓰는 진짜 server/dist다(tests/support/hosted.ts와 같은 구성).
 * useRelayServer에 넘기면 Relay를 띄우기 전에 불리고, 돌려준 함수는 테스트가 끝난 뒤에 불린다.
 */
export async function hostedStorage(): Promise<() => Promise<void>> {
  const servicePort = await freePort();
  const { revision } = JSON.parse(spawnSync(binary, ["version", "--json"], { encoding: "utf8", timeout: 10000, env: spawnEnv }).stdout) as { revision: string | null };
  const service = spawn("node", [path.join(root, "tests", "support", "remote-server.mjs"), env.dir, String(servicePort), "local", (revision ?? "").slice(0, 12)], { cwd: root, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let errors = "";
  service.stderr!.on("data", chunk => { errors += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    service.stdout!.on("data", chunk => { if (String(chunk).includes("ready")) resolve(); });
    service.on("exit", () => reject(new Error(`데이터 서비스가 뜨지 않았습니다: ${errors}`)));
  });
  const { token, port, deviceId, backendId } = JSON.parse(readFileSync(path.join(env.dir, "fixture.json"), "utf8"));
  mkdirSync(path.join(env.dir, "local"), { recursive: true });
  writeFileSync(path.join(env.dir, "local", "service.json"), JSON.stringify({ schemaVersion: 1, port, token, deviceId, deviceName: "시험 PC", backendId, runtime: "existing" }));
  writeFileSync(path.join(env.dir, "config.json"), JSON.stringify({ schemaVersion: 2, webPort: env.port, mode: "local", storage: { profileVersion: 1, general: "pc-postgres", chat: "pc-postgres", storeId: "store_test", epoch: 1, localRuntime: "existing" } }));
  return async () => {
    if (service.exitCode !== null) return;
    const done = new Promise<void>(resolve => service.once("exit", () => resolve()));
    service.stdin!.end();
    await Promise.race([done, new Promise(resolve => setTimeout(resolve, 5000))]);
    service.kill();
  };
}

/** 채팅 왼쪽 패널은 처음에 접혀 있다. 목록을 누르는 시험은 펼쳐 둔 채 시작한다(접고 펼치기는 tests/chat-panel.spec.ts가 본다). */
export const chatPanel = { /** 처음 쓰는 것처럼 접힌 채로 둔다 */ untouched: false };
export const keepChatPanel = (target: BrowserContext | Page) => target.addInitScript(() => { try { if (!localStorage.getItem("relay-chat-panel-v1")) localStorage.setItem("relay-chat-panel-v1", "open"); } catch { /* 저장소가 없는 문서 */ } });

/** 폭을 줄여도 바탕화면 화면을 쓴다(설정 → 보기 방식 → 데스크톱). 좁은 창의 배치를 보는 시험이 모바일 화면으로 바뀌지 않게 한다. 모바일 화면은 휴대폰 문맥(tests/mobile-helpers.ts의 phone)에서 본다. */
export async function keepDesktop(target: BrowserContext | Page) {
  await target.addInitScript(() => { try { if (!localStorage.getItem("relay-view")) localStorage.setItem("relay-view", "desktop"); } catch { /* 저장소가 없는 문서(빈 창 등)는 건너뛴다. */ } });
}

/** 각 테스트 앞뒤로 빈 저장소와 로컬 서버를 준비하고 정리한다. prepare는 저장소 폴더가 생긴 뒤, 서버를 띄우기 전에 불린다. */
export function useRelayServer(prepare?: () => Promise<() => Promise<void>>) {
  let close: (() => Promise<void>) | undefined;
  test.beforeEach(async ({ context, isMobile }) => {
    await fakeClipboard(context);
    if (!isMobile) { await keepDesktop(context); if (!chatPanel.untouched) await keepChatPanel(context); }
    env.dir = mkdtempSync(path.join(tmpdir(), "relay-browser-"));
    env.port = await freePort();
    env.url = `http://127.0.0.1:${env.port}`;
    close = await prepare?.();
    await launch();
  });
  test.afterEach(async ({ context }) => {
    releaseClipboard();
    // 화면이 막 보낸 요청이 route.fetch로 답을 기다리는 중일 수 있다. 서버부터 내리면 그 요청이 끊겨 이 시험이나 같은 작업자의 다음 시험이 까닭 없이 실패한다.
    await Promise.all([context, ...context.pages()].map((target) => target.unrouteAll({ behavior: "ignoreErrors" })));
    await stop();
    await close?.();
    close = undefined;
    const target = realpathSync(env.dir);
    if (path.dirname(target).toLowerCase() !== realpathSync(tmpdir()).toLowerCase() || !path.basename(target).startsWith("relay-browser-")) throw new Error("Unsafe cleanup");
    rmSync(target, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 });
  });
}
