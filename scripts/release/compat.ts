import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { currentRelease } from "../../src/release/manifest";
import { git } from "./components";
import { loadIndex } from "./index-file";
import { Api, compare, crawl, fill } from "./sample";
import { fromJunit, fromPlaywright, shortfalls, type Outcome } from "./tally";

/* 후보를 공개하기 전에 지금 운영과 함께 쓸 수 있는지 본다. 운영 커밋과 후보 커밋을 저마다 따로 받아 빌드하고, 일회용 PostgreSQL과 임시 폴더에서만 돈다.
   bun scripts/full-speed.ts bun scripts/release/compat.ts upgrade [--dump <정제본>]   옛 API가 만든 자료를 새 API가 그대로 읽고, 되돌린 옛 API도 다시 읽는다
   bun scripts/full-speed.ts bun scripts/release/compat.ts clients [--lanes 1|2|3]      옛 CLI와 옛 화면이 새 API에서 그대로 돈다. 시험을 몇 묶음까지 함께 돌릴지 정한다(기본 3)
   --base <커밋>은 운영 커밋, --head <커밋>은 후보 커밋(기본 HEAD). RELAY_TEST_PG_URL이 있으면 그 PostgreSQL을, 없으면 Docker로 하나 띄워 쓴다. */

const { values, positionals } = parseArgs({ allowPositionals: true, options: { base: { type: "string" }, head: { type: "string", default: "HEAD" }, dump: { type: "string" }, index: { type: "string" }, lanes: { type: "string", default: "3" } } });
const root = path.resolve(import.meta.dir, "../.."), windows = process.platform === "win32";
const say = (text: string) => console.log(`· ${text}`);

type Where = { cwd: string; env?: Record<string, string | undefined>; limitMs?: number };
/** 명령 하나를 끝까지 돌린다. limitMs를 넘기면 그 명령이 띄운 것까지 끝낸다. */
async function launch(command: string[], { cwd, env, limitMs }: Where) {
  const child = spawn(command[0]!, command.slice(1), { cwd, env: { ...process.env, ...env }, shell: windows && command[0] === "npm", stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: !windows && limitMs !== undefined });
  let out = "", errors = "", late = false;
  child.stdout.on("data", (chunk) => { out += chunk; }); child.stderr.on("data", (chunk) => { errors += chunk; });
  const timer = limitMs === undefined ? undefined : setTimeout(() => {
    late = true;
    if (windows) spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true }); else process.kill(-child.pid!, "SIGKILL");
  }, limitMs);
  const code = await new Promise<number>((resolve, reject) => { child.on("error", reject); child.on("close", (value) => resolve(value ?? 1)); }).finally(() => clearTimeout(timer));
  return { code, out, errors, late };
}
async function run(command: string[], options: Where) {
  const { code, out, errors } = await launch(command, options);
  if (code !== 0) throw new Error(`${command.slice(0, 4).join(" ")} 실패(${code})\n${(out + errors).slice(-2500)}`);
  return out;
}

/** 한 커밋의 소스를 따로 풀어 의존성을 깔고 빌드한다. 개발 중인 작업 폴더의 파일과 섞이지 않는다. 같은 커밋이면 다시 만들지 않는다. */
async function checkout(commit: string): Promise<string> {
  const folder = path.join(root, ".local", "compat", commit.slice(0, 12)), ready = path.join(folder, ".ready");
  if (existsSync(ready)) return folder;
  say(`${commit.slice(0, 12)}을 따로 받아 빌드합니다.`);
  rmSync(folder, { recursive: true, force: true }); mkdirSync(folder, { recursive: true });
  const archive = `${folder}.tar`;
  try { git(["archive", "--format=tar", `--output=${archive}`, commit]); await run(["tar", "-xf", path.basename(archive), "-C", path.basename(folder)], { cwd: path.dirname(folder) }); } finally { rmSync(archive, { force: true }); }
  await run(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: folder });
  await run(["node", path.join("node_modules", "bun", "install.js")], { cwd: folder });
  for (const script of [["run", "build", "-w", "@relay/core"], ["run", "build", "-w", "@relay/server"], ["run", "build:web"]]) await run(["npm", ...script], { cwd: folder });
  writeFileSync(ready, "");
  return folder;
}

