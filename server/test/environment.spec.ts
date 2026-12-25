import { PGlite } from "@electric-sql/pglite";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { claim, claimDatabase, type MarkClient } from "../src/db/environment.js";
import { HolidaysService } from "../src/holidays/holidays.service.js";
import { NotifyService } from "../src/notify/notify.service.js";
import { createVapidKeys } from "../src/notify/web-push.js";
import { BOT, FakePc } from "./chat-kit.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";
import { testApp } from "./helpers.js";

const refused = { code: "ENVIRONMENT_MISMATCH" };
const noteOf = async (client: MarkClient) => (await client.query("SELECT shobj_description(oid, 'pg_database') AS note FROM pg_database WHERE datname = current_database()")).rows[0]!.note;

const blueprint = {
  id: "bp_env_1", slug: "env-check", title: "환경 시험", description: "", project: null, createdAt: 100, updatedAt: 200,
  graph: { version: 1, nodes: [{ id: "out", type: "output", x: 0, y: 0, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid" } }], edges: [] },
};
/** 같은 요청을 환경마다 보내 바깥에 닿은 횟수를 센다: 푸시 · Webhook · 공휴일 API */
async function outwardCalls(config: Parameters<typeof testApp>[0]) {
  let hooks = 0;
  const hook = createServer((_request, response) => { hooks += 1; response.end("ok"); });
  await new Promise<void>((resolve) => hook.listen(0, "127.0.0.1", resolve));
  const t = await testApp({ holidayApiKey: "test-key", ...config });
  try {
    const pc = await new FakePc(t).connect(), notify = t.app.get(NotifyService);
    let pushes = 0;
    notify.transport = async () => { pushes += 1; return { status: 201 }; };
    const keys = { p256dh: createVapidKeys().publicKey, auth: Buffer.alloc(16, 7).toString("base64url") };
    expect((await t.post("/api/v1/notifications/endpoints", { kind: "webpush", installId: "phone-install-0001", label: "휴대폰", timeZone: "Asia/Seoul", prefs: {}, subscription: { endpoint: "https://push.example.net/send/1", keys } })).status).toBe(200);
    expect((await pc.post("/api/v1/execution/open", { requestId: "env_r1", kind: "schedule", adapterId: "native", targetId: `native:${BOT}`, botId: BOT, title: "예약", text: "보고서", threadId: null, deliveryId: null, keep: false,
      schedule: { id: "sch_env", plannedAt: Date.UTC(2026, 11, 17) } })).status).toBe(200);
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    await pc.event(plan, 2, pc.settled(plan, "끝"));
    await notify.sweep();
    const states = [...new Set((await t.db.execute(sql`SELECT state FROM notify_deliveries`) as unknown as { rows: { state: string }[] }).rows.map((row) => row.state))];
    await t.post("/api/v1/blueprints", { upserts: [blueprint], deletes: [] }).expect(200);
    const profile = (await t.post("/api/v1/bots/profiles", { upsert: { adapterId: "webhook", name: "바깥 봇", description: "", url: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/hook` } }).expect(200)).body.profile.id;
    const sent = (await t.post(`/api/v1/blueprints/${blueprint.id}/deliver`, { target: { adapterId: "webhook", targetId: `webhook:${profile}` } }).expect(200)).body.delivery;
    return { pushes, states, hooks, delivery: { state: sent.state, error: sent.error } };
  } finally { await t.close(); await new Promise<void>((resolve) => hook.close(() => resolve())); }
}

describe("서버 환경", () => {
  it("시험 서버는 켜 준 것만 바깥으로 보낸다", async () => {
    expect(loadConfig({ RELAY_STAGING_ALLOW: "push, external" }).stagingAllow).toEqual(["push", "external"]);
    expect(() => loadConfig({ RELAY_STAGING_ALLOW: "all" })).toThrow("RELAY_STAGING_ALLOW");
    const closed = await outwardCalls({ environment: "staging" });
    expect(closed).toMatchObject({ pushes: 0, states: ["cancelled"], hooks: 0, delivery: { state: "failed", error: "시험 서버에서는 Webhook을 부르지 않습니다." } });
    const open = await outwardCalls({ environment: "staging", stagingAllow: ["push", "external"] });
    expect(open).toMatchObject({ states: expect.arrayContaining(["sent"]), hooks: 1, delivery: { state: "sent" } });
    expect(open.pushes).toBeGreaterThan(0);
    // 운영은 이 설정과 관계없이 지금까지처럼 보낸다.
    expect(await outwardCalls({ environment: "production" })).toEqual(open);
    const t = await testApp({ environment: "staging", holidayApiKey: "test-key" });
    try { await expect(t.app.get(HolidaysService).sync()).rejects.toMatchObject({ code: "TRIAL_BLOCKED" }); } finally { await t.close(); }
  });

  it("비우면 운영이고, 모르는 값이면 뜨지 않는다", () => {
    expect(loadConfig({}).environment).toBe("production");
    expect(loadConfig({ RELAY_ENVIRONMENT: "staging" }).environment).toBe("staging");
    expect(() => loadConfig({ RELAY_ENVIRONMENT: "stagin" })).toThrow("RELAY_ENVIRONMENT");
  });

  it("health가 인증 없이 환경을 알린다", async () => {
    for (const environment of ["production", "staging"] as const) {
      const app = await testApp({ environment });
      try { expect((await app.raw.get("/api/v1/health")).body).toMatchObject({ kind: "relay-remote", environment }); } finally { await app.close(); }
    }
  });

  it("시험 서버는 빈 DB에만 표식을 붙이고, 자료가 있는 표식 없는 DB에는 연결하지 않는다", async () => {
    const empty = new PGlite(), used = new PGlite();
    try {
      await used.query("CREATE TABLE notes_meta (id int)");
      const before = await noteOf(used);
      await expect(claim(used, "staging", "trial-one")).rejects.toMatchObject(refused);
      // 운영은 확인만 하고 아무것도 쓰지 않는다.
      await claim(used, "production");
      expect(await noteOf(used)).toBe(before);

      await claim(empty, "staging", "trial-one");
      await empty.query("CREATE TABLE notes_meta (id int)");
      await claim(empty, "staging", "trial-one");
      await claim(empty, "staging");
      await expect(claim(empty, "staging", "trial-two")).rejects.toMatchObject(refused);
      await expect(claim(empty, "production")).rejects.toMatchObject(refused);
      await expect(claim(empty, "build")).rejects.toMatchObject(refused);
      expect(await noteOf(empty)).toBe("relay-environment:staging:trial-one");
    } finally { await empty.close(); await used.close(); }
  });

  it.skipIf(!TEST_PG_URL)("PostgreSQL 16: 스키마를 올린 DB는 시험 서버가 열지 않고, 표식은 DB에 남는다", async () => {
    const used = await temporaryPostgres();
    try {
      await expect(claimDatabase(used.url, "staging", "trial-one")).rejects.toMatchObject(refused);
      await claimDatabase(used.url, "production");
    } finally { await used.close(); }
    const admin = new pg.Client({ connectionString: TEST_PG_URL! }), name = `relay_test_${randomBytes(8).toString("hex")}`;
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${name}`);
      const target = new URL(TEST_PG_URL!); target.pathname = `/${name}`;
      await claimDatabase(target.toString(), "staging", "trial-one");
      await claimDatabase(target.toString(), "staging", "trial-one");
      await expect(claimDatabase(target.toString(), "production")).rejects.toMatchObject(refused);
    } finally { await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.end(); }
  });
});
