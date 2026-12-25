import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Command } from "commander";
import { forgetEnvironment } from "../src/environment";
import { registerRelease } from "../src/release/cli";
import { downloadSetup, setupFor } from "../src/release/setup";
import path from "node:path";
import { openIndex, ReleaseError, withdraw, type ReleaseIndex } from "../src/release/manifest";
import { parseUpdateAction, runUpdateAction } from "../src/update/api";
import { beat, FOLD_MS, heldBy, HIDDEN_MS, leave, LEASE_MS, noWindows, ownerOf } from "../src/update/notice";
import { backoff, dueAt, EVERY_DEFAULT, GAP_MS, TICK_MS, woke } from "../src/update/schedule";
import type { WindowReport } from "../src/update/types";
import { Updater, type UpdaterOptions } from "../src/update/updater";
import { handler } from "../src/web/server";
import { noticeBottom } from "../src/web/lib/update-place";
import { openSigned } from "../src/web/lib/signed-index";
import { cleanup, temporary } from "./helpers";
import { candidate, first, released, seal, testKey } from "./release-fixture";

const key = testKey();
let dir: string, now: number, index: ReleaseIndex, asked: number, offline: Error | null;
const updaters: Updater[] = [];
beforeEach(() => {
  dir = temporary(); now = Date.UTC(2026, 11, 17); index = first(); asked = 0; offline = null;
  const file = path.join(dir, "keys.json");
  writeFileSync(file, JSON.stringify({ keys: key.keys }));
  process.env.RELAY_TEST_RELEASE_KEYS = file;
});
afterEach(() => { delete process.env.RELAY_TEST_RELEASE_KEYS; for (const item of updaters.splice(0)) item.stop(); cleanup(dir); });

test("Windows Setup은 선택한 운영 릴리스만 받고, 철회·역행·변조·잘린 파일을 거절한다", async () => {
  const installed = { app: "2.11.1", cli: "2.11.1" };
  const components = index.releases[0]!.components;
  const bytes = "signed-bytes";
  components.setup.files = [{ name: "Relay-Setup-2.12.0.exe", sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length }];
  components.app.files![0]!.name = "Relay-App.exe";
  components.cli.files![0]!.name = "relay.exe";
  const verified = openIndex(seal(index, key), key.keys);
  const id = verified.current!;
  expect(setupFor(verified, "r-2.12.1", installed)).toBeNull();
  expect(setupFor(verified, id, { ...installed, cli: "2.13.0" })).toBeNull();
  expect(setupFor(verified, id, { ...installed, app: "1.0.0" })).toBeNull();
  expect(setupFor(withdraw(verified, id, "오류", "2026-12-17T01:00:00.000Z"), id, installed)).toBeNull();
  const setup = setupFor(verified, id, installed)!;
  let body = bytes;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    return new URL(request.url).pathname === "/v2.12.0/Relay-Setup-2.12.0.exe" ? new Response(body) : new Response(null, { status: 404 });
  } });
  const target = path.join(dir, "setup.exe");
  try {
    for (body of [bytes.slice(1), bytes + "x", bytes.toUpperCase()]) {
      await expect(downloadSetup(server.url.href, target, setup)).rejects.toThrow();
      expect(existsSync(target)).toBe(false);
    }
    body = bytes;
    await expect(downloadSetup(server.url.href, target, setup, () => { throw Error("cancelled"); })).rejects.toThrow("cancelled");
    expect(existsSync(target)).toBe(false);
    const progress: number[] = [];
    await downloadSetup(server.url.href, target, setup, value => progress.push(value));
    expect(progress.at(-1)).toBe(100);
    expect(readFileSync(target, "utf8")).toBe(bytes);
  } finally { server.stop(true); }
});

function updater(options: Partial<UpdaterOptions> = {}) {
  const made = new Updater({ directory: path.join(dir, "update"), build: "web-old", off: null, now: () => now, installed: async () => ({ cli: "2.11.1", app: "2.11.1" }),
    fetch: async (atLeast) => { asked++; if (offline) throw offline; const envelope = seal(index, key); return { envelope, index: openIndex(envelope, key.keys, { atLeast }) }; }, ...options });
  updaters.push(made);
  return made;
}
const at = (id: string, more: Partial<WindowReport> = {}): WindowReport => ({ id, shell: "desktop", app: null, visible: true, focusedAt: 1, held: null, ...more });

