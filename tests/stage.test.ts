import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { forgetEnvironment } from "../src/environment";
import { closeStage, openStage, running } from "../src/stage/run";
import { removeTree, Stage } from "../src/stage/store";
import { cleanup, root, temporary } from "./helpers";
import { version } from "../package.json";

/* 전용 실행기. 임시 홈에 시험 자리를 만들고, dist의 relay.exe를 후보로 삼아 실제로 설치·실행·교체·삭제한다. 이 PC의 설치본은 건드리지 않는다. */
const exe = process.platform === "win32" ? "relay.exe" : "relay";
const built = path.join(root, "dist", exe);
let dir: string, home: string, local: string, from: string;
const saved = { ...process.env };
beforeEach(() => {
  dir = temporary(); home = path.join(dir, "home"); local = path.join(home, "AppData", "Local"); from = path.join(dir, "candidate");
  for (const folder of [path.join(home, ".relay"), path.join(home, ".local", "bin"), local, from]) mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(home, ".relay", "config.json"), JSON.stringify({ schemaVersion: 2, webPort: 7474 }));
  writeFileSync(path.join(home, ".local", "bin", exe), "installed");
  for (const name of Object.keys(process.env)) if (/^RELAY_/.test(name) && name !== "RELAY_HIDDEN_DESKTOP") delete process.env[name];
  Object.assign(process.env, { USERPROFILE: home, HOME: home, LOCALAPPDATA: local, APPDATA: path.join(home, "AppData", "Roaming") });
  forgetEnvironment();
  try { linkSync(built, path.join(from, exe)); } catch { copyFileSync(built, path.join(from, exe)); }
});
afterEach(async () => {
  try { const stage = new Stage(); if (stage.state()) await closeStage(stage, { force: true }); } catch { /* 시험이 남긴 서버만 걷는다 */ }
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  forgetEnvironment(); cleanup(dir);
});
const freePort = async () => { const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() }); const port = server.port!; await server.stop(true); return port; };
/** 운영 홈의 모든 파일과 내용. 시험 환경을 다룬 앞뒤로 같아야 한다. */
const everyday = () => { const list: string[] = []; const walk = (folder: string) => { for (const name of readdirSync(folder)) { const at = path.join(folder, name); if (at === path.join(local, "RelayStage")) continue; try { walk(at); } catch { list.push(`${at}:${createHash("sha256").update(readFileSync(at)).digest("hex")}`); } } }; walk(home); return list.sort(); };

test("후보를 시험 자리에 두고 열고 바꾸고 지워도 운영 홈은 그대로다", async () => {
  const before = everyday(), stage = new Stage();
  expect(stage.root).toBe(path.join(local, "RelayStage"));
  const item = await stage.install(from);
  expect(item).toMatchObject({ version, kind: "build", desktop: false });
  expect(await stage.install(from)).toMatchObject({ id: item.id });
  expect(() => stage.findCandidate("없는-후보")).toThrow("설치하지 않은 후보");
  stage.use(item.id);
  const generation = stage.createGeneration("gen-a").generation; stage.activate(generation);
  const port = await freePort(); stage.setPort(generation, port);

  const opened = await openStage(stage, { web: true });
  expect(opened).toMatchObject({ port, already: false, generation: "gen-a" });
  const health = await fetch(`${opened.url}/api/v1/health`);
  expect(health.headers.get("Relay-Environment")).toBe(`staging:${stage.need().id}`);
  expect(path.resolve(((await health.json()) as { dataDirectory: string }).dataDirectory)).toBe(stage.data("gen-a"));
  // 시험 서버는 시험 홈만 본다.
  expect(existsSync(stage.at("home"))).toBe(true);
  expect(await openStage(stage, { web: true })).toMatchObject({ already: true, port });

  // 다른 세대로 바꾸거나 지우려면 먼저 닫아야 하고, 새 세대는 다른 포트로도 열린다.
  stage.activate(stage.createGeneration("gen-b").generation);
  await expect(openStage(stage, { web: true })).rejects.toThrow("다른 자료 세대");
  expect((await closeStage(stage)).closed).toBeGreaterThan(0);
  expect((await running(stage, stage.need())).server).toBeNull();
  expect(stage.need()).toMatchObject({ generation: "gen-b", previous: "gen-a" });
  expect(() => stage.removeGeneration("gen-b")).toThrow("지금 쓰는");
  stage.removeGeneration("gen-a");
  expect(stage.generations().map((found) => found.generation)).toEqual(["gen-b"]);
  expect(() => stage.removeCandidate(item.id)).toThrow("지금 쓰는");

  // 시험 자리 안의 링크는 따라가지 않고 떼기만 한다.
  symlinkSync(path.join(home, ".relay"), stage.at("files", "link"), process.platform === "win32" ? "junction" : "dir");
  stage.removeAll();
  expect(existsSync(stage.root)).toBe(false);
  expect(everyday()).toEqual(before);
}, 90_000);

