import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MIGRATION_FILES } from "../src/storage/migration-files";
import { unpackNative, verifyIntegrity } from "../src/storage/managed-postgres";

const root = path.join(import.meta.dir, "..");

test("서버의 스키마 SQL이 relay.exe에도 빠짐없이 묶인다", () => {
  const files = readdirSync(path.join(root, "server/drizzle")).filter((name) => name.endsWith(".sql"));
  expect(Object.keys(MIGRATION_FILES).sort()).toEqual(["meta/_journal.json", ...files].sort());
  for (const name of files) expect(MIGRATION_FILES[name]).toBe(readFileSync(path.join(root, "server/drizzle", name), "utf8"));
});

describe("PostgreSQL 배포물", () => {
  const entry = (name: string, text: string) => {
    const body = Buffer.from(text);
    const head = Buffer.alloc(512); head.write(name, 0); head.write("0000755\0", 100); head.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124); head.write("0", 156);
    return Buffer.concat([head, body, Buffer.alloc((512 - body.length % 512) % 512)]);
  };
  const pack = (...entries: Buffer[]) => Bun.gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
  test("native 폴더만 풀고 밖을 가리키는 이름과 다른 해시를 거절한다", () => {
    const target = mkdtempSync(path.join(tmpdir(), "relay-unpack-"));
    try {
      unpackNative(pack(entry("package/package.json", "{}"), entry("package/native/bin/postgres", "실행")), target);
      expect(readFileSync(path.join(target, "bin/postgres"), "utf8")).toContain("실");
      expect(existsSync(path.join(target, "package.json"))).toBe(false);
      expect(() => unpackNative(pack(entry("package/native/../../evil", "x")), target)).toThrow("폴더 밖");
      expect(() => unpackNative(pack(entry("package/readme", "x")), target)).toThrow("실행 파일이 없습니다");
      expect(verifyIntegrity(Buffer.from("x"), "sha512-AAAA")).toBe(false);
    } finally { rmSync(target, { recursive: true, force: true }); }
  });
});

// 진짜 PostgreSQL이 있어야 하는 시험. RELAY_TEST_PG_URL(관리자 주소)이 없으면 건너뛴다.
const ADMIN = process.env.RELAY_TEST_PG_URL?.trim();
describe.skipIf(!ADMIN)("이 PC의 데이터 서비스(직접 설치한 PostgreSQL)", () => {
  const database = `relay_test_${randomBytes(8).toString("hex")}`;
  let directory: string, url: string;
  const relay = async (args: string[], extra: Record<string, string> = {}, input = "") => {
    const child = Bun.spawn([process.execPath, "run", path.join(root, "src/index.ts"), "--data-dir", directory, ...args], { cwd: root, stdin: new Blob([input]), stdout: "pipe", stderr: "pipe", windowsHide: true,
      env: { ...process.env, HOME: directory, USERPROFILE: directory, CLAUDE_CODE_SESSION_ID: "", RELAY_NO_GIT: "1", ...extra } });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { out, err, code };
  };
  const admin = async (sql: string) => { const { SQL } = await import("bun"); const db = new SQL(ADMIN!); try { await db.unsafe(sql); } finally { await db.close(); } };
  beforeAll(async () => {
    directory = mkdtempSync(path.join(tmpdir(), "relay-local-한글 "));
    await admin(`CREATE DATABASE ${database}`);
    const target = new URL(ADMIN!); target.pathname = `/${database}`; url = target.toString();
  });
  afterAll(async () => { await relay(["storage", "stop"]); await admin(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`); rmSync(directory, { recursive: true, force: true }); });

  test("준비 → 사용 → 멈춤 → 저절로 켜짐, SQLite 파일은 생기지 않는다", async () => {
    expect((await relay(["storage", "setup", "--database-url-env", url])).err).toContain("환경 변수의 이름");
    const setup = await relay(["storage", "setup", "--database-url-env", "PGTEST", "--json"], { PGTEST: url });
    expect(setup.code, setup.err).toBe(0);
    expect(setup.out + setup.err).not.toContain(url);
    expect((await relay(["storage", "activate"])).code).toBe(0);
    expect(JSON.parse((await relay(["storage", "status", "--json"])).out)).toMatchObject({ general: "pc-postgres", chat: "pc-postgres", epoch: 1, local: { running: true, runtime: "existing", problem: null } });
    const recorded = await relay(["record", "--provider", "openai", "--agent", "codex", "--session-id", "pg-1", "--summary", "첫 요약 🙂"]);
    expect(recorded.code, recorded.err).toBe(0);
    await relay(["storage", "stop"]);
    // 훅은 서비스를 기다리지 않고 대기열에 남긴다.
    const hook = await relay(["hook", "claude"], {}, JSON.stringify({ session_id: "pg-hook", cwd: root, source: "startup" }));
    expect(hook.out).toContain("pg-hook");
    expect(readdirSync(path.join(directory, "outbox-local")).filter((name) => name.endsWith(".json"))).toHaveLength(1);
    expect((await relay(["memo", "write", "--title", "한글 메모", "--body", "본문"])).code).toBe(0);
    await relay(["outbox", "flush"]);
    const list = JSON.parse((await relay(["list", "--json"])).out) as { items: { providerSessionId: string; summary: string }[] };
    expect(list.items.map((item) => item.providerSessionId).sort()).toEqual(["pg-1", "pg-hook"]);
    expect(readdirSync(directory).filter((name) => name.startsWith("relay.db"))).toEqual([]);
  }, 60_000);

  test("다른 사람의 테이블이 있는 DB는 쓰지 않고, 토큰 없이는 읽지 못한다", async () => {
    const service = JSON.parse(readFileSync(path.join(directory, "local/service.json"), "utf8")) as { port: number; token: string };
    const base = `http://127.0.0.1:${service.port}/api/v1`;
    expect((await fetch(`${base}/notes`)).status).toBe(401);
    expect((await fetch(`${base}/notes`, { headers: { Authorization: `Bearer ${service.token}`, Origin: "https://evil.example" } })).status).toBe(403);
    expect((await fetch(`${base}/files?path=/`, { headers: { Authorization: `Bearer ${service.token}` } })).status).toBe(404);
    const other = `relay_test_${randomBytes(8).toString("hex")}`;
    await admin(`CREATE DATABASE ${other}`);
    const target = new URL(ADMIN!); target.pathname = `/${other}`;
    const fresh = mkdtempSync(path.join(tmpdir(), "relay-other-")), before = directory;
    try {
      const { SQL } = await import("bun"); const db = new SQL(target.toString()); await db.unsafe("CREATE TABLE mine(id int)"); await db.close();
      directory = fresh;
      const result = await relay(["storage", "setup", "--database-url-env", "PGTEST"], { PGTEST: target.toString() });
      expect(result.code).not.toBe(0); expect(result.err).toContain("Relay가 만들지 않은 테이블");
    } finally { directory = before; rmSync(fresh, { recursive: true, force: true }); await admin(`DROP DATABASE IF EXISTS ${other} WITH (FORCE)`); }
  }, 60_000);
});