const freePort = async () => {
  for (;;) {
    const port = await new Promise<number>((resolve) => { const server = createServer(); server.listen(0, "127.0.0.1", () => { const at = (server.address() as { port: number }).port; server.close(() => resolve(at)); }); });
    if (port > 10_080) return port;
  }
};
const cleanup: (() => Promise<unknown> | unknown)[] = [];
const temporary = (name: string) => { const folder = mkdtempSync(path.join(tmpdir(), `relay-compat-${name}-`)); cleanup.push(() => rmSync(folder, { recursive: true, force: true })); return folder; };

/** 일회용 PostgreSQL. 운영 DB의 주소는 받지 않는다. */
async function postgres(): Promise<{ url: string; restore(file: string): Promise<unknown> }> {
  const given = process.env.RELAY_TEST_PG_URL;
  if (given) {
    const name = `relay_compat_${Date.now()}`, at = new URL(given);
    if (!["127.0.0.1", "localhost"].includes(at.hostname)) throw new Error("RELAY_TEST_PG_URL은 이 컴퓨터의 시험 PostgreSQL이어야 합니다.");
    const { default: pg } = await import("pg"), admin = new pg.Client({ connectionString: given });
    await admin.connect(); await admin.query(`CREATE DATABASE ${name}`);
    cleanup.push(async () => { await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.end(); });
    at.pathname = `/${name}`;
    return { url: at.href, restore: (file) => run(["pg_restore", "--no-owner", "--no-acl", "-d", at.href, file], { cwd: root }) };
  }
  const port = await freePort(), name = `relay-compat-${port}`, inside = ["docker", "exec", name];
  await run(["docker", "run", "-d", "--rm", "--name", name, "--cpus", "2", "--memory", "1g", "-e", "POSTGRES_PASSWORD=test", "-p", `127.0.0.1:${port}:5432`, "postgres:16-alpine"], { cwd: root });
  cleanup.push(() => run(["docker", "stop", "-t", "1", name], { cwd: root }));
  for (let left = 120; ; left--) { try { await run([...inside, "psql", "-U", "postgres", "-h", "127.0.0.1", "-c", "select 1"], { cwd: root }); break; } catch (error) { if (!left) throw error; await Bun.sleep(500); } }
  return { url: `postgres://postgres:test@127.0.0.1:${port}/postgres`,
    restore: async (file) => { await run(["docker", "cp", file, `${name}:/tmp/data.dump`], { cwd: root }); await run([...inside, "pg_restore", "-U", "postgres", "-d", "postgres", "--no-owner", "--no-acl", "/tmp/data.dump"], { cwd: root }); } };
}

