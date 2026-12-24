import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { NATIVE_BOT_ENGINES, composeChatMessage, type BotSchedule, type NativeBot } from "@relay/core";
import { createNativeBots } from "../src/bots/native";
import { findCli } from "../src/bots/native/catalog";
import { BotScheduler } from "../src/bots/native/scheduler";
import { WebhookBotAdapter } from "../src/bots/webhook.adapter";
import { resolveOrcaExecutable } from "../src/bots/orca.adapter";
import { probeWorkDir } from "../src/chat/work-dir";
import { loadConfig, type Config } from "../src/config";
import { openDatabase } from "../src/db/database";
import { forgetEnvironment, MARK_FILE, productionPaths } from "../src/environment";
import { listDirectory, places } from "../src/files/files.service";
import { sharedFeatures } from "../src/remote/agent";
import { RemoteClient } from "../src/remote/client";
import { enterStaging, readTrial, trialRefusal, writeTrial, type TrialSettings } from "../src/staging";
import { cleanup, root, temporary } from "./helpers";

/* 시험 환경이 켜 주지 않은 일을 하지 않는지 본다. 임시 홈만 쓰고, 이 PC의 로그인과 ~/.relay는 열지 않는다. */
let dir: string, home: string, stage: string, data: string, trialHome: string;
const saved = { ...process.env };
beforeEach(() => {
  dir = temporary(); home = path.join(dir, "home"); stage = path.join(dir, "stage"); data = path.join(stage, "data", "gen-1"); trialHome = path.join(stage, "home");
  for (const folder of [path.join(home, ".relay"), path.join(home, ".local", "bin"), path.join(home, "npm"), data, trialHome]) mkdirSync(folder, { recursive: true });
  const mark = path.join(dir, "mark.json");
  writeFileSync(mark, JSON.stringify({ schemaVersion: 1, environment: "staging", id: "trial-one", root: stage, candidate: "c-2.12.0-000000000000-1", production: { home, local: path.join(home, "AppData", "Local") }, avoid: [] }));
  writeFileSync(path.join(data, MARK_FILE), JSON.stringify({ schemaVersion: 1, environment: "staging", id: "trial-one", generation: "gen-1" }));
  Object.assign(process.env, { USERPROFILE: home, HOME: home, RELAY_TEST_INSTALL_MARK: mark, RELAY_USER_HOME: trialHome, RELAY_SKIP_HOOK_INSTALL: "1", RELAY_DATA_DIR: data });
  forgetEnvironment();
});
afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  forgetEnvironment(); cleanup(dir);
});
const allow = (change: Partial<TrialSettings>) => writeTrial(data, { ...readTrial(data), ...change });
const remote = (change: Partial<NonNullable<Config["remote"]>> = {}): Config => ({ ...loadConfig(data, "17474"), mode: "remote", remote: { url: "http://127.0.0.1:1", token: "t", deviceId: "d", ...change } });
const bot = (change: Partial<NativeBot> = {}) => ({ name: "봇", level: "work", projectPaths: [], ...change }) as unknown as NativeBot;

test("시험 프로세스와 그 자식은 시험 홈만 보고, 평소 쓰는 도구의 자격과 경로를 물려받지 않는다", () => {
  const system = process.platform === "win32" ? "C:\\Windows\\System32" : "/usr/bin";
  for (const name of Object.keys(process.env)) if (name.toUpperCase() === "PATH") delete process.env[name];
  Object.assign(process.env, { PATH: [path.join(home, "npm"), path.join(home, ".local", "bin"), system].join(path.delimiter), ANTHROPIC_API_KEY: "a", CLAUDE_CONFIG_DIR: home, CODEX_HOME: home, GH_TOKEN: "b", MY_SERVICE_SECRET: "c", RELAY_ORCA_CLI: "d", LANG: "ko" });
  enterStaging();
  expect(homedir()).toBe(trialHome);
  for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "GH_TOKEN", "MY_SERVICE_SECRET", "RELAY_ORCA_CLI"]) expect(process.env[name]).toBeUndefined();
  expect(process.env.LANG).toBe("ko");
  expect(process.env.PATH!.split(path.delimiter)).toEqual([path.dirname(process.execPath), path.join(trialHome, ".local", "bin"), system]);
  // 자기 홈을 바꾼 뒤에도 운영 자리가 어디인지는 안다.
  expect(productionPaths().data).toBe(path.join(home, ".relay"));
  expect(path.resolve(loadConfig(undefined, "17474").dataDirectory)).toBe(path.resolve(data));
});

