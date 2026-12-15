import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from "node:crypto";
import type { ExecutionPlan, NotifyNotice } from "@relay/core";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthService } from "../src/auth/auth.service.js";
import { NotifyService } from "../src/notify/notify.service.js";
import { createVapidKeys, encryptPush, pushHostAllowed, vapidHeader } from "../src/notify/web-push.js";
import { BOT, FakePc } from "./chat-kit.js";
import { testApp, type TestApp } from "./helpers.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";

const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();

/** 받는 기기 노릇: 표준 문서의 절차대로 본문을 푼다(보내는 쪽 구현과 따로 적었다). */
function receiver() {
  const pair = createECDH("prime256v1");
  pair.generateKeys();
  const auth = randomBytes(16);
  return {
    keys: { p256dh: pair.getPublicKey().toString("base64url"), auth: auth.toString("base64url") },
    open(body: Uint8Array): string {
      const data = Buffer.from(body), salt = data.subarray(0, 16), size = data[20]!, sender = data.subarray(21, 21 + size), sealed = data.subarray(21 + size);
      const input = hmac(hmac(auth, pair.computeSecret(sender)), Buffer.concat([Buffer.from("WebPush: info\0"), pair.getPublicKey(), sender, Buffer.from([1])]));
      const root = hmac(salt, input);
      const opener = createDecipheriv("aes-128-gcm", hmac(root, Buffer.from("Content-Encoding: aes128gcm\0\x01", "latin1")).subarray(0, 16), hmac(root, Buffer.from("Content-Encoding: nonce\0\x01", "latin1")).subarray(0, 12));
      opener.setAuthTag(sealed.subarray(sealed.length - 16));
      const plain = Buffer.concat([opener.update(sealed.subarray(0, sealed.length - 16)), opener.final()]);
      expect(plain.at(-1)).toBe(2);
      return plain.subarray(0, plain.length - 1).toString("utf8");
    },
  };
}

describe("Web Push 암호화와 서명", () => {
  it("RFC 8291 부록 A의 예와 같은 바이트를 낸다", () => {
    const body = encryptPush({ p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
      Buffer.from("When I grow up, I want to be a watermelon"), { salt: Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"), privateKey: Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url") });
    expect(body.toString("base64url")).toBe("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
  });

  it("받는 기기가 풀 수 있고, 서버의 서명은 공개키로 확인된다", () => {
    const device = receiver(), text = JSON.stringify({ v: 1, title: "작업 완료", body: "맡긴 작업이 끝났어요." });
    expect(device.open(encryptPush(device.keys, Buffer.from(text)))).toBe(text);
    const keys = createVapidKeys(), header = vapidHeader(keys, "https://push.example.net", "mailto:relay@example.com", 1_800_000_000_000);
    const [, token, shown] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    expect(shown).toBe(keys.publicKey);
    const [head, claims, signature] = token!.split(".");
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({ aud: "https://push.example.net", exp: 1_800_000_000 + 12 * 3600, sub: "mailto:relay@example.com" });
    const point = Buffer.from(keys.publicKey, "base64url");
    const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") } });
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))).toBe(true);
  });

  it("푸시 서비스처럼 보이지 않는 주소로는 보내지 않는다", () => {
    expect(pushHostAllowed("https://push.example.net/send/1")).toBe(true);
    for (const bad of ["http://push.example.net/a", "https://127.0.0.1/a", "https://localhost/a", "https://db.internal/a", "https://[::1]/a", "https://user:pw@push.example.net/a", "https://intranet/a"]) expect(pushHostAllowed(bad), bad).toBe(false);
  });
});

