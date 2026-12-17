import { afterEach, beforeEach, expect, test } from "bun:test";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import baseline from "../scripts/release/baseline.json";
import { fixesIn, notesFor, sourceHash } from "../scripts/release/components";
import { approvedFile, breakingStatements, changedComponents, COMPONENTS, currentRelease, emptyIndex, judge, offerFor, openIndex, publish, sealIndex, sha256, withdraw,
  type Candidate, type Component, type ComponentName, type ReleaseIndex, type ReleaseKey } from "../src/release/manifest";
import { cleanup, root, temporary } from "./helpers";

let dir: string;
beforeEach(() => { dir = temporary(); });
afterEach(() => cleanup(dir));

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const secret = pair.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const jwk = createPublicKey(pair.publicKey.export({ type: "spki", format: "pem" }) as string).export({ format: "jwk" }) as { n: string; e: string };
// 배포하는 공개키와 같은 꼴(보통 base64)로 둔다. PowerShell 문지기와 앱이 같은 파일을 읽는다.
const plain = (value: string) => Buffer.from(value, "base64url").toString("base64");
const keys: ReleaseKey[] = [{ id: "test", n: plain(jwk.n), e: plain(jwk.e) }];

const at = "2026-12-17T00:00:00.000Z";
const commit = (seed: string) => sha256(seed).slice(0, 40);
function candidate(version: string, change: Partial<Record<ComponentName, string>> = {}, extra: Partial<Candidate> = {}): Candidate {
  const id = extra.id ?? `c-${version}-${commit(version).slice(0, 12)}-1`;
  const component = (name: ComponentName): Component => ({ version, build: `${name}-${change[name] ?? "base"}`, source: change[name] ?? "base", candidate: id,
    ...(name === "api" ? { digest: `sha256:${sha256(`${version}${name}`)}` } : { files: [{ name: `${name}-${version}.bin`, sha256: sha256(`${version}${name}`), size: 100 }] }) });
  return { schemaVersion: 1, id, kind: "regular", commit: commit(version), version, createdAt: at, components: Object.fromEntries(COMPONENTS.map((name) => [name, component(name)])) as Candidate["components"],
    database: { migrations: ["0001.sql"], breaking: [] }, clients: { minimum: "2.10.0", upgradeFrom: "2.10.0" }, fixes: [], notes: ["바뀐 점"], touched: { server: true, client: true }, verification: [], ...extra };
}
const released = (index: ReleaseIndex, item: Candidate, scope: ComponentName[] = [...COMPONENTS], reason: string | null = null) => publish(index, item, { scope, at, reason });
const first = () => released(emptyIndex(), candidate("2.12.0"));
const codes = (item: Candidate, index: ReleaseIndex, scope: ComponentName[] = [...COMPONENTS], required: string[] = [], expected = index.current) => judge(item, index, { scope, required, expected }).map((problem) => problem.code);

test("운영 목록은 서명이 맞고 운영용이며 본 것보다 새것일 때만 열린다", () => {
  const index = first(), envelope = sealIndex(index, "test", secret);
  expect(openIndex(envelope, keys)).toEqual(index);
  const forged = JSON.parse(envelope) as { payload: string };
  forged.payload = Buffer.from(JSON.stringify({ ...index, sequence: 99 })).toString("base64");
  expect(() => openIndex(JSON.stringify(forged), keys)).toThrow("서명");
  expect(() => openIndex(envelope, [{ ...keys[0]!, id: "other" }])).toThrow("서명");
  expect(() => openIndex(sealIndex({ ...index, environment: "staging" as "production" }, "test", secret), keys)).toThrow("운영용");
  expect(() => openIndex(envelope, keys, { atLeast: 2 })).toThrow("오래된");
  expect(() => openIndex("<html>", keys)).toThrow("읽을 수 없습니다");
  expect(() => openIndex(sealIndex({ ...index, current: "r-9.9.9" }, "test", secret), keys)).toThrow("목록에 없습니다");
});

