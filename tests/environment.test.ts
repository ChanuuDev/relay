import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { testRemoteConnection } from "@relay/core";
import { checkDataDirectory, checkHomeWrite, checkPort, checkServe, environment, forgetEnvironment, MARK_FILE, productionPorts } from "../src/environment";
import { loadConfig, type Config } from "../src/config";
import { RemoteClient } from "../src/remote/client";
import { ensureLocal, serveLocal, setupLocal } from "../src/storage/local-runtime";
import { assets, pageFor } from "../src/web/assets";
import { freePort, startDetached, stopServer } from "../src/web/control";
import { cleanup, root, temporary } from "./helpers";

/* 이 PC에서 쓰는 진짜 운영 자료 대신 임시 홈을 준다. 시험은 어느 경우에도 사용자의 ~/.relay를 열지 않는다. */
let dir: string, home: string, stage: string, data: string;
const saved = { ...process.env };
const NAMES = ["USERPROFILE", "HOME", "LOCALAPPDATA", "RELAY_TEST_INSTALL_MARK", "RELAY_USER_HOME", "RELAY_SKIP_HOOK_INSTALL", "RELAY_DATA_DIR"];
beforeEach(() => {
  dir = temporary(); home = path.join(dir, "home"); stage = path.join(dir, "stage"); data = path.join(stage, "data", "gen-1");
  for (const folder of [path.join(home, ".relay"), path.join(home, ".local", "bin"), path.join(home, "local"), data, path.join(stage, "home")]) mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(home, ".local", "bin", process.platform === "win32" ? "relay.exe" : "relay"), "installed");
  for (const name of NAMES) delete process.env[name];
  Object.assign(process.env, { USERPROFILE: home, HOME: home, LOCALAPPDATA: path.join(home, "local") });
  forgetEnvironment();
});
afterEach(() => {
  for (const name of NAMES) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
  forgetEnvironment(); cleanup(dir);
});
const installMark = (change: Record<string, unknown> = {}) => {
  const file = path.join(dir, "mark.json");
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, environment: "staging", id: "trial-one", root: stage, candidate: "c-2.12.0-000000000000-1", production: { home, local: path.join(home, "local") }, avoid: [], ...change }));
  Object.assign(process.env, { RELAY_TEST_INSTALL_MARK: file, RELAY_USER_HOME: path.join(stage, "home"), RELAY_SKIP_HOOK_INSTALL: "1" });
  forgetEnvironment();
};
const dataMark = (folder = data, change: Record<string, unknown> = {}) => writeFileSync(path.join(folder, MARK_FILE), JSON.stringify({ schemaVersion: 1, environment: "staging", id: "trial-one", generation: "gen-1", ...change }));

test("개발 중인 빌드는 설치해 쓰는 운영 자료와 도구 설정을 건드리지 못한다", () => {
  expect(environment().kind).toBe("build");
  expect(() => loadConfig()).toThrow("설치해 쓰는 Relay의 자료");
  expect(() => loadConfig(path.join(home, ".relay"))).toThrow("설치해 쓰는 Relay의 자료");
  expect(readdirSync(path.join(home, ".relay"))).toEqual([]);
  expect(loadConfig(path.join(dir, "elsewhere")).dataDirectory).toContain("elsewhere");
  expect(() => checkHomeWrite(path.join(home, ".claude"))).toThrow("훅과 스킬");
  expect(() => checkHomeWrite(home)).toThrow("훅과 스킬");
  expect(() => checkHomeWrite(path.join(dir, "other-home"))).not.toThrow();
});

test("시험 환경은 표식이 맞는 시험 저장소만 연다", () => {
  installMark(); dataMark();
  expect(loadConfig(data, "17474").staging).toMatchObject({ generation: "gen-1" });
  expect(() => loadConfig()).toThrow("전용 실행기");
  expect(() => loadConfig(path.join(home, ".relay"))).toThrow("시험 자리 밖");
  const bare = path.join(stage, "data", "gen-2"); mkdirSync(bare);
  expect(() => loadConfig(bare)).toThrow("표식이 없습니다");
  dataMark(bare, { id: "trial-two" });
  expect(() => loadConfig(bare)).toThrow("다른 시험 환경");
  writeFileSync(path.join(bare, MARK_FILE), "{");
  expect(() => loadConfig(bare)).toThrow("표식이 깨졌습니다");
  // 막힌 시도는 폴더에 아무것도 만들지 않는다.
  expect(readdirSync(path.join(home, ".relay"))).toEqual([]);
  expect(existsSync(path.join(bare, "relay.db"))).toBe(false);
});