interface Running { api: Api; url: string; stop(): Promise<void> }
/** 그 커밋의 API 서버 하나. 바깥으로 나가는 호출은 없다(공휴일 키와 푸시 구독이 없다). */
async function serve(folder: string, database: string, commit: string, files: string): Promise<Running> {
  const port = await freePort(), build = commit.slice(0, 12), cwd = path.join(folder, "server");
  const env = { ...process.env, DATABASE_URL: database, PORT: String(port), RELAY_FILES_ROOT: files, RELAY_RETENTION_DAYS: "0", RELAY_BUILD: build, LOG_LEVEL: "error", HOLIDAY_API_KEY: "", NODE_ENV: "production" };
  const child: ChildProcess = spawn("node", ["dist/main.js"], { cwd, env, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let errors = ""; child.stderr!.on("data", (chunk) => { errors += chunk; });
  const gone = new Promise<void>((resolve) => child.once("exit", () => resolve())), stop = async () => { child.kill(); await gone; };
  cleanup.push(stop);
  const url = `http://127.0.0.1:${port}`;
  for (let left = 240; ; left--) {
    if (child.exitCode !== null || !left) throw new Error(`API(${build})가 뜨지 않았습니다.\n${errors.slice(-1500)}`);
    try { if ((await fetch(`${url}/api/v1/health`)).ok) break; } catch { /* 뜨는 중 */ }
    await Bun.sleep(250);
  }
  const made = await run(["node", "dist/cli.js", "token", "create", "--name", `compat-${build}`, "--json"], { cwd, env });
  return { api: new Api(url, (JSON.parse(made.trim().split("\n").at(-1)!) as { token: string }).token), url, stop };
}

async function upgrade(base: string, head: string): Promise<string[]> {
  const old = await checkout(base), next = await checkout(head), db = await postgres(), files = temporary("files");
  if (values.dump) { await db.restore(path.resolve(values.dump)); say("정제본을 복원했습니다."); }
  let server = await serve(old, db.url, base, files);
  if (!values.dump) await fill(server.api);
  const before = await crawl(server.api);
  say(`운영 버전으로 ${before.size}곳을 읽었습니다.`);
  await server.stop();

  server = await serve(next, db.url, head, files);
  const moved = compare(before, await crawl(server.api));
  say(`후보로 올려 다시 읽었습니다. 달라진 곳 ${moved.length}건`);
  // 올린 뒤에 새로 저장한 자료가 있어도 되돌린 옛 버전이 읽어야 한다.
  await fill(server.api, 2);
  const written = await crawl(server.api);
  await server.stop();

  server = await serve(old, db.url, base, files);
  // 새 버전만 아는 필드는 옛 버전이 보이지 않아도 된다. 옛 버전이 보여 준 값은 새 버전이 보여 준 값과 같아야 한다.
  const back = await crawl(server.api), returned = compare(back, written).concat([...written.keys()].filter((route) => !back.has(route)).map((route) => `${route} · 읽지 못했습니다`));
  say(`되돌린 운영 버전으로 ${back.size}곳을 읽었습니다. 달라진 곳 ${returned.length}건`);
  await fill(server.api, 3);
  say("되돌린 뒤에도 새로 저장됩니다.");
  await server.stop();
  return [...moved.map((text) => `올린 뒤 ${text}`), ...returned.map((text) => `되돌린 뒤 ${text}`)];
}

/** 옛 CLI를 원격 모드로 돌려 본 결과. 만들 때마다 다른 값(ID·시각)은 나온 차례로 바꿔 적는다. */
async function transcript(client: string, server: Running, commit: string): Promise<string[]> {
  const home = temporary("cli"), data = path.join(home, "data"), names = new Map<string, string>(), lines: string[] = [];
  mkdirSync(data, { recursive: true });
  writeFileSync(path.join(data, "config.json"), JSON.stringify({ schemaVersion: 2, mode: "remote", remote: { url: server.url, token: server.api.token } }));
  writeFileSync(path.join(home, "plan.json"), JSON.stringify({ project: "relay", tasks: [{ title: "첫 일", memo: "완료 조건: 통과" }, { title: "둘째 일", memo: "" }] }));
  writeFileSync(path.join(home, "memo.md"), "# 설계\n\n본문 「따옴표」\n");
  const places = [server.url, home.replace(/\\/g, "\\\\"), home.replace(/\\/g, "/"), home.replace(/[^A-Za-z0-9]/g, "-"), home];
  const plain = (text: string) => places.reduce((out, place) => out.replaceAll(place, "<자리>"), text)
    .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?Z?)?/g, "<시각>").replace(/\d{4}\. \d+\. \d+\. \d\d:\d\d/g, "<시각>").replace(/\b1[789]\d{11}\b/g, "<시각>")
    .replaceAll(commit.slice(0, 12), "<빌드>").replace(/Relay \d+\.\d+\.\d+|"appVersion":"[^"]+"/g, "<버전>").replace(/\d+ms|"latencyMs":\d+|차이 \d+초/g, "<지연>")
    .replace(/\b(?:[a-z]+_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{8}\b/g, (id) => { if (!names.has(id)) names.set(id, `<ID ${names.size + 1}>`); return names.get(id)!; });
  const env = { ...process.env, RELAY_ALLOW_HTTP: "1", RELAY_DATA_DIR: data, RELAY_USER_HOME: home, RELAY_SKIP_HOOK_INSTALL: "1", RELAY_NO_GIT: "1", USERPROFILE: home, HOME: home, LOCALAPPDATA: path.join(home, "local"), APPDATA: path.join(home, "roaming") };
  const call = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, path.join(client, "src", "index.ts"), ...args, "--json"], { cwd: home, env, stdout: "pipe", stderr: "pipe", windowsHide: true });
    const [out, errors, code] = [await new Response(child.stdout).text(), await new Response(child.stderr).text(), await child.exited];
    lines.push(plain(`$ relay ${args.join(" ")}\n[${code}] ${out.trim()}${code ? `\n${errors.trim()}` : ""}`));
    try { return JSON.parse(out); } catch { return null; }
  };
  await call("remote", "test");
  await call("record", "--provider", "openai", "--agent", "codex", "--session-id", "old-cli", "--session-name", "옛 CLI", "--summary", "첫 기록", "--cwd", home);
  await call("update", "--session-id", "old-cli", "--summary", "갱신했다.\n\n- 변경: a.ts\n- 검증: 통과\n- 남은 일: 없음", "--status", "working");
  await call("show", "old-cli", "--provider", "openai", "--history");
  await call("continue", "old-cli", "--parent-provider", "openai", "--provider", "anthropic", "--agent", "claude-code", "--session-id", "old-cli-child", "--summary", "이어서", "--cwd", home);
  for (const args of [["chain", "old-cli-child", "--provider", "anthropic"], ["handoff", "old-cli-child", "--provider", "anthropic"], ["latest", "claude"], ["pin", "old-cli"], ["list"]]) await call(...args);
  const memo = await call("memo", "write", "--path", "프로젝트/설계", "--title", "설계 글", "--type", "design", "--file", path.join(home, "memo.md"));
  const design = (memo?.noteId ?? "") as string;
  await call("memo", "--list"); await call("memo", "--find", design); await call("memo", "--search", "설계");
  const plan = await call("task", "plan", path.join(home, "plan.json"), "--design", design), first = (plan?.created?.[0] ?? "") as string;
  await call("task", "start", first); await call("task", "note", first, "중간 기록"); await call("task", "done", first, "--result", "끝냈다");
  for (const args of [["task", "list", "--all"], ["task", "next", "--design", design], ["board"], ["loop", "--design", design], ["outbox", "list"]]) await call(...args);
  return lines;
}