test("공개된 릴리스가 이 기기의 구성을 실제로 바꿀 때만 권한다", () => {
  const index = first();
  expect(offerFor(index, { cli: "2.11.1", app: "2.11.1" })).toMatchObject({ version: "2.12.0", from: "2.11.1", components: ["cli", "app"], size: 100, blocked: null });
  expect(offerFor(index, { cli: "2.11.1" })).toMatchObject({ components: ["cli"] });
  expect(offerFor(index, { cli: "2.12.0", app: "2.12.0" })).toBeNull();
  // 긴급 수정이 든 상위 버전을 쓰고 있으면 옛 버전을 권하지 않는다.
  expect(offerFor(index, { cli: "2.13.0", app: "2.13.0" })).toBeNull();
  expect(offerFor(index, { cli: "2.9.0", app: "2.12.0" })?.blocked).toContain("2.10.0보다 오래된");
  // 서버만 고친 긴급 패치는 PC에 설치 알림을 내지 않고, 화면도 그대로다.
  const server = released(index, candidate("2.12.1", { api: "fix" }, { kind: "hotfix", fixes: ["login-loop"] }), ["api"], "로그인이 풀리던 오류");
  expect(offerFor(server, { cli: "2.12.0", app: "2.12.0" })).toBeNull();
  expect(offerFor(server, { web: { version: "2.12.0", build: "web-base" } })).toBeNull();
  // 화면만 있는 기기는 화면 빌드를 견준다.
  expect(offerFor(released(index, candidate("2.12.1", { web: "new" }), ["web"]), { web: { version: "2.12.0", build: "web-base" } })).toMatchObject({ components: ["web"], version: "2.12.1" });
  expect(offerFor(withdraw(index, "r-2.12.0", "오류", at), { cli: "2.11.1" })).toBeNull();
});

test("기준이 바뀌었거나 번호가 겹치거나 확인 기록이 없으면 공개하지 않는다", () => {
  const index = first(), next = candidate("2.13.0");
  expect(codes(next, index)).toEqual([]);
  expect(codes(next, index, [...COMPONENTS], [], "r-2.11.1")).toEqual(["BASE_MOVED"]);
  expect(codes(candidate("2.12.0"), index)).toEqual(["VERSION_USED", "VERSION_ORDER"]);
  expect(codes(candidate("2.11.9"), index)).toContain("COMPONENT_ORDER");
  expect(codes(next, index, ["app"])).toEqual(["SPLIT_DEVICE"]);
  expect(codes(next, index, [])).toEqual(["EMPTY"]);
  expect(codes(next, index, [...COMPONENTS], ["upgrade"])).toEqual(["UNVERIFIED"]);
  const record = (passed: boolean, against: string | null) => ({ name: "upgrade", passed, against, at });
  expect(codes({ ...next, verification: [record(true, "r-2.12.0")] }, index, [...COMPONENTS], ["upgrade"])).toEqual([]);
  expect(codes({ ...next, verification: [record(true, "r-2.12.0"), record(false, "r-2.12.0")] }, index, [...COMPONENTS], ["upgrade"])).toEqual(["FAILED"]);
  expect(codes({ ...next, verification: [record(true, "r-2.11.1")] }, index, [...COMPONENTS], ["upgrade"])).toEqual(["STALE_VERIFICATION"]);
  expect(codes({ ...next, clients: { minimum: "2.12.5", upgradeFrom: "2.10.0" } }, index)).toEqual(["CLIENT_TOO_OLD"]);
});