test("시험 환경은 운영 포트·평소 홈·겹치는 자리를 쓰지 않는다", () => {
  installMark(); dataMark();
  writeFileSync(path.join(home, ".relay", "config.json"), JSON.stringify({ schemaVersion: 2, webPort: 18080 }));
  for (const port of [7474, 7475, 18080]) expect(() => checkPort(port)).toThrow("운영 Relay가 쓰는 포트");
  expect(() => checkPort(17474)).not.toThrow();
  expect(() => loadConfig(data, "7474")).toThrow("운영 Relay가 쓰는 포트");
  expect(() => checkHomeWrite(path.join(home, ".claude"))).toThrow("시험 환경은 평소 쓰는");
  expect(() => checkHomeWrite(path.join(stage, "home", ".claude"))).not.toThrow();
  process.env.RELAY_USER_HOME = home;
  expect(() => checkDataDirectory(data, true)).toThrow("홈 폴더가 시험 자리 밖");
  delete process.env.RELAY_USER_HOME;
  expect(() => checkDataDirectory(data, true)).toThrow("RELAY_USER_HOME");
  installMark({ root: path.join(home, ".relay", "stage") });
  expect(() => checkDataDirectory(data, true)).toThrow("운영 설치나 운영 자료와 겹칩니다");
  installMark({ avoid: [dir] });
  expect(() => checkDataDirectory(data, true)).toThrow("겹칩니다");
});

test.skipIf(process.platform !== "win32")("시험 저장소로 가는 길에 정션이 있으면 열지 않는다", () => {
  installMark();
  dataMark(path.join(home, ".relay"));
  const linked = path.join(stage, "data", "link");
  symlinkSync(path.join(home, ".relay"), linked, "junction");
  expect(() => checkDataDirectory(linked, true)).toThrow("시험 자리 밖");
});

test("운영 쪽은 시험 저장소를 열지 않고, 모르는 표식은 운영으로 여기지 않는다", () => {
  dataMark();
  expect(() => loadConfig(data)).toThrow("시험 환경의 저장소");
  for (const bad of [{ environment: "production" }, { schemaVersion: 2 }, { root: "relative" }, { id: "" }, { avoid: "x" }]) {
    installMark(bad);
    expect(() => loadConfig(data)).toThrow("환경 표식");
  }
  writeFileSync(process.env.RELAY_TEST_INSTALL_MARK!, "{"); forgetEnvironment();
  expect(() => environment()).toThrow("표식이 깨졌습니다");
});

test("명령으로 불러도 같은 까닭으로 멈추고 종료 코드로 알린다", () => {
  const run = (...args: string[]) => {
    const env: Record<string, string | undefined> = { ...process.env };
    const result = Bun.spawnSync([process.execPath, path.join(root, "src/index.ts"), ...args, "--json"], { cwd: dir, env, stdout: "pipe", stderr: "pipe", windowsHide: true });
    return { code: result.exitCode, error: result.stderr.toString() };
  };
  const refused = run("list");
  expect(refused.code).toBe(2);
  expect(refused.error).toContain("ENVIRONMENT_MISMATCH");
  expect(run("install-hooks").error).toContain("ENVIRONMENT_MISMATCH");
  expect(existsSync(path.join(home, ".claude"))).toBe(false);
  expect(readdirSync(path.join(home, ".relay"))).toEqual([]);
}, 30000);

