import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RelayError } from "../errors";

/*
 * Relay가 스스로 돌보는 PostgreSQL. 사용자가 setup --managed를 고른 때에만 내려받아 저장소 폴더 안에 푼다.
 * 이미 설치된 PostgreSQL과 다른 DB는 건드리지 않고, 서비스로 등록하지 않으며, 루프백에서 비밀번호로만 받는다.
 */

/** 고정한 판과 배포물의 SHA-512. 판을 올릴 때는 이 표만 바꾼다(같은 메이저 16 안에서만 그대로 교체된다). */
const PACKAGE = { version: "16.16.0-beta.19", postgres: "16.16", integrity: {
  "windows-x64": "sha512-gZaGX69jDQLBTVfw0NjgmsJvMVSkdaS24z/jXRgfpQX4oiQ2KGIGsxEpAleCGGYC7ZxWEZcAo7yGHhE0IXGQhg==",
  "linux-x64": "sha512-99xFwRl+/dokUUBDjUC42CKUrWU+o9iJlbk4U7/S0RJ3fN3I2g3Dmcj1SBgKllrgvFXPRboqMB+SsApm6/W9EQ==",
  "linux-arm64": "sha512-JdqwvzY4BH8upLWA8vWw2dPa0xX0zkwc2nFOYg01Xg2ZpiEF4wYgLbmOvKe0Yxtmb8IAlPtyRIDtND79L7ILDw==",
  "darwin-x64": "sha512-LQrE7tMRfnoDLVRytpG31ExH6HeOYpbeujH/2f6TVoph/3fZdHlFrwJefjxHWDQNJmHob8/vRkpy/uxPQ3NKXA==",
  "darwin-arm64": "sha512-+GTjq2LGBQxnqcvpudv9RlqEVZHVNzThUWwcrNy4EslucHQAO7DVr6MWKHl28rpczZZnSsf0gHqIMAbJEMTKhw==",
} as Record<string, string> };

