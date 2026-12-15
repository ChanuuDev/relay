import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NOTIFY_DEFAULT_PREFS, type NotifyOccurrenceInput } from "@relay/core";
import { RelayError } from "../src/errors";
import { serveNotify } from "../src/notify/api";
import { LocalNotify } from "../src/notify/local";
import { NoticeOutbox } from "../src/notify/outbox";

/* 로컬 전용 설정의 작업 상태 알림과, 접수 전 실패를 저장소에 알리는 보관함. 저장소 쪽 규칙은 server/test/notify.spec.ts가 본다. */

const folders: string[] = [];
const folder = () => { const made = mkdtempSync(path.join(os.tmpdir(), "relay-notify-")); folders.push(made); return made; };
afterEach(() => { for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true }); });

const PLANNED = Date.UTC(2026, 11, 16, 0, 0, 0);
const schedule = { id: "sch_weekly", title: "예약: 주간 보고서", botId: "bot_a", threadId: "thr_1" };
const run = (id: string, state: string, more: Record<string, unknown> = {}) => ({ id, kind: "schedule", botId: "bot_a", threadId: "thr_1", state, ...more });
const desktop = { kind: "desktop" as const, installId: "this-pc-app-1", label: "Windows 앱", timeZone: "Asia/Seoul", prefs: NOTIFY_DEFAULT_PREFS, subscription: null };

function local(clock = { at: PLANNED }, titles: Record<string, string> = { thr_1: "주간 보고서 채팅" }) {
  return new LocalNotify(path.join(folder(), "notify.json"), { now: () => clock.at, title: (id) => titles[id] ?? null });
}

test("예약 회차는 시작 한 번과 끝 한 번만 알리고, 같은 일이 다시 와도 늘지 않는다", async () => {
  const notify = local();
  await notify.register(desktop);
  notify.scheduled("run_1", schedule, PLANNED);
  notify.started(run("run_1", "running"));
  notify.started(run("run_1", "running"));
  const first = (await notify.feed("x", 0)).items;
  expect(first.map((item) => item.kind)).toEqual(["schedule_start"]);
  expect(first[0]!.title).toBe("예약 작업 시작");
  // 작업명 표시를 켜지 않았으면 제목을 싣지 않는다.
  expect(first[0]!.body).not.toContain("주간 보고서");
  notify.ended(run("run_1", "done", { accepted: true }));
  notify.ended(run("run_1", "done", { accepted: true }));
  const second = (await notify.feed("x", 0)).items;
  expect(second.map((item) => item.kind)).toEqual(["done"]);
  // 시작과 결과는 같은 회차로 묶인다.
  expect(second[0]!.tag).toBe(first[0]!.tag);
  // 받아 간 알림은 다시 주지 않는다.
  expect((await notify.feed("x", 0)).items).toEqual([]);
});

test("직접 맡긴 일은 끝났을 때 한 번만 알리고 시작은 알리지 않는다", async () => {
  const notify = local();
  await notify.register({ ...desktop, prefs: { ...NOTIFY_DEFAULT_PREFS, showTitle: true } });
  notify.started(run("run_2", "running", { kind: "chat" }));
  expect((await notify.feed("x", 0)).items).toEqual([]);
  notify.ended(run("run_2", "stopped", { kind: "chat" }));
  const items = (await notify.feed("x", 0)).items;
  expect(items.map((item) => item.kind)).toEqual(["stopped"]);
  expect(items[0]!.body).toContain("주간 보고서 채팅");
});

test("실행기가 뜨지 못한 예약 회차는 시작 없이 예약 실행 실패 한 건이다", async () => {
  const notify = local();
  await notify.register(desktop);
  notify.scheduled("run_3", schedule, PLANNED);
  notify.ended(run("run_3", "failed"));
  expect((await notify.feed("x", 0)).items.map((item) => item.kind)).toEqual(["schedule_failed"]);
  // 실행을 만들기도 전에 실패한 회차도 같은 회차라면 한 건이다.
  notify.scheduleFailed(schedule, PLANNED);
  expect((await notify.feed("x", 0)).items).toEqual([]);
  notify.scheduleFailed(schedule, PLANNED + 3_600_000);
  expect((await notify.feed("x", 0)).items.map((item) => item.kind)).toEqual(["schedule_failed"]);
});

test("끝이 먼저 정해지면 받아 가지 않은 시작은 주지 않고, 오래된 시작도 주지 않는다", async () => {
  const clock = { at: PLANNED }, notify = local(clock);
  await notify.register(desktop);
  notify.scheduled("run_4", schedule, PLANNED);
  notify.started(run("run_4", "running"));
  notify.ended(run("run_4", "failed", { accepted: true }));
  expect((await notify.feed("x", 0)).items.map((item) => item.kind)).toEqual(["failed"]);
  notify.scheduled("run_5", schedule, PLANNED + 60_000);
  notify.started(run("run_5", "running"));
  clock.at += 61_000;
  expect((await notify.feed("x", 0)).items).toEqual([]);
});