/** 운영 자리에서 도는 척하는 서버. 무엇을 받았는지 적어 두고, 끄려고 하면 이 시험이 띄운 잠자는 프로세스가 죽는다. */
function fakeServer(headers: (pid: number) => Record<string, string>, health: Record<string, unknown> = {}) {
  const sleeper = Bun.spawn([process.execPath, "-e", "await Bun.sleep(60000)"], { stdout: "ignore", stderr: "ignore", windowsHide: true });
  const seen: { path: string; authorization: string | null }[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    seen.push({ path: new URL(request.url).pathname, authorization: request.headers.get("authorization") });
    return Response.json({ schemaVersion: 1, status: "ok", kind: "relay-remote", apiVersion: 1, time: new Date().toISOString(), ...health }, { headers: headers(sleeper.pid) });
  } });
  return { url: `http://127.0.0.1:${server.port}`, port: server.port!, seen, alive: () => sleeper.exitCode === null && sleeper.signalCode === null, stop: () => { server.stop(true); sleeper.kill(); } };
}
const refusal = async (action: () => Promise<unknown>) => { try { await action(); return "허용"; } catch (error) { return (error as { code?: string }).code; } };

test("시험과 개발 빌드는 운영 서버를, 운영은 시험 서버를 끄거나 이어받지 않는다", async () => {
  // 환경을 알리지 않는 서버는 지금 쓰는 운영 버전이다.
  const production = fakeServer((pid) => ({ "Relay-Pid": String(pid) }));
  const other = fakeServer((pid) => ({ "Relay-Pid": String(pid), "Relay-Environment": "staging:trial-two" }));
  try {
    for (const prepare of [() => forgetEnvironment(), () => { installMark(); dataMark(); }]) {
      prepare();
      for (const server of [production, other]) {
        expect(await refusal(() => stopServer(server.url, server.port))).toBe("ENVIRONMENT_MISMATCH");
        expect(await refusal(() => startDetached(server.url, ["web"]))).toBe("ENVIRONMENT_MISMATCH");
      }
    }
    expect(production.alive() && other.alive()).toBe(true);
    expect([...production.seen, ...other.seen].every((item) => item.path === "/api/v1/health")).toBe(true);
  } finally { production.stop(); other.stop(); }
}, 30_000);

test("응답이 알려 준 프로세스가 그 서버가 아니면 종료하지 않는다", async () => {
  // 다른 PC로 이어진 주소이거나 그사이 번호가 다른 프로그램에 넘어간 경우다.
  const stale = fakeServer((pid) => ({ "Relay-Pid": String(pid), "Relay-Environment": "build", "Relay-Started": String(Date.now() - 3_600_000) }));
  const gone = fakeServer(() => ({ "Relay-Pid": "4294967292", "Relay-Environment": "build", "Relay-Started": String(Date.now()) }));
  try {
    if (process.platform === "win32") for (const server of [stale, gone]) expect(await refusal(() => stopServer(server.url, server.port))).toBe("SERVER_FOREIGN");
    expect(stale.alive()).toBe(true);
  } finally { stale.stop(); gone.stop(); }
}, 30_000);

test("개발 중인 빌드는 설치해 쓰는 Relay의 포트를 먼저 차지하지 않고, 이 PC의 포트 예약도 바꾸지 않는다", async () => {
  writeFileSync(path.join(home, ".relay", "config.json"), JSON.stringify({ webPort: 18080 }));
  mkdirSync(path.join(home, ".relay", "local")); writeFileSync(path.join(home, ".relay", "local", "service.json"), JSON.stringify({ port: 18090, token: "비밀" }));
  mkdirSync(path.join(home, ".relay", "postgres", "data"), { recursive: true }); writeFileSync(path.join(home, ".relay", "postgres", "data", "postgresql.auto.conf"), "listen_addresses = '127.0.0.1'\nport = 18091\n");
  expect(productionPorts()).toEqual([7474, 7475, 7476, 18080, 18090, 18091]);
  for (const port of [7474, 18080, 18090, 18091]) expect(() => checkServe(port)).toThrow("설치해 쓰는 Relay의 자리");
  expect(await refusal(() => startDetached("http://127.0.0.1:18080", ["web"]))).toBe("ENVIRONMENT_MISMATCH");
  expect(() => freePort(18080)).toThrow("설치해 쓰는 Relay에서만");
  expect(() => checkServe(17474)).not.toThrow();
});