describe("업데이트 확인", () => {
  test("Setup이 CLI부터 재시작해도 앱 교체 후 첫 창 보고에서 설치 제안을 지운다", async () => {
    let app = "2.11.1";
    const one = updater({ installed: async () => ({ cli: "2.12.0", app }) });
    await one.check();
    expect(one.view().offer?.version).toBe("2.12.0");
    app = "2.12.0";
    const answer = await runUpdateAction(one, { action: "beat", window: at("after-setup") });
    expect(answer).toMatchObject({ installed: { app, cli: app }, offer: null, notice: false });
    expect(asked).toBe(1);
  });

  test("확인은 권하기만 하고, 닫은 릴리스와 받아 둔 목록은 다시 켜도 남는다", async () => {
    const one = updater();
    expect(one.view()).toMatchObject({ scope: "device", offer: null, checkedAt: null });
    await one.check();
    expect(one.view()).toMatchObject({ installed: { cli: "2.11.1", app: "2.11.1" }, offer: { version: "2.12.0", from: "2.11.1" }, closed: false, problem: null, checking: false });
    one.close("r-2.12.0");
    // 다시 켠 뒤 인터넷이 없어도 지난번에 본 것을 그대로 보인다.
    offline = new Error("ENOTFOUND files.example");
    const two = updater();
    await two.check();
    expect(two.view()).toMatchObject({ offer: { version: "2.12.0" }, closed: true, problem: "공개 목록을 받지 못했습니다. 인터넷 연결을 확인하세요." });
    expect(two.beat(at("window-1")).notice).toBe(false);
    // 더 높은 버전이 나오면 다시 알린다.
    offline = null; index = released(index, candidate("2.13.0"));
    await two.check();
    expect(two.view()).toMatchObject({ offer: { version: "2.13.0", from: "2.11.1" }, closed: false, problem: null });
    expect(two.beat(at("window-1"))).toMatchObject({ notice: true, announce: true });
  });

  test("철회한 릴리스, 이미 설치한 버전, 시험 목록, 오래된 목록은 알리지 않는다", async () => {
    let installed = { cli: "2.11.1", app: "2.11.1" };
    const one = updater({ installed: async () => installed });
    await one.check();
    expect(one.view().offer?.version).toBe("2.12.0");
    index = withdraw(index, "r-2.12.0", "오류", "2026-12-17T01:00:00.000Z");
    await one.check();
    expect(one.view().offer).toBeNull();
    // 본 것보다 작은 번호의 목록은 쓰지 않는다.
    const seen = index; index = first();
    await one.check();
    expect(one.view()).toMatchObject({ offer: null, problem: "이미 본 것보다 오래된 운영 목록입니다." });
    index = { ...released(seen, candidate("2.13.0")), environment: "staging" as "production" };
    await one.check();
    expect(one.view()).toMatchObject({ offer: null, problem: "운영용 목록이 아닙니다." });
    installed = { cli: "2.13.0", app: "2.13.0" }; index = released(seen, candidate("2.13.0"));
    await one.check();
    expect(one.view()).toMatchObject({ offer: null, problem: null });
  });

  test("여럿이 함께 물어도 한 번만 받고, 실패하면 간격을 늘린다", async () => {
    const one = updater();
    await Promise.all([one.check(), one.check(), one.check()]);
    expect(asked).toBe(1);
    // 절전 복귀와 다시 연결이 겹쳐도 방금 보았으면 건너뛴다.
    one.poke();
    expect(asked).toBe(1);
    now += GAP_MS; one.poke(); await one.check();
    expect(asked).toBe(2);
    expect([1, 2, 3, 7, 20].map((failures) => backoff(failures) / 60_000)).toEqual([1, 2, 4, 60, 60]);
    expect(dueAt({ checkedAt: now, triedAt: now, failures: 0 }, 15)).toBe(now + 15 * 60_000);
    expect(dueAt({ checkedAt: 5, triedAt: now, failures: 2 }, 5)).toBe(now + 120_000);
    expect([woke(now, now + TICK_MS), woke(now, now + TICK_MS * 4)]).toEqual([false, true]);
  });

  test("확인 간격은 기본 5분이고, 고른 간격은 다시 켜도 남으며 그때마다 다시 본다", async () => {
    // 간격을 모르던 버전이 남긴 상태에서도 기본값으로 시작한다.
    mkdirSync(path.join(dir, "update")); const file = path.join(dir, "update", "state.json");
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, sequence: 0, checkedAt: now, closed: ["r-2.12.0"] }));
    const tick = async (one: Updater, minutes: number) => { (one as unknown as { lastTick: number }).lastTick = now += minutes * 60_000; (one as unknown as { tick(): void }).tick(); await (one as unknown as { running: Promise<void> | null }).running; };
    const one = updater();
    expect(one.view().every).toBe(EVERY_DEFAULT);
    expect(EVERY_DEFAULT).toBe(5);
    await tick(one, 4); expect(asked).toBe(0);
    await tick(one, 1); expect(asked).toBe(1);
    expect(await runUpdateAction(one, parseUpdateAction({ action: "every", minutes: 30 }))).toMatchObject({ every: 30, closed: true });
    await tick(one, 29); expect(asked).toBe(1);
    await tick(one, 1); expect(asked).toBe(2);
    const two = updater();
    expect(two.view()).toMatchObject({ every: 30 });
    await tick(two, 10); expect(asked).toBe(2);
    // 줄이면 이미 지난 만큼을 쳐서 다음 시계에 바로 본다.
    two.setEvery(10); await tick(two, 0); expect(asked).toBe(3);
    for (const minutes of [0, 1, 7, "5", null, Infinity]) expect(() => parseUpdateAction({ action: "every", minutes })).toThrow();
    // 적힌 값이 망가졌으면 기본값을 쓴다.
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), every: 0 }));
    expect(updater().view().every).toBe(EVERY_DEFAULT);
  });

  test("주소가 없는 빌드는 목록을 받지 않는다", async () => {
    const one = updater({ off: undefined });
    one.start(); await one.check();
    expect(asked).toBe(0);
    expect(one.view()).toMatchObject({ scope: "off", offer: null, problem: "개발 중인 빌드는 업데이트를 확인하지 않습니다." });
    expect(one.beat(at("window-1")).notice).toBe(false);
  });

  test("시험 환경은 공개 목록의 주소와 받아 둔 목록이 있어도 보지 않고, 권하지도 설치하지도 않는다", async () => {
    await updater().check();
    const seen: string[] = [], server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) { seen.push(new URL(request.url).pathname); return new Response(seal(index, key)); } });
    const mark = path.join(dir, "mark.json"), place = (name: string) => path.join(dir, name);
    writeFileSync(mark, JSON.stringify({ schemaVersion: 1, environment: "staging", id: "trial-one", root: place("stage"), candidate: "c-2.12.0-000000000000-1", production: { home: place("home"), local: place("local") }, avoid: [] }));
    // 목록을 받는 자리를 바꿔 끼우지 않고, 제품이 실제로 받는 길을 쓴다.
    const real = () => updater({ off: undefined, fetch: undefined });
    process.env.RELAY_RELEASE_BASE = server.url.href;
    try {
      process.env.RELAY_TEST_INSTALL_MARK = mark; forgetEnvironment();
      const trial = real();
      trial.start(); trial.poke(); await trial.check();
      expect(seen).toEqual([]);
      expect(trial.view()).toMatchObject({ scope: "off", offer: null, checkedAt: null, problem: "시험 환경은 업데이트를 확인하지 않습니다." });
      expect(trial.beat(at("window-1")).notice).toBe(false);
      process.env.RELAY_RELEASE_BASE = "https://127.0.0.1:1/";
      const program = new Command().exitOverride(); registerRelease(program);
      await expect(program.parseAsync(["release", "prepare", "--release", "r-2.12.0", "--out", place("setup.exe")], { from: "user" })).rejects.toThrow("운영 Windows 앱에서만");
      expect(existsSync(place("setup.exe"))).toBe(false);

      // 같은 주소와 목록으로 시험 환경이 아니면 받고 권한다. 위의 0회가 받을 수 없어서 나온 것이 아니다.
      process.env.RELAY_RELEASE_BASE = server.url.href;
      delete process.env.RELAY_TEST_INSTALL_MARK; forgetEnvironment();
      const device = real(); await device.check();
      expect(seen).toEqual(["/production/releases.json"]);
      expect(device.view()).toMatchObject({ scope: "device", offer: { version: "2.12.0" } });
    } finally {
      delete process.env.RELAY_RELEASE_BASE; delete process.env.RELAY_TEST_INSTALL_MARK; forgetEnvironment(); server.stop(true);
    }
  });

  test("API는 이 화면의 요청만 받고, 모르는 동작을 거절한다", async () => {
    const one = updater(); await one.check();
    const serve = handler(null, { mode: "local", webPort: 7474, dataDirectory: dir, databasePath: path.join(dir, "relay.db") } as Parameters<typeof handler>[1], { update: one });
    const call = (body: unknown, headers: Record<string, string> = {}) => serve(new Request("http://127.0.0.1:7474/api/v1/update", { method: "POST", body: JSON.stringify(body),
      headers: { Host: "127.0.0.1:7474", Origin: "http://127.0.0.1:7474", "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", ...headers } }));
    const answer = await call({ action: "beat", window: at("window-1") });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ notice: true, offer: { version: "2.12.0" }, windowsReady: true });
    one.beat(at("window-2", { shell: "popout", app: "notes", visible: false, held: "저장 중" }));
    expect(one.beat(at("window-1")).windowsReady).toBe(false);
    now += LEASE_MS; // 별도 창이 leave를 보내지 못하고 닫힌 경우
    expect(one.beat(at("window-1")).windowsReady).toBe(true);
    expect((await call({ action: "beat", window: at("window-1") }, { Origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await call({ action: "install" })).status).toBe(400);
    for (const bad of [null, { action: "beat", window: { id: "x" } }, { action: "close", release: "../" }, { action: "leave", id: 3 }]) expect(() => parseUpdateAction(bad)).toThrow();
    expect(await runUpdateAction(one, { action: "close", release: "r-2.12.0" })).toMatchObject({ closed: true });
  });
});