test("긴급 수정이 빠진 정식 후보와 운영의 DB 변경을 잃은 후보를 막는다", () => {
  const index = first();
  expect(codes(candidate("2.12.1", {}, { kind: "hotfix" }), index)).toEqual(["FIX_UNNAMED"]);
  const patched = released(index, candidate("2.12.1", { api: "fix" }, { kind: "hotfix", fixes: ["login-loop"], database: { migrations: ["0001.sql", "0002.sql"], breaking: [] } }), ["api"]);
  expect(patched.requiredFixes).toEqual(["login-loop"]);
  expect(codes(candidate("2.13.0"), patched)).toEqual(["FIX_MISSING", "MIGRATION_LOST"]);
  expect(codes(candidate("2.13.0", {}, { fixes: ["login-loop"], database: { migrations: ["0001.sql", "0002.sql", "0003.sql"], breaking: [] } }), patched)).toEqual([]);
  // 바꾸지 않은 구성은 직전 운영의 것 그대로다.
  expect(currentRelease(patched)!.components.cli.version).toBe("2.12.0");
  expect(currentRelease(patched)!.components.api.version).toBe("2.12.1");
  expect(currentRelease(patched)!.changed).toEqual(["api"]);
});

test("철회하면 직전의 멀쩡한 릴리스로 돌아가고 번호는 다시 쓰지 못한다", () => {
  const two = released(first(), candidate("2.13.0")), three = released(two, candidate("2.14.0"));
  const back = withdraw(withdraw(three, "r-2.13.0", "문제", at), "r-2.14.0", "문제", at);
  expect(back.current).toBe("r-2.12.0");
  expect(back.sequence).toBe(5);
  expect(codes(candidate("2.14.0"), back)).toEqual(["VERSION_USED", "WITHDRAWN"]);
  expect(approvedFile(back, "cli", sha256("2.14.0cli"))).toBeNull();
  expect(approvedFile(back, "cli", sha256("2.12.0cli"))?.version).toBe("2.12.0");
});

test("운영과 견줘 바뀐 구성만 고른다", () => {
  const current = currentRelease(first());
  expect(changedComponents(candidate("2.13.0"), null)).toEqual([...COMPONENTS]);
  expect(changedComponents(candidate("2.13.0"), current)).toEqual([]);
  expect(changedComponents(candidate("2.13.0", { app: "new" }), current)).toEqual(["cli", "app", "setup"]);
  expect(changedComponents(candidate("2.13.0", { api: "fix", cli: "fix" }, { kind: "hotfix", touched: { server: true, client: false } }), current)).toEqual(["api"]);
  expect(changedComponents(candidate("2.13.0", { api: "fix", cli: "fix" }, { kind: "hotfix", touched: { server: true, client: true } }), current)).toEqual(["api", "cli", "app", "setup"]);
});

test("옛 버전이 읽지 못하게 되는 DB 변경을 가린다", () => {
  const found = (sql: string) => breakingStatements({ "x.sql": sql }).length;
  expect(found('ALTER TABLE "notes" ADD COLUMN "pin" boolean DEFAULT false NOT NULL;')).toBe(0);
  expect(found('CREATE TABLE "a" ("id" text);--> statement-breakpoint\nALTER TABLE "a" ADD COLUMN "b" text NOT NULL;')).toBe(0);
  expect(found('ALTER TABLE "notes" ADD COLUMN "pin" text NOT NULL;')).toBe(1);
  expect(found('ALTER TABLE "notes" DROP COLUMN "pin";')).toBe(1);
  expect(found('ALTER TABLE "notes" RENAME COLUMN "a" TO "b";')).toBe(1);
  expect(found("DELETE FROM notes;")).toBe(1);
  expect(found("UPDATE notes SET a = 1 WHERE b = 2;")).toBe(0);
});

test("기준 운영 기록은 이 저장소에 있는 DB 변경과 이어지고 개인 정보가 없다", () => {
  const files = readdirSync(path.join(root, "server/drizzle")).filter((file) => file.endsWith(".sql"));
  expect((baseline as { database: { migrations: string[] } }).database.migrations.every((file) => files.includes(file))).toBe(true);
  expect((baseline as { version: string }).version).toBe("2.11.1");
  expect(JSON.stringify(baseline)).not.toMatch(/ghcr|https?:|@(?!relay\/)/);
});