test("봇은 기본으로 시험 봇이고, 실제 CLI는 시험 홈의 것과 시험 로그인만 쓴다", async () => {
  loadConfig(data, "17474");
  writeFileSync(path.join(home, ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude"), "installed");
  for (const engine of NATIVE_BOT_ENGINES) expect(findCli(engine).prefix?.slice(-2)).toEqual(["trial-agent", engine]);
  allow({ bots: "off" });
  expect(findCli("claude")).toMatchObject({ path: null });
  allow({ bots: "real" });
  expect(findCli("claude").reason).toContain("시험 계정 없음");
  expect(findCli("antigravity").reason).toContain("자격 증명");
  const own = path.join(trialHome, ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude");
  mkdirSync(path.dirname(own), { recursive: true }); writeFileSync(own, "trial");
  expect(findCli("claude").path).toBe(own);
  enterStaging();
  const db = openDatabase(loadConfig(data, "17474")), bots = createNativeBots(loadConfig(data, "17474"), db, { launch: false, readVersion: async () => "2.1.347" });
  expect(await bots.adapter.catalog.status("claude")).toMatchObject({ ok: false, reason: expect.stringContaining("시험 계정 없음") });
  db.close();
  expect(trialRefusal(bot({ level: "full" }))).toContain("전체 액세스");
  expect(trialRefusal(bot({ projectPaths: [home] }))).toContain("시험 폴더가 아닙니다");
  expect(trialRefusal(bot())).toBeNull();
  expect(resolveOrcaExecutable("C:/orca.exe")).toBeNull();
});

test("예약·재전송·나누기·바깥 호출은 켜야만 한다", async () => {
  const config = remote({ shareFiles: true });
  let turns = 0, due = 0;
  const scheduler = new BotScheduler({ store: { dueSchedules: () => { due += 1; return [] as BotSchedule[]; } } as never, adapter: {} as never, watch: { turn: () => { turns += 1; }, stop() {} } as never });
  scheduler.start(); scheduler.tick(); scheduler.look();
  expect([turns, due]).toEqual([0, 0]);
  expect(sharedFeatures(config)).toEqual([]);
  expect(sharedFeatures(remote())).toEqual([]);
  const client = new RemoteClient(config);
  client.enqueue("/api/v1/sessions", {});
  expect(await client.flush()).toEqual({ sent: 0 });
  expect(client.list().pending).toHaveLength(1);
  const profile = { id: "p", adapterId: "webhook", enabled: true } as never;
  const webhook = new WebhookBotAdapter({ listProfiles: () => [profile], getProfileSecret: () => ({ profile, secret: { url: "http://127.0.0.1:1/hook" } }) } as never);
  const sent = await webhook.deliver({ target: { targetId: "webhook:p" }, compiled: { shortId: "a", slug: "a", markdown: "", manifest: {}, referenceLine: "", cliCommand: "" }, deliveryStyle: "link", extraNote: "", deliveryId: "d" } as never);
  expect(sent).toMatchObject({ state: "failed" });
  expect(JSON.stringify(sent)).toContain("relay stage allow external");
  // 나누기는 스위치와 설정을 모두 켜야 하고, 적지 않은 채팅까지 따라 켜지지 않는다.
  allow({ on: ["schedules", "share"] });
  scheduler.tick(); scheduler.stop();
  expect([turns, due]).toEqual([1, 1]);
  expect(sharedFeatures(config)).toEqual(["files", "git"]);
  expect(sharedFeatures(remote())).toEqual([]);
});

test("시험 자료에 적힌 운영 경로를 열지 않고, 시험 폴더와 허락한 폴더만 연다", () => {
  loadConfig(data, "17474");
  const work = path.join(dir, "work"); mkdirSync(work);
  expect(() => listDirectory(home)).toThrow("시험 폴더");
  expect(probeWorkDir(work)).toMatchObject({ ok: false, kind: "denied" });
  expect(places()).toMatchObject({ home: path.join(stage, "files"), drives: [] });
  expect(listDirectory(path.join(stage, "files"))).toMatchObject({ schemaVersion: 1 });
  allow({ folders: [work] });
  expect(listDirectory(work)).toMatchObject({ schemaVersion: 1 });
  expect(probeWorkDir(work).ok).toBe(true);
  expect(() => listDirectory(home)).toThrow("시험 폴더");
});

test("시험 봇은 네 에이전트의 줄 모양으로 답하고, 실행한 명령으로 쓰인다", async () => {
  const config = loadConfig(data, "17474");
  const ask = async (engine: string, args: string[], input: string) => {
    const child = Bun.spawn([process.execPath, path.join(root, "src/index.ts"), "trial-agent", engine, ...args], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env } });
    child.stdin.write(input); await child.stdin.end();
    const [text, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { text, error, code: await child.exited };
  };
  const user = (text: string, key = "type") => `${JSON.stringify({ [key]: "user", message: { role: "user", content: [{ type: "text", text }] } })}\n`;
  const { BOT_ENGINES } = await import("../src/bots/native/engines");
  const { createEngineState } = await import("../src/bots/native/progress");
  const read = (engine: keyof typeof BOT_ENGINES, text: string) => { const state = createEngineState(); for (const line of text.split("\n")) BOT_ENGINES[engine].reduce(state, line); return state.progress; };
  expect(read("claude", (await ask("claude", ["--session-id", "s1"], user("안녕하세요"))).text)).toMatchObject({ finished: true, failed: false, reply: expect.stringContaining("안녕하세요") });
  // Relay가 봇에게 덧붙인 안내와 첨부 목록은 되읽지 않는다(`/스킬`로 시작하는 첫 말에는 안내가 뒤에 붙는다).
  const noted = read("claude", (await ask("claude", ["--session-id", "s1"], user(composeChatMessage({ text: "/정리 첫 화면", attachments: [{ kind: "file", name: "a.txt", path: "C:/a.txt" }] }, { first: true })))).text);
  expect(noted.reply).toEndWith("받은 말: /정리 첫 화면");
  const failed = await ask("claude", ["--session-id", "s1"], user("해 봐 #실패"));
  expect(read("claude", failed.text)).toMatchObject({ failed: true }); expect(failed.code).toBe(1);
  expect(read("antigravity", (await ask("antigravity", [], user("안녕", "event"))).text)).toMatchObject({ finished: true, reply: expect.stringContaining("안녕") });
  const file = path.join(dir, "prompt.txt"); writeFileSync(file, "그록에게");
  expect(read("grok", (await ask("grok", ["--prompt-file", file, "-s", "s2"], "")).text)).toMatchObject({ finished: true, reply: expect.stringContaining("그록에게") });
  const codex = await ask("codex", ["app-server"], [{ id: 1, method: "initialize" }, { id: 2, method: "thread/start", params: {} }, { id: 3, method: "turn/start", params: { input: [{ text: "코덱스에게" }] } }].map((line) => JSON.stringify(line)).join("\n") + "\n");
  expect(codex.text).toContain("코덱스에게"); expect(codex.text).toContain("turn/completed");
  expect((await ask("claude", ["--version"], "")).text).toContain("시험 봇");
  expect(existsSync(config.databasePath)).toBe(false);
}, 60_000);