export const managedPlatform = () => `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
export const managedSupported = () => managedPlatform() in PACKAGE.integrity;
export const MANAGED_VERSION = PACKAGE.postgres;
export const managedRoot = (dataDirectory: string) => path.join(dataDirectory, "postgres");
const fail = (message: string): never => { throw new RelayError("STORAGE_ERROR", message, 5, 503); };

/**
 * PostgreSQL에 건네는 폴더 이름. Windows의 PostgreSQL은 자기 경로에 한글이 있으면 첫 준비(initdb)에서 멈춘다(경로를 UTF-8로 읽는다).
 * 그런 폴더는 영문 이름의 정션을 거쳐 연다. 정션은 이름일 뿐이고 파일과 권한은 원래 폴더 그대로다.
 */
function view(dataDirectory: string): string {
  const root = managedRoot(dataDirectory);
  if (process.platform !== "win32" || /^[\x20-\x7e]*$/.test(root)) return root;
  const name = `pg-${createHash("sha256").update(path.resolve(root).toLowerCase()).digest("hex").slice(0, 16)}`;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const base of [process.env.ProgramData, process.env.PUBLIC, process.env.SystemDrive && `${process.env.SystemDrive}\\`]) {
    if (!base || !/^[\x20-\x7e]+$/.test(base)) continue;
    const link = path.join(base, "Relay", name);
    try {
      if (!existsSync(link)) {
        // 끊어진 정션(옮긴 폴더)이 남아 있으면 이름만 지우고 다시 만든다.
        try { if (lstatSync(link).isSymbolicLink()) unlinkSync(link); } catch { /* 없다 */ }
        mkdirSync(path.dirname(link), { recursive: true }); symlinkSync(root, link, "junction");
      }
      if (realpathSync(link).toLowerCase() === realpathSync(root).toLowerCase()) return link;
    } catch { /* 다음 자리 */ }
  }
  return fail("한글이 든 저장소 폴더에서 PostgreSQL을 열 영문 경로를 만들지 못했습니다. 저장소 폴더를 영문 경로로 옮기거나 직접 설치한 PostgreSQL을 연결하세요.");
}
const binaries = (dataDirectory: string) => path.join(view(dataDirectory), PACKAGE.version);
const cluster = (dataDirectory: string) => path.join(view(dataDirectory), "data");
const tool = (dataDirectory: string, name: string) => path.join(binaries(dataDirectory), "bin", process.platform === "win32" ? `${name}.exe` : name);

/** npm 배포물(tar.gz)에서 native 폴더만 푼다. 폴더 밖을 가리키는 이름은 받지 않는다. */
export function unpackNative(archive: Uint8Array, target: string) {
  const tar = Bun.gunzipSync(archive as Uint8Array<ArrayBuffer>);
  const text = (from: number, length: number) => { const raw = tar.subarray(from, from + length); const end = raw.indexOf(0); return new TextDecoder().decode(end < 0 ? raw : raw.subarray(0, end)); };
  let longName = "", count = 0;
  for (let at = 0; at + 512 <= tar.length;) {
    if (tar[at] === 0) break;
    const size = Number.parseInt(text(at + 124, 12).trim() || "0", 8), type = String.fromCharCode(tar[at + 156]!), prefix = text(at + 345, 155);
    const body = tar.subarray(at + 512, at + 512 + size);
    const name = longName || (prefix ? `${prefix}/${text(at, 100)}` : text(at, 100));
    longName = "";
    if (type === "x") { const match = /(?:^|\n)\d+ path=([^\n]+)\n/.exec(new TextDecoder().decode(body)); if (match) longName = match[1]!; }
    else if (type === "L") longName = new TextDecoder().decode(body).replace(/\0+$/, "");
    else if ((type === "0" || type === "\0") && name.startsWith("package/native/")) {
      const relative = name.slice("package/native/".length);
      if (relative.split(/[\\/]/).some((part) => part === ".." || part === "") || path.isAbsolute(relative)) fail("PostgreSQL 배포물에 폴더 밖을 가리키는 파일이 있습니다.");
      const file = path.join(target, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, body);
      if (process.platform !== "win32" && Number.parseInt(text(at + 100, 8).trim() || "0", 8) & 0o100) chmodSync(file, 0o755);
      count++;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (!count) fail("PostgreSQL 배포물에 실행 파일이 없습니다.");
  // 리눅스·맥의 배포물은 공유 라이브러리의 심볼릭 링크를 목록으로 싣는다.
  const links = path.join(target, "pg-symlinks.json");
  if (process.platform !== "win32" && existsSync(links)) for (const link of JSON.parse(readFileSync(links, "utf8")) as { source: string; target: string }[]) {
    const from = path.resolve(target, link.target.replace(/^native\//, "")), to = path.resolve(target, link.source.replace(/^native\//, ""));
    if (!from.startsWith(target + path.sep) || !to.startsWith(target + path.sep)) fail("PostgreSQL 배포물의 링크가 폴더 밖을 가리킵니다.");
    if (!existsSync(from)) { mkdirSync(path.dirname(from), { recursive: true }); symlinkSync(path.relative(path.dirname(from), to), from); }
  }
}

export function verifyIntegrity(archive: Uint8Array, expected: string): boolean {
  return `sha512-${createHash("sha512").update(archive).digest("base64")}` === expected;
}

/** 실행 파일이 없으면 받아서 푼다. archive를 주면 내려받지 않는다(인터넷이 없는 PC). 어느 쪽이든 해시가 맞아야 푼다. */
export async function installManaged(dataDirectory: string, options: { archive?: string; log?: (line: string) => void } = {}) {
  if (existsSync(tool(dataDirectory, "postgres"))) return;
  const platform = managedPlatform(), expected = PACKAGE.integrity[platform];
  if (!expected) throw new RelayError("INVALID_CONFIG", `이 PC(${platform})에는 관리형 PostgreSQL이 없습니다. PostgreSQL 16 이상을 설치하고 relay storage setup --database-url-env로 연결하세요.`);
  let archive: Uint8Array;
  if (options.archive) archive = readFileSync(options.archive);
  else {
    options.log?.(`PostgreSQL ${PACKAGE.postgres}을 내려받는 중…`);
    const url = `https://registry.npmjs.org/@embedded-postgres/${platform}/-/${platform}-${PACKAGE.version}.tgz`;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      archive = new Uint8Array(await response.arrayBuffer());
    } catch (error) { throw new RelayError("STORAGE_ERROR", `PostgreSQL을 내려받지 못했습니다(${(error as Error).message}). 인터넷 연결을 확인하거나 --archive로 받아 둔 파일을 지정하세요.`, 5, 503); }
  }
  if (!verifyIntegrity(archive, expected)) fail("PostgreSQL 배포물의 해시가 맞지 않아 풀지 않았습니다.");
  options.log?.("PostgreSQL을 푸는 중…");
  const target = binaries(dataDirectory), temp = `${target}.${process.pid}.tmp`;
  rmSync(temp, { recursive: true, force: true });
  try { unpackNative(archive, temp); renameSync(temp, target); }
  catch (error) { rmSync(temp, { recursive: true, force: true }); throw error; }
}