test("같은 포트에 새 세대를 열어도 이전 탭이 보낸 쓰기를 거절한다", async () => {
  const stage = new Stage(), item = await stage.install(from), port = await freePort();
  stage.use(item.id);
  async function start(name: string) {
    stage.activate(stage.createGeneration(name).generation);
    stage.setPort(name, port);
    const opened = await openStage(stage, { web: true });
    expect(opened.port).toBe(port);
    const html = await (await fetch(opened.url)).text();
    return { url: opened.url, tag: html.match(/data-generation="([a-z0-9]+)"/)?.[1] };
  }
  try {
    const previous = await start("gen-a");
    await closeStage(stage);
    const current = await start("gen-b");
    const post = (tag?: string) => fetch(current.url + "/api/v1/update", {
      method: "POST", headers: { Origin: current.url, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin",
        ...(tag ? { "Relay-Generation": tag } : {}) }, body: "{}",
    });
    expect((await post(previous.tag)).status).toBe(409);
    expect((await post()).status).toBe(409);
    expect(previous.tag).toBeTruthy();
    expect(current.tag).not.toBe(previous.tag);
    // 현재 화면의 요청은 본문 검사까지 도달한다.
    expect((await post(current.tag)).status).toBe(400);
  } finally { await closeStage(stage); }
}, 90_000);

test("운영 포트나 남의 서버가 쓰는 포트는 비우지 않고 다음 포트를 쓴다", async () => {
  const stage = new Stage(), item = await stage.install(from);
  stage.use(item.id); stage.activate(stage.createGeneration("gen-a").generation);
  const port = await freePort();
  const other = Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("남의 서버") });
  try {
    stage.setPort("gen-a", port);
    const opened = await openStage(stage, { web: true });
    expect(opened.port).toBeGreaterThan(port);
    expect(stage.port("gen-a")).toBe(opened.port);
    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe("남의 서버");
  } finally { await other.stop(true); }
}, 60_000);

test("운영 자료와 겹치거나 남의 자료가 든 자리, 다른 파일, 시험 환경을 모르는 빌드는 받지 않는다", async () => {
  expect(() => new Stage(path.join(home, ".relay")).create()).toThrow("비어 있지 않습니다");
  expect(() => new Stage(path.join(home, ".relay", "stage")).create()).toThrow("겹칩니다");
  mkdirSync(path.join(dir, "used")); writeFileSync(path.join(dir, "used", "a.txt"), "남의 자료");
  expect(() => new Stage(path.join(dir, "used")).create()).toThrow("비어 있지 않습니다");
  const stage = new Stage();
  await expect(stage.install(path.join(dir, "used"))).rejects.toThrow(exe);
  // 목록과 해시가 다른 후보
  const info = JSON.parse(Bun.spawnSync([built, "version", "--json"], { env: { ...process.env, RELAY_SKIP_HOOK_INSTALL: "1" } }).stdout.toString()) as { revision: string };
  writeFileSync(path.join(from, "candidate.json"), JSON.stringify({ id: `c-${version}-000000000000-1`, version, commit: info.revision, components: { cli: { files: [{ name: exe, sha256: "0".repeat(64), size: 1 }] } } }));
  await expect(stage.install(from)).rejects.toThrow("다른 파일");
  expect(stage.candidates()).toEqual([]);
  // 깨진 기록은 새로 만들어 덮지 않는다.
  stage.create(); writeFileSync(stage.at("stage.json"), "{");
  expect(() => stage.create()).toThrow("읽을 수 없습니다");
  expect(readFileSync(stage.at("stage.json"), "utf8")).toBe("{");
  removeTree(stage.root);
});

test("반쯤 만들다 만 세대와 후보는 목록에 없고 앞의 세대가 열린다", async () => {
  const stage = new Stage(); stage.create();
  stage.activate(stage.createGeneration("gen-a").generation);
  mkdirSync(stage.at("data", "gen-b.part")); mkdirSync(stage.at("data", "gen-c")); mkdirSync(stage.at("releases", "c-1.part"), { recursive: true });
  expect(stage.generations().map((item) => item.generation)).toEqual(["gen-a"]);
  expect(stage.candidates()).toEqual([]);
  expect(() => stage.activate("gen-b.part")).toThrow("없는 자료 세대");
  expect(stage.need().generation).toBe("gen-a");
  expect(stage.createGeneration("gen-b").generation).toBe("gen-b");
});
