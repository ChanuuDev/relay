import { Glob } from "bun";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { root } from "./helpers";

const script = path.join(root, "scripts", "bump-version.mjs");
const temps: string[] = [];

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function run(...args: string[]) {
  const result = Bun.spawnSync(["node", script, ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function makeFixture(version = "1.2.3"): string {
  const dir = mkdtempSync(path.join(tmpdir(), "relay-version-"));
  temps.push(dir);
  mkdirSync(path.join(dir, "packages", "core"), { recursive: true });
  mkdirSync(path.join(dir, "desktop-tauri"), { recursive: true });
  mkdirSync(path.join(dir, "server"), { recursive: true });

  // 루트는 LF, 워크스페이스·락파일은 CRLF로 두어 줄바꿈 보존도 함께 검증한다.
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "relay-session-continuity", version }, null, 2) + "\n", "utf8");
  writeFileSync(path.join(dir, "packages", "core", "package.json"), JSON.stringify({ name: "@relay/core", version }, null, 2).replace(/\n/g, "\r\n") + "\r\n", "utf8");
  writeFileSync(path.join(dir, "desktop-tauri", "package.json"), JSON.stringify({ name: "@relay/desktop", version }, null, 2).replace(/\n/g, "\r\n") + "\r\n", "utf8");
  writeFileSync(path.join(dir, "server", "package.json"), JSON.stringify({ name: "@relay/server", version, dependencies: { "@relay/core": version } }, null, 2).replace(/\n/g, "\r\n") + "\r\n", "utf8");
  writeFileSync(path.join(dir, "package-lock.json"), JSON.stringify({
    name: "relay-session-continuity",
    version,
    lockfileVersion: 3,
    packages: {
      "": { name: "relay-session-continuity", version },
      "packages/core": { name: "@relay/core", version },
      "desktop-tauri": { name: "@relay/desktop", version },
      server: { name: "@relay/server", version, dependencies: { "@relay/core": version } },
    },
  }, null, 2).replace(/\n/g, "\r\n") + "\r\n", "utf8");
  return dir;
}

test("실제 저장소의 모든 워크스페이스 패키지와 package-lock.json 버전이 일치한다", () => {
  const res = run("--check");
  expect(res.code).toBe(0);
  const rootPkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string };
  expect(res.stdout).toContain(`Relay version OK: ${rootPkg.version}`);
  expect(run("--current").stdout.trim()).toBe(rootPkg.version);
});

test("patch · minor · major · 명시적 버전 상향이 모든 파일과 줄바꿈을 정확히 동기화한다", () => {
  const dir = makeFixture("1.2.3");

  const p = run("--root", dir, "patch");
  expect(p.code).toBe(0);
  expect(p.stdout).toContain("1.2.3 -> 1.2.4");
  expect(run("--root", dir, "--check").code).toBe(0);

  const m = run("--root", dir, "minor");
  expect(m.code).toBe(0);
  expect(m.stdout).toContain("1.2.4 -> 1.3.0");

  const M = run("--root", dir, "major");
  expect(M.code).toBe(0);
  expect(M.stdout).toContain("1.3.0 -> 2.0.0");

  const explicit = run("--root", dir, "2.4.1");
  expect(explicit.code).toBe(0);
  expect(explicit.stdout).toContain("2.0.0 -> 2.4.1");
  expect(run("--root", dir, "--check").code).toBe(0);

  // 줄바꿈(LF/CRLF) 보존 검증
  const rootRaw = readFileSync(path.join(dir, "package.json"), "utf8");
  const serverRaw = readFileSync(path.join(dir, "server", "package.json"), "utf8");
  const lockRaw = readFileSync(path.join(dir, "package-lock.json"), "utf8");
  expect(rootRaw.includes("\r\n")).toBe(false);
  expect(serverRaw.includes("\r\n")).toBe(true);
  expect(lockRaw.includes("\r\n")).toBe(true);

  const serverPkg = JSON.parse(serverRaw) as { version: string; dependencies: Record<string, string> };
  expect(serverPkg.version).toBe("2.4.1");
  expect(serverPkg.dependencies["@relay/core"]).toBe("2.4.1");
});

test("버전 불일치·하향·잘못된 형식은 거부한다", () => {
  const dir = makeFixture("1.5.0");

  // 동일/하향/잘못된 형식 거부
  expect(run("--root", dir, "1.5.0").code).toBe(1);
  expect(run("--root", dir, "1.4.9").code).toBe(1);
  expect(run("--root", dir, "v1.6.0").code).toBe(1);
  expect(run("--root", dir, "bogus").code).toBe(1);

  // 일부 파일만 어긋난 경우 --check가 실패한다
  const lockPath = path.join(dir, "package-lock.json");
  const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { packages: Record<string, { version: string; dependencies?: Record<string, string> }> };
  lock.packages.server.dependencies!["@relay/core"] = "1.0.0";
  writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\r\n", "utf8");

  const check = run("--root", dir, "--check");
  expect(check.code).toBe(1);
  expect(check.stderr).toContain('packages["server"].dependencies["@relay/core"]');
});

/* 들여온 코드의 고지. 앱에서 보이는 글(설정의 「오픈소스 라이선스」, /licenses.txt)에 빠짐없이 들어 있고, 적은 버전이 지금 쓰는 버전인지 본다. */

const read = async (file: string) => (await Bun.file(path.join(root, file)).text()).replaceAll("\r\n", "\n").trim();

test("들여온 코드의 NOTICE와 라이선스가 고지에 그대로 들어 있다", async () => {
  const notices = await read("THIRD_PARTY_NOTICES.txt"), files = [...new Glob("src/vendor/*/{LICENSE,NOTICE}").scanSync({ cwd: root })];
  expect(files.length).toBeGreaterThanOrEqual(5);
  // MIT는 저작권 줄을 패키지마다 모아 적고 조건은 한 번만 적는다.
  for (const file of files) for (const part of (await read(file)).split(/\n\n(?=Permission is hereby granted)/)) expect({ file, 들어있음: notices.includes(part) }).toEqual({ file, 들어있음: true });
});

test("고지에 적은 패키지의 버전이 지금 쓰는 버전이다", async () => {
  const listed = [...(await read("THIRD_PARTY_NOTICES.txt")).matchAll(/^ {2}(@?[\w/-]+) (\d+\.\d+\.\d+)$/gm)].map(([, name, version]) => [name!, version!]);
  expect(listed.length).toBeGreaterThan(10);
  // style-mod는 src/vendor에 옮겨 고쳤으므로 옮긴 때의 버전을 적는다.
  for (const [name, version] of listed) if (name !== "style-mod") expect([name, JSON.parse(await read(`node_modules/${name}/package.json`)).version]).toEqual([name, version]);
});
