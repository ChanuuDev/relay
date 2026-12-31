import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { codexProfile, prepareAgentHome } from "../src/bots/native/agent-homes";
import { codexContext } from "../src/bots/native/codex-session";
import { cleanup, temporary } from "./helpers";

const old = "00000000-0000-4000-8000-000000000001", other = "00000000-0000-4000-8000-000000000002";
let root: string, data: string, user: string;
beforeEach(() => { root = temporary(); data = path.join(root, "relay"); user = path.join(root, "user"); });
afterEach(() => cleanup(root));

function put(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const link = (source: string, target: string) => symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");

test("기존 계정에 개인 sessions 연결이 있어도 선택한 Relay 대화만 복사하고 사용량을 분리해 읽는다", () => {
  const account = path.join(root, "account");
  const env = { RELAY_BOT_ENGINE: "codex", CODEX_HOME: account, CODEX_SQLITE_HOME: user };
  const rollout = (id: string) => path.join("sessions", "2026", "01", "02", "rollout-test-" + id + ".jsonl");
  const tokens = (n: number) => JSON.stringify({ payload: { type: "token_count", info: { last_token_usage: { input_tokens: n } } } });
  const meta = (id: string, originator: string) => JSON.stringify({ type: "session_meta", payload: { id, originator } }) + "\n";
  const original = meta(old, "relay") + tokens(19);
  put(path.join(user, rollout(old)), original);
  put(path.join(user, rollout(other)), meta(other, "codex_vscode"));
  put(path.join(account, "config.toml"), "sqlite_home = 'old'");
  put(path.join(account, "auth.json"), "{}");
  put(path.join(account, "skills", "demo", "SKILL.md"), "demo");
  link(path.join(user, "sessions"), path.join(account, "sessions"));

  const prepared = prepareAgentHome(data, env);
  const home = prepared.env.CODEX_HOME!;
  expect(home).toBe(codexProfile(data, env).home);
  expect(prepared.env.CODEX_SQLITE_HOME).toBe(home);
  expect(prepared.args(false)).toContain("sqlite_home=" + JSON.stringify(home));
  expect(lstatSync(path.join(home, "auth.json")).isSymbolicLink()).toBe(true);
  expect(readFileSync(path.join(home, "skills", "demo", "SKILL.md"), "utf8")).toBe("demo");
  expect(readdirSync(path.join(home, "sessions"))).toHaveLength(0);
  expect(codexContext(old, account)?.used).toBe(19);
  prepareAgentHome(data, { ...env, RELAY_BOT_RESUME: old });
  put(path.join(home, rollout(old)), original + "\n" + tokens(70));
  prepareAgentHome(data, { ...env, RELAY_BOT_RESUME: old });
  prepareAgentHome(data, { ...env, RELAY_BOT_RESUME: other });
  expect(codexContext(old, home)?.used).toBe(70);
  expect(readFileSync(path.join(user, rollout(old)), "utf8")).toBe(original);
  expect(existsSync(path.join(home, rollout(other)))).toBe(false);
  put(path.join(user, rollout(other)), "{");
  prepareAgentHome(data, { ...env, RELAY_BOT_RESUME: other });
  expect(existsSync(path.join(home, rollout(other)))).toBe(false);
  expect(prepareAgentHome(data, { ...env, CODEX_HOME: user }).env.CODEX_HOME).not.toBe(home);
});

test("Claude 개인 projects·이력은 연결하지 않고 재개할 대화만 이어 쓴다", () => {
  const source = path.join(user, ".claude"), project = path.join("projects", "demo");
  const env = { RELAY_BOT_ENGINE: "claude", RELAY_USER_HOME: user };
  const file = path.join(project, old + ".jsonl");
  put(path.join(source, file), "old");
  put(path.join(source, project, other + ".jsonl"), "private");
  put(path.join(source, "history.jsonl"), "private");
  put(path.join(source, ".credentials.json"), "{}");
  const home = prepareAgentHome(data, env).env.CLAUDE_CONFIG_DIR!;
  expect(readdirSync(path.join(home, "projects"))).toHaveLength(0);
  expect(existsSync(path.join(home, "history.jsonl"))).toBe(false);
  expect(lstatSync(path.join(home, ".credentials.json")).isSymbolicLink()).toBe(true);
  prepareAgentHome(data, { ...env, RELAY_BOT_RESUME: old });
  expect(readdirSync(path.join(home, project))).toEqual([old + ".jsonl"]);
  expect(readFileSync(path.join(home, file), "utf8")).toBe("old");
  put(path.join(home, file), "continued");
  prepareAgentHome(data, { ...env, RELAY_BOT_RESUME: old });
  expect(readFileSync(path.join(home, file), "utf8")).toBe("continued");
  expect(readFileSync(path.join(source, file), "utf8")).toBe("old");
});

test("Claude 인증 갱신으로 일반 파일이 된 링크만 복구하고 계정 원본과 다른 링크를 보존한다", () => {
  const env = { RELAY_BOT_ENGINE: "claude", RELAY_USER_HOME: user };
  const source = path.join(user, ".claude", ".credentials.json");
  put(source, "account");
  const home = prepareAgentHome(data, env).env.CLAUDE_CONFIG_DIR!;
  const target = path.join(home, ".credentials.json");
  unlinkSync(target);
  put(target, "local");
  prepareAgentHome(data, env);
  expect(lstatSync(target).isSymbolicLink()).toBe(true);
  expect(readFileSync(source, "utf8")).toBe("account");
  put(source, "renewed");
  prepareAgentHome(data, env);
  expect(readFileSync(target, "utf8")).toBe("renewed");
  unlinkSync(target);
  const otherFile = path.join(user, "other");
  put(otherFile, "other");
  symlinkSync(otherFile, target, "file");
  expect(() => prepareAgentHome(data, env)).toThrow();
  expect(readFileSync(target, "utf8")).toBe("other");
});

test("Antigravity ACP와 일반·대체 실행은 같은 전용 앱 폴더만 쓰고 계정별로 구분한다", () => {
  const env = { RELAY_BOT_ENGINE: "antigravity", USERPROFILE: user, HOME: user, RELAY_BOT_ACCOUNT: "one" };
  const source = path.join(user, ".gemini", "antigravity-cli", "conversations");
  put(path.join(source, old + ".db"), "old");
  put(path.join(source, other + ".pb"), "private");
  const prepared = prepareAgentHome(data, { ...env, RELAY_BOT_RESUME: old });
  const acp = prepared.args(true);
  expect(acp).toEqual(["--app_data_dir", expect.stringMatching(/^relay-[a-f0-9]+$/)]);
  expect(prepared.args(false)).toEqual([...acp, "--no-server"]);
  const dir = path.join(user, ".gemini", acp[1]!, "conversations");
  expect(readdirSync(dir)).toEqual([old + ".db"]);
  put(path.join(dir, old + ".db"), "continued");
  expect(readFileSync(path.join(source, old + ".db"), "utf8")).toBe("old");
  expect(prepareAgentHome(data, { ...env, RELAY_BOT_ACCOUNT: "two" }).args(true)).not.toEqual(acp);
});

test("전용 세션 폴더가 개인 폴더를 가리키면 실행을 중단한다", () => {
  const env = { RELAY_BOT_ENGINE: "codex", CODEX_HOME: user };
  const { home } = codexProfile(data, env);
  mkdirSync(home, { recursive: true });
  mkdirSync(user);
  link(user, path.join(home, "sessions"));
  expect(() => prepareAgentHome(data, env)).toThrow();
  expect(readdirSync(user)).toEqual([]);
});
