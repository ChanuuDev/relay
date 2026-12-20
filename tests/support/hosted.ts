import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { stopServer } from "../../src/web/control";
import { cleanup, root, temporary } from "../helpers";

/*
 * 채팅을 PostgreSQL에 두는 PC 한 대. 저장소는 메모리 PGlite를 쓰는 진짜 데이터 서비스(server/dist)이고, 에이전트 CLI만 가짜다(tests/fixtures/native-bot).
 * 보낸 말에 #slow·#denied·#crash·#ask·#more가 있으면 가짜 Claude가 그 장면을 흉내 낸다.
 */
const fake = (file: string) => JSON.stringify([path.join(root, "tests", "fixtures", "native-bot", file)]);
export const FAKE_AGENTS: Record<string, string> = {
  RELAY_CLAUDE_CLI: process.execPath, RELAY_CLAUDE_CLI_ARGS: fake("fake-agent.ts"),
  RELAY_CODEX_CLI: process.execPath, RELAY_CODEX_CLI_ARGS: fake("fake-engines.ts"),
  RELAY_ANTIGRAVITY_CLI: process.execPath, RELAY_ANTIGRAVITY_CLI_ARGS: fake("fake-engines.ts"),
  RELAY_GROK_CLI: process.execPath, RELAY_GROK_CLI_ARGS: fake("fake-engines.ts"),
  FAKE_AGENT_DELAY: "40", RELAY_NO_AGENT_USAGE: "1", RELAY_AGENT_ACCOUNT: "시험 계정", RELAY_ALLOW_HTTP: "1",
};

type Service = { url: string; token: string; port: number; deviceId: string; backendId: string };

/** 비어 있는 포트 하나. fetch는 10080 이하의 몇 포트를 막으므로(WHATWG fetch의 bad port) 그보다 위에서 고른다. */
const freePort = () => {
  for (let tries = 0; tries < 2_000; tries += 1) {
    const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }), { port } = listener;
    listener.stop(true);
    if (port > 10_080) return port;
    // OS가 낮은 구간을 차례로 내주는 PC에서는 높은 구간에서 직접 찾는다.
    const picked = 20_000 + Math.floor(Math.random() * 20_000);
    try { Bun.listen({ hostname: "127.0.0.1", port: picked, socket: { data() {} } }).stop(true); return picked; } catch { /* 쓰는 중이면 다시 고른다 */ }
  }
  throw new Error("빈 포트를 찾지 못했습니다.");
};