/**
 * 옛 봇 실행기와 옛 화면이 쓰는 시험. 데이터 서비스만 새것으로 바꿔 그대로 돌린다.
 * 파일마다 서버·포트·폴더가 따로라 묶음끼리는 함께 돌고, 묶음 안에서는 차례로 돈다. 세 묶음이 비슷한 시간에 끝나게 나눴다.
 */
const LANES = [["schedule-events-hosted"], ["browser-mode"], ["chat-hosted", "materials", "native-acp", "room-memory"]];
/** 화면 시험은 이 저장소의 relay.exe를 함께 쓰므로 Windows에서만 돈다. */
const SCREENS = ["browser-mode"], FILE_LIMIT_MS = 15 * 60_000;

/** 옛 시험 파일 하나. 실패해도 던지지 않아 다른 묶음과 뒷정리를 막지 않는다. 기록은 results에 남는다. */
async function trial(old: string, name: string, results: string): Promise<Outcome> {
  const screen = SCREENS.includes(name), report = path.join(results, `${name}.${screen ? "json" : "xml"}`), began = Date.now();
  // 이미 공개한 버전의 시험은 고칠 수 없다. 화면 시험만 실패하면 한 번 더 돌린다: 느린 실행기에서 차례가 어긋난 것은 통과하고, 새 API와 맞지 않는 것은 두 번 다 실패한다.
  const command = screen ? ["node", path.join("node_modules", "@playwright", "test", "cli.js"), "test", `tests/${name}.spec.ts`, "--retries=1", "--reporter=list,json"]
    : [process.execPath, "test", "--timeout", "90000", "--reporter=junit", `--reporter-outfile=${report}`, `./tests/${name}.test.ts`];
  try {
    const { code, out, errors, late } = await launch(command, { cwd: old, limitMs: FILE_LIMIT_MS, ...(screen ? { env: { RELAY_TEST_WORKERS: "1", PLAYWRIGHT_JSON_OUTPUT_NAME: report } } : {}) });
    writeFileSync(path.join(results, `${name}.log`), out + errors);
    const seen = existsSync(report) ? (screen ? fromPlaywright : fromJunit)(readFileSync(report, "utf8")) : null;
    const error = late ? `${FILE_LIMIT_MS / 60_000}분 안에 끝나지 않았습니다.` : !seen ? "결과를 남기지 못했습니다." : seen.error ?? (code !== 0 && !seen.failed ? `종료 코드 ${code}로 끝났습니다.` : undefined);
    const outcome = { name, passed: 0, failed: 0, skipped: 0, ...seen, ...(error ? { error } : {}) };
    say(`옛 시험 ${name} · 통과 ${outcome.passed}건${screen ? `(다시 돌려 통과 ${outcome.retried ?? 0}건)` : ""} · 실패 ${outcome.failed}건 · ${Math.round((Date.now() - began) / 1000)}초`);
    if (error || outcome.failed || outcome.retried) console.error(`${name}의 마지막 출력\n${(out + errors).slice(-2500)}`);
    return outcome;
  } catch (error) { return { name, passed: 0, failed: 0, skipped: 0, error: `띄우지 못했습니다: ${(error as Error).message}` }; }
}