test("시험 환경은 시험 서버인지 먼저 묻고, 아니면 로그인 정보를 보내지 않는다", async () => {
  const token = "t".repeat(32);
  const who = { user: { name: "시험" }, token: { name: "시험" } }, production = fakeServer(() => ({}), who), staging = fakeServer(() => ({}), { environment: "staging", ...who });
  try {
    installMark(); dataMark();
    const ask = (url: string) => new RemoteClient({ dataDirectory: data } as Config, 3_000, { url, token }).json("/api/v1/notes");
    expect(await refusal(() => ask(production.url))).toBe("ENVIRONMENT_MISMATCH");
    await ask(staging.url); await ask(staging.url);
    const login = (url: string, environment: "production" | "staging") => testRemoteConnection({ url, token, deviceName: "시험", register: false }, { allowHttp: true, environment });
    expect((await login(production.url, "staging")).steps.at(-1)).toMatchObject({ id: "identity", state: "fail" });
    expect((await login(staging.url, "staging")).ok).toBe(true);
    // 반대로, 평소 쓰는 Relay를 시험 서버에 등록하지 않는다.
    const before = staging.seen.length;
    expect((await login(staging.url, "production")).steps.at(-1)).toMatchObject({ id: "identity", state: "fail" });
    expect(staging.seen.slice(before)).toEqual([{ path: "/api/v1/health", authorization: null }]);
    expect((await login(production.url, "production")).ok).toBe(true);
    expect(production.seen.filter((item) => item.authorization).length).toBe(1);
    // 확인은 주소마다 한 번이고, 로그인 정보는 확인한 뒤에만 나간다.
    expect(staging.seen.slice(0, 3).map((item) => [item.path, item.authorization !== null])).toEqual([["/api/v1/health", false], ["/api/v1/notes", true], ["/api/v1/notes", true]]);
  } finally { production.stop(); staging.stop(); }
}, 30_000);

test("시험 환경에 운영 DB나 운영 데이터 서비스의 주소가 적혀 있으면 연결하기 전에 멈춘다", async () => {
  const production = fakeServer((pid) => ({ "Relay-Pid": String(pid) }));
  try {
    installMark(); dataMark();
    const folder = path.join(data, "local"); mkdirSync(folder);
    const service = (port: number) => writeFileSync(path.join(folder, "service.json"), JSON.stringify({ schemaVersion: 1, port, token: "t".repeat(32), deviceId: "dev_00000000", backendId: `db_${"0".repeat(32)}`, deviceName: "시험", runtime: "managed" }));
    service(production.port);
    expect(await refusal(() => ensureLocal(data, { upgrade: true }))).toBe("ENVIRONMENT_MISMATCH");
    expect(production.alive()).toBe(true);
    expect(production.seen.every((item) => item.authorization === null)).toBe(true);
    for (const databaseUrl of ["postgres://a:b@127.0.0.1:7476/relay", "postgres://a:b@db.example.invalid:5432/relay"]) {
      writeFileSync(path.join(folder, "database.json"), JSON.stringify({ schemaVersion: 1, runtime: "managed", databaseUrl, migratorUrl: databaseUrl, role: null }));
      expect(await refusal(() => serveLocal(data, { retentionDays: 30 }))).toBe("ENVIRONMENT_MISMATCH");
    }
    expect(await refusal(() => setupLocal(path.join(stage, "data", "gen-9"), { runtime: "existing", databaseUrl: "postgres://a:b@127.0.0.1:17476/relay" }))).toBe("ENVIRONMENT_MISMATCH");
  } finally { production.stop(); }
}, 30_000);

test("시험 화면에만 시험 표시를 적는다", () => {
  const body = (assets.get("/") as { body: string }).body;
  expect(body).toContain('name="relay-environment" content=""');
  expect(pageFor(body, "production")).toBe(body);
  expect(pageFor(body, "build")).toBe(body);
  expect(pageFor(body, "staging")).toContain('name="relay-environment" content="staging"');
});