for (const [name, open] of [["PGlite", null], ["PostgreSQL", temporaryPostgres]] as const) describe.skipIf(open !== null && !TEST_PG_URL)(`작업 상태 알림 (${name})`, () => {
  let t: TestApp, pc: FakePc, notify: NotifyService;
  const APP = "desktop-app-0001", PHONE = "phone-install-0001";
  const pushed: { url: string; headers: Record<string, string>; notice: NotifyNotice }[] = [];
  let phone = receiver(), answer = 201;

  beforeEach(async () => {
    t = await testApp({}, open ? await open() : undefined);
    pc = await new FakePc(t).connect();
    notify = t.app.get(NotifyService);
    pushed.length = 0; phone = receiver(); answer = 201;
    notify.transport = async (url, init) => { if (answer < 300) pushed.push({ url, headers: init.headers, notice: JSON.parse(phone.open(init.body)) }); return { status: answer }; };
  });
  afterEach(async () => { await t.close(); });

  /** 이 PC의 Windows 앱에서 알림을 켠다. */
  const appOn = (prefs: Record<string, boolean> = {}) => pc.post("/api/v1/notifications/endpoints", { kind: "desktop", installId: APP, label: "PC", timeZone: "Asia/Seoul", prefs });
  /** 휴대폰에 설치한 PWA에서 알림을 켠다(PC를 거치지 않는다). */
  const phoneOn = (prefs: Record<string, boolean> = {}, via: Pick<FakePc, "post"> | TestApp = t, endpoint = "https://push.example.net/send/phone-1") =>
    via.post("/api/v1/notifications/endpoints", { kind: "webpush", installId: PHONE, label: "휴대폰", timeZone: "Asia/Seoul", prefs, subscription: { endpoint, keys: phone.keys } });
  /** Windows 앱이 받아 간 알림. */
  const taken = async (): Promise<NotifyNotice[]> => {
    const response = await pc.get(`/api/v1/notifications/feed?install=${APP}&wait=0`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response.body.items;
  };
  const rows = async (query: ReturnType<typeof sql>): Promise<Record<string, unknown>[]> => (await t.db.execute(query) as unknown as { rows: Record<string, unknown>[] }).rows;
  const count = async (where = sql`true`): Promise<number> => Number((await rows(sql`SELECT count(*)::int AS n FROM notify_events WHERE ${where}`))[0]!.n);
  const PLANNED = Date.UTC(2026, 11, 17, 0, 0, 0);
  const schedule = (requestId: string, extra: Record<string, unknown> = {}) => pc.post("/api/v1/execution/open", {
    requestId, kind: "schedule", adapterId: "native", targetId: `native:${BOT}`, botId: BOT, title: "예약: 주간 보고서", text: "보고서를 써 줘", threadId: null, deliveryId: null, keep: false,
    schedule: { id: "sch_weekly", plannedAt: PLANNED }, ...extra,
  });
  const working = (plan: ExecutionPlan, seq: number, queued = false) => pc.event(plan, seq, { kind: "progress", model: null, activity: { tools: seq, notes: [], errors: [], steps: [], ...(queued ? { queued: true } : {}) } });

  it("예약은 대기열에 머물면 0건, 실행기가 뜨면 시작 1건, 끝나면 완료 1건이다. 같은 대화의 다음 회차도 한 번씩이다", async () => {
    await appOn({ showTitle: true });
    const opened = await schedule("sch_r1");
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const plan = await pc.plan();
    expect(await pc.go(plan)).toBe(true);
    await working(plan, 1, true);
    expect(await taken()).toEqual([]);
    expect(await count()).toBe(0);

    await pc.event(plan, 2, pc.accepted(plan));
    await working(plan, 3);
    await working(plan, 4);
    const started = await taken();
    expect(started).toMatchObject([{ kind: "schedule_start", title: "예약 작업 시작" }]);
    expect(started[0]!.body).toContain("오전 9:00 예약 「주간 보고서」 작업을 시작했어요.");
    expect(started[0]!.id).toMatch(/^ntf_/);
    expect(started[0]!.id).not.toContain(plan.turnId);

    await pc.event(plan, 5, pc.settled(plan, "다 썼습니다"));
    const done = await taken();
    expect(done).toMatchObject([{ kind: "done", title: "작업 완료", tag: started[0]!.tag }]);
    expect(done[0]!.body).toContain("「주간 보고서」 작업이 끝났어요.");
    expect(await taken()).toEqual([]);

    // 같은 대화에서 도는 다음 회차.
    const next = await schedule("sch_r2", { threadId: plan.threadId, keep: true, schedule: { id: "sch_weekly", plannedAt: PLANNED + 7 * 86_400_000 } });
    expect(next.body.threadId).toBe(plan.threadId);
    const second = await pc.plan();
    await pc.go(second);
    await pc.event(second, 1, pc.accepted(second));
    await pc.event(second, 2, pc.settled(second, "이번 주도 썼습니다"));
    const again = await taken();
    expect(again.map((item) => item.kind)).toEqual(["done"]);
    expect(again[0]!.tag).not.toBe(started[0]!.tag);
    expect(await count()).toBe(4);
    expect(await count(sql`stage = 'start'`)).toBe(2);
  });

  it("끝이 먼저 정해지면 아직 받아 가지 않은 시작 알림은 주지 않는다", async () => {
    await appOn();
    await schedule("sch_c1");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    await pc.event(plan, 2, pc.settled(plan, "끝"));
    expect((await taken()).map((item) => item.kind)).toEqual(["done"]);
    const states = await rows(sql`SELECT d.state FROM notify_deliveries d JOIN notify_events e ON e.user_id = d.user_id AND e.id = d.event_id WHERE e.stage = 'start'`);
    expect(states).toEqual([{ state: "cancelled" }]);
  });

  it("수동 작업은 진행을 100번 알려도 끝에 1건이고, 같은 결과가 다시 와도 늘지 않는다. 작업명은 켠 기기에만 보인다", async () => {
    await appOn();
    const { thread } = await pc.start("정리해 줘");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    for (let seq = 2; seq <= 101; seq += 1) await working(plan, seq);
    expect(await count()).toBe(0);
    const settled = pc.settled(plan, "했습니다");
    await pc.event(plan, 102, settled);
    expect((await pc.report(plan, 102, settled)).body).toMatchObject({ applied: false });
    const items = await taken();
    expect(items).toMatchObject([{ kind: "done", title: "작업 완료" }]);
    expect(items[0]!.body).toMatch(/^맡긴 작업이 끝났어요\. · (오전|오후) \d{1,2}:\d{2}$/);
    expect(await count()).toBe(1);
    const target = await pc.post(`/api/v1/notifications/events/${items[0]!.id}/open`, { kind: "desktop", installId: APP });
    expect(target.body).toMatchObject({ kind: "done", threadId: thread.id, turnId: plan.turnId, gone: false });
    expect((await rows(sql`SELECT count(*)::int AS n FROM notify_deliveries WHERE opened_at IS NOT NULL`))[0]!.n).toBe(1);
  });

  it("멈추면 실제로 끝난 결과와 같은 알림 1건만 온다", async () => {
    await appOn();
    const { thread: { id } } = await pc.start("오래 걸리는 일");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    const stopping = t.post(`/api/v1/chats/${id}/stop`, { turnId: plan.turnId, runId: plan.runId }).then((response) => response);
    expect((await pc.claim(3_000)).controls).toMatchObject([{ kind: "stop" }]);
    expect(await taken()).toEqual([]);
    await pc.event(plan, 2, pc.settled(plan, "반쯤", { state: "stopped" }));
    await stopping;
    expect(await taken()).toMatchObject([{ kind: "stopped", title: "작업 중단" }]);
    expect(await count()).toBe(1);
  });

  it("끝을 모르는 동안에는 알리지 않고, 복구되어 끝나면 그 결과 1건만 알린다. 사람이 확인해 닫으면 실패 1건이다", async () => {
    await appOn();
    const { thread: { id } } = await pc.start("하나");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.settled(plan, "", { state: "interrupted", accepted: false, session: null }));
    expect(await count()).toBe(0);
    await pc.event(plan, 2, pc.settled(plan, "실은 끝났습니다"));
    expect((await taken()).map((item) => item.kind)).toEqual(["done"]);

    await t.post(`/api/v1/chats/${id}/messages`, { text: "둘" });
    const lost = await pc.plan();
    await pc.go(lost);
    await pc.event(lost, 1, pc.settled(lost, "", { state: "interrupted" }));
    expect(await taken()).toEqual([]);
    const now = (await t.get(`/api/v1/chats/${id}`)).body;
    await t.post(`/api/v1/chats/${id}/resolve`, { turnId: lost.turnId, runId: lost.runId, action: "acknowledge", expectedRouteVersion: now.thread.routeVersion });
    expect((await taken()).map((item) => item.kind)).toEqual(["failed"]);
    // 닫은 뒤에 늦게 온 성공은 알림을 더하지 않는다. 같은 작업에 완료와 실패가 함께 뜨지 않는다.
    await pc.event(lost, 2, pc.settled(lost, "너무 늦은 답"));
    expect(await taken()).toEqual([]);
    expect(await count()).toBe(2);
  });

  it("예약: 시작하지 못하면 시작 알림 없이 「예약 실행 실패」 1건, 돌다가 끊기면 실패 1건이다", async () => {
    await appOn({ showTitle: true });
    await schedule("sch_f1");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.settled(plan, "", { state: "failed", accepted: false, session: null, error: "에이전트를 띄우지 못했습니다." }));
    const failed = await taken();
    expect(failed).toMatchObject([{ kind: "schedule_failed", title: "예약 실행 실패" }]);
    expect(failed[0]!.body).toContain("오전 9:00 예약 「주간 보고서」 작업을 시작하지 못했어요.");
    expect(failed[0]!.body).not.toContain("띄우지 못했습니다");

    await schedule("sch_f2", { schedule: { id: "sch_weekly", plannedAt: PLANNED + 86_400_000 } });
    const second = await pc.plan();
    await pc.go(second);
    await pc.event(second, 1, pc.accepted(second));
    expect((await taken()).map((item) => item.kind)).toEqual(["schedule_start"]);
    await pc.event(second, 2, pc.settled(second, "", { state: "interrupted", error: null }));
    expect((await taken()).map((item) => item.kind)).toEqual(["failed"]);
    expect(await count(sql`kind = 'done'`)).toBe(0);
  });

  it("접수하기 전에 PC에서 실패한 예약 회차는 같은 회차 키로 한 번만 남고, 직접 누른 「지금 실행」은 시작을 알리지 않는다", async () => {
    await appOn();
    const body = { scheduleId: "sch_weekly", plannedAt: PLANNED, botId: BOT, title: "주간 보고서", threadId: null, error: "봇이 꺼져 있습니다.", at: Date.now() };
    expect((await pc.post("/api/v1/notifications/occurrences", body)).body).toEqual({ schemaVersion: 1, recorded: true });
    expect((await pc.post("/api/v1/notifications/occurrences", body)).body).toEqual({ schemaVersion: 1, recorded: false });
    expect((await t.post("/api/v1/notifications/occurrences", body)).status).toBe(400);
    expect(await taken()).toMatchObject([{ kind: "schedule_failed" }]);

    await schedule("sch_now", { schedule: null });
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    await pc.event(plan, 2, pc.settled(plan, "했습니다"));
    expect((await taken()).map((item) => item.kind)).toEqual(["done"]);
    expect(await count(sql`stage = 'start'`)).toBe(0);
  });

  it("고른 것만 받는다: 예약 시작을 끄면 시작은 오지 않고 결과만 온다", async () => {
    await appOn({ onStart: false });
    await schedule("sch_p1");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    expect(await taken()).toEqual([]);
    await pc.event(plan, 2, pc.settled(plan, "끝"));
    expect((await taken()).map((item) => item.kind)).toEqual(["done"]);
    expect((await pc.get(`/api/v1/notifications/config?kind=desktop&install=${APP}`)).body).toMatchObject({ publicKey: expect.stringMatching(/^B[A-Za-z0-9_-]{86}$/), endpoint: { kind: "desktop", prefs: { onStart: false, onDone: true, onFail: true, showTitle: false } } });
  });

  it("휴대폰에는 Web Push로 한 번 보낸다: 시작은 60초, 결과는 24시간 붙잡아 두고 같은 회차는 같은 Topic과 태그를 쓴다", async () => {
    expect((await phoneOn({ showTitle: true })).status).toBe(200);
    await schedule("sch_w1");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    expect(await notify.sweep()).toBe(1);
    await pc.event(plan, 2, pc.settled(plan, "끝"));
    expect(await notify.sweep()).toBe(1);
    expect(await notify.sweep()).toBe(0);
    expect(pushed.map((item) => item.notice.kind)).toEqual(["schedule_start", "done"]);
    const [start, done] = pushed;
    expect(start!.url).toBe("https://push.example.net/send/phone-1");
    expect(Number(start!.headers.TTL)).toBeGreaterThan(50);
    expect(Number(start!.headers.TTL)).toBeLessThanOrEqual(60);
    expect(Number(done!.headers.TTL)).toBeGreaterThan(86_000);
    expect(start!.headers.Topic).toBe(done!.headers.Topic);
    expect(start!.headers.Topic).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(start!.notice.tag).toBe(done!.notice.tag);
    expect(start!.headers.Authorization).toMatch(/^vapid t=[^,]+, k=B/);
    expect(done!.notice).toMatchObject({ v: 1, title: "작업 완료", id: expect.stringMatching(/^ntf_/) });
    expect(JSON.stringify(done!.notice)).not.toContain(plan.threadId);
  });

  it("늦은 시작 알림은 보내지 않고, 일시 오류는 간격을 두고 다시 보내며, 사라진 구독은 정리한다", async () => {
    await phoneOn();
    await schedule("sch_l1");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    // 발송 서버가 한동안 닿지 못했다.
    await t.db.execute(sql`UPDATE notify_deliveries SET expires_at = now() - interval '1 second'`);
    expect(await notify.sweep()).toBe(0);
    expect(await rows(sql`SELECT state FROM notify_deliveries`)).toEqual([{ state: "expired" }]);

    answer = 503;
    await pc.event(plan, 2, pc.settled(plan, "끝"));
    expect(await notify.sweep()).toBe(0);
    const [waiting] = await rows(sql`SELECT state, attempts, status, next_at > now() AS later FROM notify_deliveries WHERE state = 'pending'`);
    expect(waiting).toMatchObject({ state: "pending", attempts: 1, status: 503, later: true });
    expect(await notify.sweep()).toBe(0);
    answer = 201;
    // 저장소의 시각은 마이크로초까지 있어 지금과 같게 두면 서버의 밀리초 시각보다 늦을 수 있다. 분명히 지난 시각으로 둔다.
    await t.db.execute(sql`UPDATE notify_deliveries SET next_at = now() - interval '1 second' WHERE state = 'pending'`);
    expect(await notify.sweep()).toBe(1);
    expect(pushed.map((item) => item.notice.kind)).toEqual(["done"]);
    // 발송이 실패해도 작업의 결과는 그대로다.
    expect((await t.get(`/api/v1/chats/${plan.threadId}`)).body.messages.at(-1)).toMatchObject({ state: "done", text: "끝" });

    answer = 410;
    const { thread } = await pc.start("하나 더");
    await pc.run("했습니다");
    expect(await notify.sweep()).toBe(0);
    expect((await rows(sql`SELECT count(*)::int AS n FROM notify_endpoints`))[0]!.n).toBe(0);
    expect(thread.id).toBeTruthy();
  });

  it("같은 PC의 Windows 앱과 PWA는 한 곳으로만 보내고, 다른 휴대폰에는 따로 보낸다", async () => {
    await appOn();
    // 이 PC의 Relay를 거쳐 등록한 PWA(같은 기기)와, 서버에 바로 등록한 휴대폰.
    const samePc = await pc.post("/api/v1/notifications/endpoints", { kind: "webpush", installId: "pc-pwa-install-01", label: "PC의 PWA", timeZone: "Asia/Seoul", subscription: { endpoint: "https://push.example.net/send/pc-pwa", keys: phone.keys } });
    expect(samePc.body.endpoint.deviceId).toBe(pc.deviceId);
    expect((await phoneOn()).body.endpoint.deviceId).toBeNull();

    // 앱이 꺼져 있다(받으러 온 적이 없다): 그 PC에는 PWA로 보낸다.
    await pc.start("하나");
    await pc.run("했습니다");
    expect(await notify.sweep()).toBe(2);
    expect(pushed.map((item) => item.url).sort()).toEqual(["https://push.example.net/send/pc-pwa", "https://push.example.net/send/phone-1"]);
    expect(await taken()).toEqual([]);

    // 앱이 떠 있다(방금 받으러 왔다): 그 PC에는 앱으로만 보낸다.
    pushed.length = 0;
    await pc.start("둘");
    await pc.run("했습니다");
    expect(await notify.sweep()).toBe(1);
    expect(pushed.map((item) => item.url)).toEqual(["https://push.example.net/send/phone-1"]);
    expect((await taken()).map((item) => item.kind)).toEqual(["done"]);
    // 받아 간 알림은 다시 주지 않는다(창이 여럿이어도 한 번만 뜬다).
    expect(await taken()).toEqual([]);
  });

  it("알림을 끄거나 토큰을 폐기하면 더 보내지 않고, 지워진 채팅의 알림은 목록으로 안내한다", async () => {
    await appOn();
    await phoneOn();
    const { thread } = await pc.start("하나");
    await pc.run("했습니다");
    const [first] = await taken();
    expect((await t.post("/api/v1/notifications/endpoints/remove", { kind: "webpush", installId: PHONE })).body).toEqual({ schemaVersion: 1, removed: true });
    expect(await notify.sweep()).toBe(0);
    expect(pushed).toEqual([]);

    await t.post(`/api/v1/chats/${thread.id}/delete`, {});
    expect((await t.post(`/api/v1/notifications/events/${first!.id}/open`, {})).body).toMatchObject({ threadId: null, gone: true });
    expect((await t.post("/api/v1/notifications/events/ntf_unknown000000/open", {})).status).toBe(404);

    await phoneOn();
    const auth = t.app.get(AuthService);
    const [token] = await auth.listTokens(t.userId);
    await auth.revokeToken(t.userId, token!.id);
    expect((await rows(sql`SELECT count(*)::int AS n FROM notify_endpoints`))[0]!.n).toBe(0);
  });

  it("같은 구독을 다시 등록하면 한 줄로 남고, 푸시 주소가 아닌 값은 받지 않는다", async () => {
    await phoneOn();
    const again = await t.post("/api/v1/notifications/endpoints", { kind: "webpush", installId: "phone-reinstalled-02", subscription: { endpoint: "https://push.example.net/send/phone-1", keys: phone.keys } });
    expect(again.status).toBe(200);
    expect(await rows(sql`SELECT install_id FROM notify_endpoints`)).toEqual([{ install_id: "phone-reinstalled-02" }]);
    expect((await phoneOn({}, t, "https://127.0.0.1/steal")).status).toBe(400);
    expect((await phoneOn({}, t, "http://push.example.net/plain")).status).toBe(400);
    expect((await t.post("/api/v1/notifications/endpoints", { kind: "desktop", installId: APP })).status).toBe(400);
  });
});