async function command(dataDirectory: string, name: string, args: string[], timeoutMs = 120_000): Promise<{ code: number; text: string }> {
  // pg_ctl start가 띄운 서버는 파이프를 물고 남는다. 출력을 파이프로 받으면 끝나지 않으므로 파일로 받는다.
  const log = path.join(managedRoot(dataDirectory), `${name}.${process.pid}.out`);
  const child = Bun.spawn([tool(dataDirectory, name), ...args], { stdin: "ignore", stdout: Bun.file(log), stderr: Bun.file(`${log}.err`), windowsHide: true, env: { ...process.env, LC_ALL: "C", PGPASSWORD: "", PGDATA: "" } });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  const code = await child.exited;
  clearTimeout(timer);
  const read = (file: string) => { try { return new TextDecoder("utf-8", { fatal: false }).decode(readFileSync(file)); } catch { return ""; } };
  const text = `${read(log)}\n${read(`${log}.err`)}`.trim();
  for (const file of [log, `${log}.err`]) try { rmSync(file, { force: true }); } catch { /* 서버가 물고 있으면 남겨 둔다 */ }
  return { code, text };
}

export const managedAdmin = "relay_admin";

/** 전용 클러스터를 처음 한 번 만든다. 이미 있는 데이터 폴더는 절대 초기화하지 않는다. */
export async function initManaged(dataDirectory: string, adminPassword: string, port: number) {
  const data = cluster(dataDirectory);
  if (existsSync(path.join(data, "PG_VERSION"))) fail("이미 PostgreSQL 데이터 폴더가 있습니다. 지우거나 덮어쓰지 않습니다.");
  const file = path.join(view(dataDirectory), `.init-${randomBytes(6).toString("hex")}`);
  writeFileSync(file, adminPassword, { mode: 0o600 });
  try {
    const result = await command(dataDirectory, "initdb", ["-D", data, "-U", managedAdmin, "-A", "scram-sha-256", "--pwfile", file, "-E", "UTF8", "--locale=C", "--no-instructions"]);
    if (result.code !== 0 || !existsSync(path.join(data, "PG_VERSION"))) fail(`PostgreSQL 데이터 폴더를 만들지 못했습니다. ${result.text.split("\n").slice(-3).join(" ")}`);
  } finally { rmSync(file, { force: true }); }
  writeFileSync(path.join(data, "postgresql.auto.conf"), [
    "# Relay가 관리한다. 이 PC 밖에서는 닿지 않는다.", "listen_addresses = '127.0.0.1'", `port = ${port}`, "unix_socket_directories = ''", "max_connections = 40", "timezone = 'UTC'", "log_timezone = 'UTC'",
    "logging_collector = on", "log_directory = 'log'", "log_filename = 'postgres-%a.log'", "log_truncate_on_rotation = on", "log_rotation_age = 1d", "log_min_error_statement = panic", "",
  ].join("\n"));
}

export const managedExists = (dataDirectory: string) => existsSync(path.join(cluster(dataDirectory), "PG_VERSION"));
export async function managedRunning(dataDirectory: string): Promise<boolean> {
  return managedExists(dataDirectory) && (await command(dataDirectory, "pg_ctl", ["status", "-D", cluster(dataDirectory)], 15_000)).code === 0;
}

/** 멈춰 있으면 켠다. 꺼짐을 기다리는 중이던 앞 서버의 흔적(postmaster.pid)은 PostgreSQL이 스스로 가린다. */
export async function startManaged(dataDirectory: string) {
  if (!managedExists(dataDirectory)) fail("관리형 PostgreSQL의 데이터 폴더가 없습니다. 자동으로 새로 만들지 않습니다.");
  if (await managedRunning(dataDirectory)) return;
  const result = await command(dataDirectory, "pg_ctl", ["start", "-w", "-t", "60", "-s", "-D", cluster(dataDirectory), "-l", path.join(view(dataDirectory), "start.log")]);
  if (result.code !== 0 && !(await managedRunning(dataDirectory))) fail("PostgreSQL을 켜지 못했습니다. postgres/start.log를 확인하세요.");
}

export async function stopManaged(dataDirectory: string) {
  if (!(await managedRunning(dataDirectory))) return;
  const result = await command(dataDirectory, "pg_ctl", ["stop", "-w", "-t", "60", "-m", "fast", "-D", cluster(dataDirectory)]);
  if (result.code !== 0) fail("PostgreSQL을 끄지 못했습니다.");
}