test("꺼 둔 종류와 받지 않는 동안의 일은 알리지 않는다", async () => {
  const notify = local();
  notify.ended(run("run_6", "done", { kind: "chat" }));
  await notify.register({ ...desktop, prefs: { ...NOTIFY_DEFAULT_PREFS, onStart: false } });
  expect((await notify.feed("x", 0)).items).toEqual([]);
  notify.scheduled("run_7", schedule, PLANNED);
  notify.started(run("run_7", "running"));
  expect((await notify.feed("x", 0)).items).toEqual([]);
  notify.ended(run("run_7", "done", { accepted: true }));
  expect((await notify.feed("x", 0)).items.map((item) => item.kind)).toEqual(["done"]);
  await notify.remove("desktop");
  notify.ended(run("run_8", "done", { kind: "chat" }));
  await notify.register(desktop);
  expect((await notify.feed("x", 0)).items).toEqual([]);
});

test("기다리던 요청은 새 알림이 생기면 바로 돌아오고, 기록은 다시 띄워도 남는다", async () => {
  const file = path.join(folder(), "notify.json");
  const notify = new LocalNotify(file, { title: () => "채팅" });
  await notify.register(desktop);
  const waiting = notify.feed("x", 20_000);
  notify.ended(run("run_9", "done", { kind: "chat" }));
  const { items } = await waiting;
  expect(items.map((item) => item.kind)).toEqual(["done"]);
  const again = new LocalNotify(file, { title: (id) => (id === "thr_1" ? "채팅" : null) });
  expect((await again.config("desktop")).endpoint?.prefs).toEqual(NOTIFY_DEFAULT_PREFS);
  expect(await again.open(items[0]!.id)).toMatchObject({ threadId: "thr_1", gone: false });
  // 채팅이 지워졌으면 갈 곳 없이 목록으로 보낸다.
  expect(await new LocalNotify(file, { title: () => null }).open(items[0]!.id)).toMatchObject({ threadId: null, gone: true });
  expect(again.open("ntf_unknown00")).rejects.toMatchObject({ httpStatus: 404 });
});

test("화면 API는 정한 경로와 방식만 받고, 로컬 전용 설정은 휴대폰 구독을 거절한다", async () => {
  const notify = local();
  expect(await serveNotify(notify, "GET", "/api/v1/notifications/occurrences", {}, null)).toBeNull();
  expect(serveNotify(notify, "POST", "/api/v1/notifications/config", { kind: "desktop", install: "this-pc-app-1" }, null)).rejects.toMatchObject({ httpStatus: 405 });
  expect(serveNotify(notify, "GET", "/api/v1/notifications/config", { kind: "desktop", install: "../x" }, null)).rejects.toBeInstanceOf(RelayError);
  const saved = await serveNotify(notify, "POST", "/api/v1/notifications/endpoints", {}, { kind: "desktop", installId: "this-pc-app-1", label: "Windows 앱", timeZone: "Asia/Seoul", prefs: NOTIFY_DEFAULT_PREFS });
  expect(saved).toMatchObject({ status: 200, body: { endpoint: { kind: "desktop" } } });
  expect(serveNotify(notify, "POST", "/api/v1/notifications/endpoints", {}, {
    kind: "webpush", installId: "phone-install-1", label: "Android", timeZone: "Asia/Seoul", prefs: NOTIFY_DEFAULT_PREFS,
    subscription: { endpoint: "https://push.example.com/send/abc", keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj9_xHTnOHYjdbbs", auth: "tBHItJI5svbpez7KI4CCXg" } },
  })).rejects.toMatchObject({ httpStatus: 409 });
  expect(await serveNotify(notify, "GET", "/api/v1/notifications/feed", { install: "this-pc-app-1", wait: "0" }, null)).toMatchObject({ status: 200, body: { items: [] } });
  expect(await serveNotify(notify, "POST", "/api/v1/notifications/endpoints/remove", {}, { kind: "desktop", installId: "this-pc-app-1" })).toMatchObject({ body: { removed: true } });
});

test("접수 전에 실패한 회차는 저장소에 닿을 때까지 남겨 두고, 닿으면 지운다", async () => {
  const file = path.join(folder(), "notify-outbox.json"), sent: unknown[] = [];
  let mode: "down" | "up" | "refused" = "down";
  const link = { call: async <T>(_path: string, body?: unknown) => {
    if (mode === "down") throw new RelayError("REMOTE_UNREACHABLE", "닿지 않습니다.", 4, 503);
    if (mode === "refused") throw new RelayError("INVALID_ARGUMENT", "받을 수 없습니다.", 2, 400);
    sent.push(body);
    return {} as T;
  } };
  const item = (plannedAt: number): NotifyOccurrenceInput => ({ scheduleId: "sch_weekly", plannedAt, botId: "bot_a", title: "주간 보고서", threadId: null, error: "실행기를 찾지 못했습니다.", at: plannedAt + 1 });
  const outbox = new NoticeOutbox(file, link as never);
  await outbox.add(item(PLANNED));
  await outbox.add(item(PLANNED));
  outbox.stop();
  expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(1);
  mode = "up";
  // 프로세스가 다시 떠도 파일에서 이어 보낸다.
  const next = new NoticeOutbox(file, link as never);
  await next.flush();
  expect(sent).toEqual([item(PLANNED)]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
  // 저장소가 받지 않겠다고 한 것은 다시 보내지 않는다.
  mode = "refused";
  await next.add(item(PLANNED + 1_000));
  next.stop();
  expect(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []).toEqual([]);
});