describe("알림을 보일 창", () => {
  const R = "r-2.12.0";
  test("보이는 통합 창이 먼저고, 없으면 가장 최근에 쓴 앱 창 하나다", () => {
    const state = noWindows(), report = (item: WindowReport, time = 0) => beat(state, item, R, time);
    expect(report(at("popout-chat", { shell: "popout", app: "chat", focusedAt: 50 }))).toEqual({ notice: true, announce: true, wait: false });
    // 통합 창이 뜨면 앱 창이 알림을 내린 뒤에 넘겨받고, 화면 읽기 도구에는 다시 읽지 않는다.
    expect(report(at("main-window", { focusedAt: 10 }))).toEqual({ notice: false, announce: false, wait: true });
    expect(report(at("popout-chat", { shell: "popout", app: "chat", focusedAt: 50 })).notice).toBe(false);
    expect(report(at("main-window", { focusedAt: 10 }))).toEqual({ notice: true, announce: false, wait: false });
    // 트레이로 숨으면 다시 최근에 쓴 앱 창이 맡는다.
    expect(report(at("main-window", { visible: false })).notice).toBe(false);
    expect(report(at("popout-files", { shell: "popout", app: "files", focusedAt: 90 })).notice).toBe(true);
    expect(report(at("popout-chat", { shell: "popout", app: "chat", focusedAt: 50 })).notice).toBe(false);
    leave(state, "popout-files");
    expect(report(at("popout-chat", { shell: "popout", app: "chat", focusedAt: 50 })).notice).toBe(true);
  });
  test("보이는 창이 없으면 기다리고, 소식이 끊긴 창은 잊는다", () => {
    const state = noWindows();
    expect(beat(state, at("main-window", { visible: false }), R, 0).notice).toBe(false);
    expect(ownerOf(state, 0)).toBeNull();
    expect(beat(state, at("main-window"), R, 10).notice).toBe(true);
    // 멈춘 창은 정한 시간이 지나면 자리를 내준다.
    expect(beat(state, at("other-window", { shell: "popout", app: "chat" }), R, 10 + LEASE_MS - 1).notice).toBe(false);
    expect(beat(state, at("other-window", { shell: "popout", app: "chat" }), R, 10 + LEASE_MS).notice).toBe(true);
  });
  test("설정 열기로 접으면 반나절 뒤에 다시 보이고, 새 릴리스는 바로 보인다", () => {
    const state = noWindows(); state.folded = { release: R, at: 0 };
    expect(beat(state, at("main-window"), R, 1).notice).toBe(false);
    expect(beat(state, at("main-window"), "r-2.13.0", 2).notice).toBe(true);
    expect(beat(state, at("main-window"), R, FOLD_MS).notice).toBe(true);
  });
  test("바쁜 창의 까닭과 확인할 수 없는 창을 구분한다", () => {
    const state = noWindows();
    beat(state, at("main-window", { held: "보내는 중인 말이 있습니다" }), null, 0);
    beat(state, at("popout-notes", { shell: "popout", app: "notes" }), null, 0);
    beat(state, at("popout-hidden", { shell: "popout", app: "files", visible: false }), null, 0);
    expect(heldBy(state, 1000)).toEqual({ held: [{ app: null, reason: "보내는 중인 말이 있습니다" }], unsure: [] });
    expect(heldBy(state, LEASE_MS).unsure).toEqual([{ app: "notes" }]);
    expect(heldBy(state, HIDDEN_MS + 1)).toEqual({ held: [], unsure: [] });
  });
});

