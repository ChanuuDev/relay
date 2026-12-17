import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { claim, claimDatabase, type MarkClient } from "../src/db/environment.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";
import { testApp } from "./helpers.js";

const refused = { code: "ENVIRONMENT_MISMATCH" };
const noteOf = async (client: MarkClient) => (await client.query("SELECT shobj_description(oid, 'pg_database') AS note FROM pg_database WHERE datname = current_database()")).rows[0]!.note;

describe("서버 환경", () => {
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
    const admin = new pg.Client({ connectionString: TEST_PG_URL! }), name = `relay_test_${"e".repeat(16)}`;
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