/** 메모리 DB를 쓰는 진짜 데이터 서비스. local은 이 PC의 것, device는 기기를 등록해 둔 중앙 서버다. */
export async function startService(directory: string, kind: "local" | "device"): Promise<{ service: Service; stop(): Promise<void> }> {
  mkdirSync(directory, { recursive: true });
  const child = spawn("node", [path.join(root, "tests", "support", "remote-server.mjs"), directory, String(freePort()), kind], { cwd: root, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let errors = "";
  child.stderr!.on("data", (chunk) => { errors += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.on("data", (chunk) => { if (String(chunk).includes("ready")) resolve(); });
    child.on("exit", () => reject(new Error(`데이터 서비스가 뜨지 않았습니다: ${errors}`)));
  });
  return {
    service: JSON.parse(readFileSync(path.join(directory, "fixture.json"), "utf8")) as Service,
    async stop() { if (child.exitCode !== null) return; const done = new Promise<void>((resolve) => child.once("exit", () => resolve())); child.stdin!.end(); await Promise.race([done, Bun.sleep(5_000)]); child.kill(); },
  };
}

export class HostedPc {
  readonly dir = temporary();
  readonly port = freePort();
  /** 지금 채팅이 있는 데이터 서비스. legacy면 준비만 해 둔 이 PC의 것이다. */
  service!: Service;
  /** legacy일 때 함께 띄우는 중앙 서버. */
  central!: Service;
  private services: { stop(): Promise<void> }[] = [];
  private web: ChildProcess | null = null;

  /** local: 이 PC의 데이터 서비스. central: 중앙 서버(파일 경로를 보내지 않는다). legacy: 아직 relay.db를 쓰고, 옮겨 갈 두 곳은 준비돼 있다. */
  /** native: `config.json`의 `bots.native`에 적을 설정. */
  constructor(readonly place: "local" | "central" | "legacy" = "local", private readonly native?: Record<string, unknown>, private readonly fakeUsage = false) {}

  async open(shared?: HostedPc) {
    const run = async (directory: string, kind: "local" | "device") => { const started = await startService(directory, kind); this.services.push(started); return started.service; };
    if (shared) {
      const { data } = await shared.direct("/api/v1/devices/register", { name: "두 번째 PC", platform: "win32" });
      this.service = { ...shared.service, deviceId: data.device.id };
    } else this.service = await run(this.dir, this.place === "central" ? "device" : "local");
    if (this.place === "legacy") this.central = await run(path.join(this.dir, "central"), "device");
    const { url, token, port, deviceId, backendId } = this.service, here = this.place !== "central";
    const where = here ? "pc-postgres" : "central-postgres";
    mkdirSync(path.join(this.dir, "local"), { recursive: true });
    if (here) writeFileSync(path.join(this.dir, "local", "service.json"), JSON.stringify({ schemaVersion: 1, port, token, deviceId, deviceName: "시험 PC", backendId, runtime: "existing" }));
    writeFileSync(path.join(this.dir, "config.json"), JSON.stringify({
      schemaVersion: 2, webPort: this.port, mode: here ? "local" : "remote", ...(here ? {} : { remote: { url, token, deviceId, deviceName: "시험 PC" } }),
      ...(this.place === "legacy" ? {} : { storage: { profileVersion: 1, general: where, chat: where, storeId: "store_test", epoch: 1, ...(here ? { localRuntime: "existing" } : {}) } }),
      ...(this.native ? { bots: { native: this.native } } : {}),
    }));
    await this.start();
    return this;
  }

  /** 진짜와 같이 `relay web`을 따로 띄운다(봇의 지킴이는 이 프로그램을 다시 부른다). */
  async start() {
    const web = spawn(process.execPath, ["run", path.join(root, "src", "index.ts"), "web", "--data-dir", this.dir, "--port", String(this.port)], { cwd: root, stdio: ["ignore", "ignore", "pipe"], windowsHide: true, env: { ...process.env, ...FAKE_AGENTS, ...(this.fakeUsage ? { RELAY_NO_AGENT_USAGE: "0" } : {}), RELAY_USER_HOME: path.join(this.dir, "home"), RELAY_SKIP_HOOK_INSTALL: "1" } });
    this.web = web;
    let errors = "";
    web.stderr!.on("data", (chunk) => { errors += String(chunk); });
    await until(async () => { if (web.exitCode !== null) throw new Error(`relay web이 끝났습니다: ${errors}`); try { return (await fetch(`http://127.0.0.1:${this.port}/api/v1/health`, { signal: AbortSignal.timeout(2_000) })).status; } catch { return 0; } }, (status) => status === 200, "relay web이 뜨기", 30_000);
  }
  /** 갑자기 꺼진 것과 같다. 도는 봇은 지킴이가 계속 돌린다. */
  async stop() {
    const web = this.web; this.web = null;
    if (!web || web.exitCode !== null) return;
    const done = new Promise<void>((resolve) => web.once("exit", () => resolve()));
    web.kill(); await done;
  }

  async close() {
    await this.stop();
    // 저장 위치를 바꾸는 명령이 다시 켠 서버는 이 시험의 자식이 아니다.
    await stopServer(`http://127.0.0.1:${this.port}`, this.port).catch(() => null);
    for (const service of this.services.splice(0)) await service.stop();
    cleanup(this.dir);
  }

  /** 화면이 부르듯 이 PC의 Relay에 묻는다. */
  async call<T = any>(route: string, body?: unknown): Promise<T> {
    const { status, data } = await this.raw<T>(route, body);
    if (status >= 400) throw new Error(`${route} ${status}: ${JSON.stringify(data)}`);
    return data;
  }
  async raw<T = any>(route: string, body?: unknown): Promise<{ status: number; data: T }> {
    const origin = `http://127.0.0.1:${this.port}`;
    const response = await fetch(`${origin}${route}`, body === undefined ? {} : { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() as T };
  }
  /** 이 PC의 터미널에서 부른 relay. 실패해도 던지지 않고 종료 코드와 함께 돌려준다. */
  async run(args: string[], env: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string; data: any }> {
    const child = Bun.spawn([process.execPath, path.join(root, "src", "index.ts"), ...args, "--data-dir", this.dir, "--json"], { cwd: this.dir, stdout: "pipe", stderr: "pipe", windowsHide: true, env: { ...process.env, ...FAKE_AGENTS, RELAY_USER_HOME: path.join(this.dir, "home"), RELAY_BOT_ID: "", RELAY_SKIP_HOOK_INSTALL: "1", ...env } });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const line = (stdout.trim() || stderr.trim().split("\n").at(-1)) ?? "";
    let data: unknown = null;
    try { data = JSON.parse(line); } catch { /* 글로만 답한 명령 */ }
    return { code, stdout, stderr, data };
  }
  async cli(args: string[], env: Record<string, string> = {}) {
    const result = await this.run(args, env);
    if (result.code !== 0) throw new Error(`relay ${args.join(" ")}: ${result.stderr || result.stdout}`);
    return result;
  }
  /** 저장소에 바로 묻는다(다른 PC나 브라우저 모드의 화면). */
  async direct<T = any>(route: string, body?: unknown): Promise<{ status: number; data: T }> {
    const { url, token } = this.service;
    const response = await fetch(`${url}${route}`, { method: body === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() as T };
  }
}

/** 조건이 맞을 때까지 되풀이해 본다. */
export async function until<T>(read: () => Promise<T> | T, done: (value: T) => boolean, what: string, limit = 20_000): Promise<T> {
  for (const deadline = Date.now() + limit; ;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`${what}: 시간 안에 되지 않았습니다. 마지막 값: ${JSON.stringify(value)?.slice(0, 2_000)}`);
    await Bun.sleep(40);
  }
}