test("알림은 왼쪽 아래 16px에 놓고, 겹치는 것이 있으면 그 위로 올린다", () => {
  const size = { width: 320, height: 120 }, screen = { width: 1200, height: 800 }, base = { left: 16, bottom: 16 };
  expect(noticeBottom(size, screen, [], base)).toBe(16);
  // 오른쪽에 떨어져 있는 독바는 상관없다.
  expect(noticeBottom(size, screen, [{ left: 340, right: 900, top: 720, bottom: 790 }], base)).toBe(16);
  expect(noticeBottom(size, screen, [{ left: 200, right: 900, top: 720, bottom: 790 }], base)).toBe(88);
  // 독바 위로 올렸더니 입력창과 겹치면 그 위로 한 번 더 올린다.
  expect(noticeBottom(size, screen, [{ left: 200, right: 900, top: 720, bottom: 790 }, { left: 0, right: 500, top: 600, bottom: 700 }], base)).toBe(208);
  // 화면을 거의 채운 편집 칸은 피할 수 없고, 올릴 자리가 없으면 제자리에 둔다.
  expect(noticeBottom(size, screen, [{ left: 0, right: 1200, top: 100, bottom: 800 }], base)).toBe(16);
  expect(noticeBottom(size, { width: 320, height: 200 }, [{ left: 0, right: 320, top: 110, bottom: 200 }], base)).toBe(16);
});

test("브라우저 모드도 서명이 맞고 본 것보다 새 운영 목록만 연다", async () => {
  const envelope = seal(index, key);
  expect((await openSigned(envelope, 0, key.keys)).current).toBe("r-2.12.0");
  const code = (work: Promise<unknown>) => work.then(() => "열림", (error: ReleaseError) => error.code);
  expect(await code(openSigned(envelope, 2, key.keys))).toBe("STALE");
  expect(await code(openSigned(envelope, 0, testKey().keys))).toBe("SIGNATURE");
  expect(await code(openSigned(seal({ ...index, environment: "staging" as "production" }, key), 0, key.keys))).toBe("ENVIRONMENT");
  expect(await code(openSigned("<html>", 0, key.keys))).toBe("FORMAT");
});
