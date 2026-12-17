import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataDirectory, checkHomeWrite, checkPort, environment, forgetEnvironment, MARK_FILE } from "../src/environment";
import { loadConfig } from "../src/config";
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
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, environment: "staging", id: "trial-one", root: stage, candidate: "c-2.12.0-000000000000-1", avoid: [], ...change }));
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