test("버전 번호만 올린 커밋은 구성이 바뀐 것으로 보지 않는다", () => {
  const git = (...args: string[]) => { const run = Bun.spawnSync(["git", "-c", "user.name=Relay test", "-c", "user.email=relay@localhost", "-c", "core.hooksPath=", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" }); if (run.exitCode) throw new Error(run.stderr.toString()); };
  const write = (version: string, code: string) => {
    for (const folder of ["server/src", "server/drizzle", "packages/core/src", "desktop-tauri"]) mkdirSync(path.join(dir, folder), { recursive: true });
    writeFileSync(path.join(dir, "server/package.json"), JSON.stringify({ name: "@relay/server", version, dependencies: { "@relay/core": version } }));
    writeFileSync(path.join(dir, "package-lock.json"), JSON.stringify({ version, packages: { "": { version }, server: { version, dependencies: { "@relay/core": version } }, "node_modules/x": { version: "1.0.0" } } }));
    writeFileSync(path.join(dir, "server/src/main.ts"), code);
  };
  git("init", "-q"); write("1.0.0", "a"); git("add", "."); git("commit", "-qm", "하나");
  const before = sourceHash("api", "HEAD", dir);
  write("1.1.0", "a"); git("add", "."); git("commit", "-qm", "번호\n\nRelay-Fix: login-loop");
  expect(sourceHash("api", "HEAD", dir)).toBe(before);
  expect(fixesIn("HEAD", dir)).toEqual(["login-loop"]);
  write("1.1.0", "b"); git("add", "."); git("commit", "-qm", "코드");
  expect(sourceHash("api", "HEAD", dir)).not.toBe(before);
});

test("알림에 쓸 변경점은 그 버전의 줄만 뽑는다", () => {
  expect(notesFor("2.0.0", "# 변경\n\n## 2.0.0 (2026-01-01)\n- **하나** `둘`\n글\n- 셋\n\n## 1.9.0 (2025-01-01)\n- 옛것\n")).toEqual(["하나 둘", "셋"]);
  expect(notesFor("3.0.0", "## 2.0.0 (2026-01-01)\n- 하나")).toEqual([]);
});

// ── 설치 문지기 ─────────────────────────────────────────
const run = (script: string, ...args: string[]) => {
  const result = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(root, script), ...args], { stdout: "pipe", stderr: "pipe", windowsHide: true });
  return { code: result.exitCode, text: result.stdout.toString() + result.stderr.toString().replace(/\s+/g, " ") };
};
test.skipIf(process.platform !== "win32")("설치해 쓰는 운영 파일은 서명한 목록에 있는 파일로만 바뀐다", () => {
  const source = path.join(dir, "relay-build.exe"), bin = path.join(dir, "bin"), target = path.join(bin, "relay.exe");
  const keyFile = path.join(dir, "keys.json"), list = path.join(dir, "releases.json");
  writeFileSync(keyFile, JSON.stringify({ keys }));
  const install = (...extra: string[]) => run("scripts/install-cli.ps1", "-ExecutablePath", source, "-InstallDirectory", bin, "-ProductionDirectory", bin, "-NoPath", "-NoProtocol", "-Force", "-ReleaseKeys", keyFile, ...extra);
  // 처음 설치는 막지 않는다. 바꿀 운영이 아직 없다.
  writeFileSync(source, "published one"); expect(install().code).toBe(0);
  writeFileSync(source, "local build");
  const refused = install();
  expect(refused.code).not.toBe(0);
  expect(refused.text).toContain("Production install refused");
  const index = first();
  const approve = (content: string, seal = secret) => {
    const copy = structuredClone(index);
    copy.releases[0]!.components.cli.files = [{ name: "relay.exe", sha256: sha256(content), size: content.length }];
    writeFileSync(list, sealIndex(copy, "test", seal));
  };
  approve("another file");
  expect(install("-Release", list).text).toContain("Production install refused");
  const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  approve("local build", stranger);
  expect(install("-Release", list).text).toContain("signature does not match");
  expect(readFileSync(target, "utf8")).toBe("published one");
  approve("local build");
  const done = install("-Release", list);
  expect(done.text).toContain("Published release: 2.12.0");
  expect(done.code).toBe(0);
  expect(readFileSync(target, "utf8")).toBe("local build");
}, 60000);