async function clients(base: string, head: string): Promise<string[]> {
  const width = Number(values.lanes);
  if (![1, 2, 3].includes(width)) throw new Error("--lanes는 1, 2, 3 가운데 하나입니다.");
  const old = await checkout(base), next = await checkout(head), problems: string[] = [], outcomes: string[][] = [];
  for (const [folder, commit] of [[old, base], [next, head]] as const) {
    const server = await serve(folder, (await postgres()).url, commit, temporary("files"));
    outcomes.push(await transcript(old, server, commit)); await server.stop();
  }
  const [expected, actual] = outcomes as [string[], string[]];
  const failed = expected.filter((line) => !line.includes("\n[0]")).map((line) => line.split("\n").slice(0, 3).join(" "));
  if (failed.length) throw new Error(`견줄 시나리오가 옛 서버에서도 실패합니다.\n${failed.join("\n")}`);
  for (const [index, line] of expected.entries()) {
    const other = actual[index] ?? "";
    if (line === other) continue;
    const at = [...line].findIndex((char, place) => char !== other[place]), from = Math.max(0, at - 60);
    problems.push(`옛 CLI의 결과가 다릅니다: ${line.split("\n")[0]}\n  옛 서버 …${line.slice(from, at + 120)}\n  새 서버 …${other.slice(from, at + 120)}`);
  }
  say(`옛 CLI 명령 ${expected.length}개를 두 서버에서 견줬습니다. 달라진 것 ${problems.length}건`);

  // 시험 도우미를 바꾸기 전에 옛 relay.exe를 만든다.
  if (windows && !existsSync(path.join(old, "dist", "relay.exe"))) await run(["npm", "run", "build"], { cwd: old });
  const results = path.join(root, ".local", "compat", "results"), lanes = LANES.filter((lane) => windows || !lane.some((name) => SCREENS.includes(name)));
  rmSync(results, { recursive: true, force: true }); mkdirSync(results, { recursive: true });
  const swapped = path.join(old, "tests", "support", "remote-server.mjs"), original = readFileSync(swapped);
  const place = `file:///${path.join(next, "server").replace(/\\/g, "/").replace(/^\//, "")}/`;
  // local은 그 PC의 relay.exe에 든 데이터 서비스다. 옛 화면 서버는 자기와 다른 버전이 떠 있으면 바꿔 켜므로, 새 코드로 띄우되 옛 버전이라고 답하게 한다.
  const { version: was } = JSON.parse(readFileSync(path.join(old, "package.json"), "utf8")) as { version: string };
  // 이 두 버전의 browser-mode는 최근 대화에서 바로 봇을 찾는다. 옛 화면과 시험 본문은 그대로 두고
  // 시험 사본의 메뉴 열기에 빠진 탭 터치만 보충한다. 설정 등 다른 앱에서는 메뉴만 연다.
  const mobile = path.join(old, "tests", "mobile-helpers.ts");
  const needsBotTab = base === "8e7f75469101bc112d20c7c480e6be55cf695677" || base === "432b5d61dd2877ab7e47b7b892e9bfa0ca2ca993";
  const helper = windows && needsBotTab ? readFileSync(mobile, "utf8") : null;
  const pretend = `import ${JSON.stringify(`data:text/javascript,if(process.argv[4]==="local")process.env.RELAY_APP_VERSION=${JSON.stringify(was)}`)};\n`;
  writeFileSync(swapped, pretend + readFileSync(path.join(next, "tests", "support", "remote-server.mjs"), "utf8").replaceAll("../../server/", place));
  try {
    if (helper !== null) {
      say(`옛 화면 ${was} · 채팅 메뉴를 열고 봇 목록 탭을 누릅니다.`);
      writeFileSync(mobile, helper.replace("export async function openLeft(", "async function openPanel(") + `
export async function openLeft(page: Page) {
  await openPanel(page);
  if (await appView(page, "chat").isVisible()) await left(page).getByRole("tab", { name: "봇 목록", exact: true }).tap();
}
`);
    }
    const waiting = [...lanes], outcomes: Outcome[] = [];
    await Promise.all(Array.from({ length: width }, async () => { for (let lane = waiting.shift(); lane; lane = waiting.shift()) for (const name of lane) outcomes.push(await trial(old, name, results)); }));
    problems.push(...shortfalls(lanes.flat(), outcomes).map((text) => `새 API에서 돌린 옛 시험 ${text}`));
  } finally {
    writeFileSync(swapped, original);
    if (helper !== null) writeFileSync(mobile, helper);
  }
  return problems;
}

const action = positionals[0];
if (action !== "upgrade" && action !== "clients") { console.error("upgrade 또는 clients를 주세요."); process.exit(2); }
const commitOf = (ref: string) => git(["rev-parse", "--verify", `${ref}^{commit}`]).trim();
const base = commitOf(values.base ?? currentRelease(await loadIndex(values.index))?.commit ?? "운영-릴리스-없음"), head = commitOf(values.head);
let problems: string[];
try { say(`운영 ${base.slice(0, 12)} · 후보 ${head.slice(0, 12)}`); problems = action === "upgrade" ? await upgrade(base, head) : await clients(base, head); }
finally { for (const step of cleanup.reverse()) try { await step(); } catch { /* 이미 정리했다 */ } }
for (const problem of problems) console.error(`✗ ${problem}`);
console.log(problems.length ? `통과하지 못했습니다(${problems.length}건).` : `통과했습니다. 남기기: bun scripts/release/manage.ts record --candidate <ID> --name ${action} --result pass`);
process.exit(problems.length ? 1 : 0);
