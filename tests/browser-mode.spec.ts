import { expect, test, type Page } from "@playwright/test";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { currentRelease, withdraw, type ReleaseIndex } from "../src/release/manifest";
import { shot } from "./chat-helpers";
import { editInTurn } from "./git-helpers";
import { appView, goApp, left, openLeft } from "./mobile-helpers";
import { candidate, first, released, seal, testKey } from "./release-fixture";
import { expectTyped, binary, freePort, keepChatPanel, root, spawnEnv } from "./web-helpers";

/* 브라우저 모드(원격 서버가 내려준 정적 화면)를 끝까지 확인한다. nginx(deploy/nginx/relay-web.conf)처럼 내보낸 화면을 내려주고
   /api/는 테스트용 원격 서버(NestJS + PGlite)로 넘기는 작은 서버를 띄운다. localhost는 보안 출처라 WebCrypto·서비스 워커가 그대로 돈다. */

const CSP = "default-src 'self'; img-src 'self' blob: https:; script-src 'self'; style-src 'self'; connect-src 'self' https:; frame-src 'self' https://www.youtube-nocookie.com; worker-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2" };
/** 1×1 PNG */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let dir = "";
let site = "";
let fixture: { url: string; token: string };
let remote: ChildProcess | undefined;
let web: http.Server | undefined;

/** 서버가 내주는 화면들. 지금 화면(current)과 빌드별 자리(/v/<빌드>/), 공개 목록. */
const key = testKey();
const hosted = { current: "", builds: new Map<string, string>(), releases: null as ReleaseIndex | null, /** 빌드별 자리의 파일을 늦추거나 망가뜨린다 */ slow: 0, broken: "" };
const MANIFEST = "build.json";
type Manifest = { build: string; files: Record<string, [string, number, number?]> };
const manifestOf = (folder: string) => JSON.parse(readFileSync(path.join(folder, MANIFEST), "utf8")) as Manifest;
/** 내보낸 화면의 파일을 고치고 해시 목록도 맞춘다. */
function rewrite(folder: string, route: string, edit: (text: string) => string, build?: string) {
  const file = path.join(folder, route === "/" ? "index.html" : route), text = edit(readFileSync(file, "utf8")), manifest = manifestOf(folder);
  writeFileSync(file, text);
  manifest.files[route] = [createHash("sha256").update(text).digest("base64"), Buffer.byteLength(text)];
  writeFileSync(path.join(folder, MANIFEST), JSON.stringify({ ...manifest, build: build ?? manifest.build }));
}
/** 지금 화면을 본떠 다른 빌드를 만들고 서버의 지금 화면으로 올린다. 배포가 끝난 것과 같다. */
function deploy(build: string, version: string) {
  const folder = path.join(dir, `web-${build}`);
  cpSync(hosted.current, folder, { recursive: true });
  rewrite(folder, "/", (text) => text.replace(/(name="relay-build" content=")[^"]+/, `$1${build}`), build);
  hosted.current = folder; hosted.builds.set(build, folder);
  const item = candidate(version, { web: version });
  item.components.web.build = build;
  hosted.releases = hosted.releases ? released(hosted.releases, item) : null;
}

function serve(api: string) {
  return http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(request.headers)) if (typeof value === "string" && !["host", "connection", "origin"].includes(name)) headers.set(name, value);
        void fetch(`${api}${url.pathname}${url.search}`, { method: request.method, headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }).then(async (upstream) => {
          const out: Record<string, string> = {};
          upstream.headers.forEach((value, name) => { if (!["content-encoding", "transfer-encoding", "connection", "content-length"].includes(name)) out[name] = value; });
          response.writeHead(upstream.status, out).end(Buffer.from(await upstream.arrayBuffer()));
        }).catch(() => response.writeHead(502).end());
      });
      return;
    }
    if (url.pathname === "/releases.json") {
      if (hosted.releases) response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(seal(hosted.releases, key));
      else response.writeHead(404).end();
      return;
    }
    const versioned = /^\/v\/([A-Za-z0-9]+)(\/.*)$/.exec(url.pathname), webRoot = versioned ? hosted.builds.get(versioned[1]!) : hosted.current;
    if (!webRoot) { response.writeHead(404).end(); return; }
    const route = versioned ? versioned[2]! : /^\/(?:sessions\/[^/]+)?$/.test(url.pathname) ? "/index.html" : url.pathname === "/mobile/install" ? "/mobile/install/index.html" : url.pathname;
    const file = path.join(webRoot, decodeURIComponent(route));
    if (!file.startsWith(webRoot) || !existsSync(file) || !statSync(file).isFile()) { response.writeHead(404).end(); return; }
    const send = () => response.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache",
      ...(route.endsWith(".html") ? { "Content-Security-Policy": CSP } : {}) }).end(versioned && route === hosted.broken ? "망가진 파일" : readFileSync(file));
    if (versioned && hosted.slow && route !== "/build.json") setTimeout(send, hosted.slow); else send();
  });
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  dir = mkdtempSync(path.join(tmpdir(), "relay-browser-mode-"));
  if (!existsSync(path.join(root, "server", "dist", "app.js"))) {
    const built = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build", "-w", "@relay/server"], { cwd: root, shell: process.platform === "win32", encoding: "utf8" });
    if (built.status !== 0) throw new Error(`server build failed: ${built.stderr}`);
  }
  // bun 패키지는 플랫폼과 관계없이 bin/bun.exe를 둔다.
  const bun = path.join(root, "node_modules", "bun", "bin", "bun.exe");
  const exported = spawnSync(existsSync(bun) ? bun : "bun", ["run", "scripts/export-web.ts", path.join(dir, "web"), "--no-build"], { cwd: root, encoding: "utf8" });
  if (exported.status !== 0) throw new Error(`export failed: ${exported.stderr}${exported.stdout}`);
  remote = spawn(process.execPath, [path.join(root, "tests", "support", "remote-server.mjs"), dir, String(await freePort())], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
  let logs = "";
  remote.stderr?.on("data", (chunk) => { logs += chunk; });
  await new Promise<void>((resolve, reject) => {
    remote!.stdout?.on("data", (chunk) => { if (String(chunk).includes("ready")) resolve(); });
    remote!.once("exit", () => reject(new Error(`remote fixture exited: ${logs}`)));
  });
  fixture = JSON.parse(readFileSync(path.join(dir, "fixture.json"), "utf8"));
  hosted.current = path.join(dir, "web");
  // 이 시험의 공개 목록은 시험용 키로 서명한다. 화면에 묶여 들어간 운영 공개키를 시험용으로 바꿔 둔다.
  const production = (JSON.parse(readFileSync(path.join(root, "src", "release", "keys.json"), "utf8")) as { keys: { id: string; n: string }[] }).keys[0]!;
  rewrite(hosted.current, "/app.js", (text) => {
    if (!text.includes(production.n) || !text.includes(production.id)) throw new Error("화면에서 공개키를 찾지 못했습니다.");
    return text.replaceAll(production.n, key.keys[0]!.n).replaceAll(production.id, key.id);
  });
  hosted.builds.set(manifestOf(hosted.current).build, hosted.current);
  web = serve(fixture.url);
  const webPort = await freePort();
  await new Promise<void>((resolve) => web!.listen(webPort, "127.0.0.1", resolve));
  site = `http://localhost:${(web.address() as { port: number }).port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => (web ? web.close(() => resolve()) : resolve()));
  if (remote && remote.exitCode === null) { const done = new Promise((resolve) => remote!.once("exit", resolve)); remote.kill("SIGTERM"); remote.stdin?.end(); await done; }
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
});

async function login(page: Page, token = fixture.token) {
  await page.goto(site);
  await expect(page.getByRole("heading", { name: "Relay" })).toBeVisible();
  await expect(page.getByLabel("Relay 주소")).toHaveValue(site);
  await page.getByLabel("토큰", { exact: true }).fill(token);
  await page.getByRole("button", { name: "연결" }).click();
}

test("토큰과 주소로 로그인하고, 암호화해 둔 정보로 다시 열며, 그림 요청에도 토큰을 붙인다", async ({ page }) => {
  // 로그인 전에는 화면 모듈(메모·계산기)의 첫 요청을 서버로 보내지 않는다. 토큰 확인(whoami)의 401만 서버에서 온다.
  const rejected: string[] = [];
  page.on("response", (response) => { if (response.status() === 401 && !response.url().endsWith("/api/v1/auth/whoami")) rejected.push(new URL(response.url()).pathname); });
  await login(page, "x".repeat(40));
  await expect(page.getByRole("alert")).toHaveText("토큰이 올바르지 않거나 폐기되었습니다.");
  await page.getByLabel("토큰", { exact: true }).fill("짧음");
  await page.getByRole("button", { name: "연결" }).click();
  await expect(page.getByRole("alert")).toContainText("토큰 형식이 올바르지 않습니다");

  await page.getByLabel("토큰", { exact: true }).fill(fixture.token);
  await page.getByRole("button", { name: "연결" }).click();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await expect(page.locator(".menubar .local-label")).toHaveText("원격 · 브라우저");
  await expect(page.getByText("다른 PC에서 남긴 기록").first()).toBeVisible();
  // 로그인 전에 실패한 메모 첫 목록은 몇 초 안에 스스로 다시 받는다.
  await expect.poll(() => page.evaluate(async () => (await fetch("/api/v1/notes")).status)).toBe(200);
  expect(rejected).toEqual([]);

  // 저장한 것은 암호문뿐이고, 토큰·주소가 그대로 보이지 않는다.
  const stored = await page.evaluate(() => localStorage.getItem("relay-web-credentials"));
  expect(stored).toBeTruthy();
  expect(stored).not.toContain(fixture.token);
  expect(stored).not.toContain("localhost");
  expect(JSON.parse(stored!)).toMatchObject({ v: 1, alg: "AES-GCM" });
  const extractable = await page.evaluate(() => new Promise<boolean | null>((resolve) => {
    const open = indexedDB.open("relay-web", 1);
    open.onsuccess = () => { const get = open.result.transaction("keys").objectStore("keys").get("credentials"); get.onsuccess = () => resolve((get.result as CryptoKey | undefined)?.extractable ?? null); };
  }));
  expect(extractable).toBe(false);

  // 다시 열어도 로그인 화면 없이 바로 데스크톱이 뜬다.
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await expect(page.getByRole("heading", { name: "Relay" })).toHaveCount(0);

  // 파일 올리기(fetch)와 그림 보기(<img>, 서비스 워커가 토큰을 붙임)가 원격 서버로 간다. 경로는 remote:/로 보인다.
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const result = await page.evaluate(async (pixel) => {
    const bytes = Uint8Array.from(atob(pixel), (char) => char.charCodeAt(0));
    const put = await fetch("/api/v1/remote/files/content?path=%2Fpixel.png", { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: bytes });
    const listing = await (await fetch("/api/v1/files?path=remote%3A%2F")).json() as { entries: { path: string }[] };
    const image = new Image();
    image.src = "/api/v1/files/content?path=remote%3A%2Fpixel.png";
    await image.decode();
    const open = await fetch("/api/v1/files/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: "remote:/pixel.png", action: "open" }) });
    return { put: put.status, paths: listing.entries.map((entry) => entry.path), width: image.naturalWidth, open: open.status };
  }, PIXEL.toString("base64"));
  expect(result.put).toBeLessThan(300);
  expect(result.paths).toEqual(expect.arrayContaining(["remote:/pixel.png", "remote:/remote-note.txt"]));
  expect(result.width).toBe(1);
  expect(result.open).toBe(403);
});

test("시험 화면은 시험 서버에만 로그인하고, 저장해 둔 주소가 다른 환경이면 토큰을 보내지 않고 로그아웃한다", async ({ page, context }) => {
  let environment = "", tokens = 0;
  // 시험 화면: nginx가 채우는 자리를 시험에서 채운다. 서버가 알리는 환경은 여기서 바꿔 가며 본다.
  await context.route((url) => url.pathname === "/" || /^\/v\/[^/]+\/index\.html$/.test(url.pathname), async (route) => { const response = await route.fetch(); await route.fulfill({ response, body: (await response.text()).replace('name="relay-environment" content=""', 'name="relay-environment" content="staging"') }); });
  await context.route("**/api/v1/**", async (route) => {
    if (route.request().headers().authorization) tokens += 1;
    if (!route.request().url().endsWith("/api/v1/health")) return route.continue();
    const response = await route.fetch(), body = await response.json() as Record<string, unknown>;
    await route.fulfill({ json: { ...body, environment } });
  });
  for (environment of ["production", ""]) {
    await login(page);
    await expect(page.getByRole("alert")).toContainText("시험 서버에만 연결합니다");
  }
  expect(tokens).toBe(0);
  environment = "staging";
  await page.getByRole("button", { name: "연결" }).click();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  expect(tokens).toBeGreaterThan(0);
  // 주소는 그대로인데 운영 서버로 바뀐 경우.
  environment = "production";
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.goto("about:blank");
  tokens = 0;
  await page.goto(site);
  await expect(page.getByRole("heading", { name: "Relay" })).toBeVisible();
  await expect(page.getByText("시험 서버에만 연결합니다")).toBeVisible();
  expect(tokens).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem("relay-web-credentials"))).toBeNull();
});

test("설정에서 로그아웃하면 암호문과 키를 지우고 로그인 화면으로 돌아간다", async ({ page }) => {
  await login(page);
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator('.dock-item[aria-label="설정"]').click();
  await expect(page.locator("#storage-info")).toContainText(site);
  await expect(page.locator("#storage-info")).toContainText("tester");
  // 쓰다 만 글과 보던 자리는 이 사람의 것이라 함께 지운다.
  await page.evaluate(() => { localStorage.setItem("relay-chat-drafts-v1", JSON.stringify({ a: { text: "나만 볼 글", files: [], links: [], at: Date.now() } })); localStorage.setItem("relay-mobile-app", "chat"); });
  await page.locator("#browser-logout").click();
  await expect(page.getByRole("status").filter({ hasText: "로그아웃했습니다" })).toBeVisible();
  await expect(page.getByLabel("토큰", { exact: true })).toHaveValue("");
  expect(await page.evaluate(() => ["relay-web-credentials", "relay-chat-drafts-v1", "relay-mobile-app"].map((key) => localStorage.getItem(key)))).toEqual([null, null, null]);
});

test("다른 계정이 로그인하면 앞사람의 글과 자리를 지우고, 같은 계정이면 남긴다", async ({ page }) => {
  const draft = JSON.stringify({ a: { text: "앞사람의 글", files: [], links: [], at: Date.now() } });
  await login(page);
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  const account = await page.evaluate(() => localStorage.getItem("relay-web-account"));
  // 주소와 이름은 그대로 남기지 않는다.
  expect(account).toMatch(/^[0-9a-f]{24}$/);
  const again = async (before: string) => {
    await page.evaluate(([draft, before]) => { localStorage.removeItem("relay-web-credentials"); localStorage.setItem("relay-chat-drafts-v1", draft!); localStorage.setItem("relay-web-account", before!); }, [draft, before]);
    await login(page);
    await expect(page.locator("#connection-state")).toContainText("연결됨");
    return page.evaluate(() => localStorage.getItem("relay-chat-drafts-v1"));
  };
  expect(await again(account!)).toContain("앞사람의 글");
  expect(await again("0".repeat(24))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem("relay-web-account"))).toBe(account);
});

test("내보낸 화면에서도 휴대폰 설치 안내가 로그인 없이 열리고 전체화면 매니페스트를 준다", async ({ page, context }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message)); page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(`${site}/mobile/install`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("홈 화면에서 바로 여세요");
  await expect(page.getByRole("main")).toHaveAttribute("data-state", "desktop");
  const manifest = await (await context.newCDPSession(page)).send("Page.getAppManifest");
  expect(manifest.url).toBe(`${site}/mobile.webmanifest`);
  expect([manifest.errors, JSON.parse(manifest.data!).display]).toEqual([[], "standalone"]);
  expect(errors).toEqual([]);
});

test("원격 모드로 켜 둔 PC의 파일을 브라우저에서 보고, 그림·글도 그 PC에서 받아 온다", async ({ page }) => {
  test.setTimeout(120_000);
  // PC 역할: 이 컴퓨터의 임시 폴더를 저장소로 쓰는 relay.exe를 원격 모드로 띄운다. 기기는 원격 서버에 먼저 등록한다.
  const pcDir = path.join(dir, "pc");
  const share = path.join(pcDir, "share");
  mkdirSync(share, { recursive: true });
  writeFileSync(path.join(share, "pc-note.txt"), "PC에 있는 메모");
  writeFileSync(path.join(share, "pc-pixel.png"), PIXEL);
  const registered = await (await fetch(`${fixture.url}/api/v1/devices/register`, { method: "POST",
    headers: { Authorization: `Bearer ${fixture.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: "test-pc", platform: process.platform }) })).json() as { device: { id: string } };
  writeFileSync(path.join(pcDir, "config.json"), JSON.stringify({ schemaVersion: 1, mode: "remote",
    remote: { url: fixture.url, token: fixture.token, deviceId: registered.device.id, deviceName: "test-pc" } }));
  const port = await freePort();
  // PC가 켜지기 전에 먼저 로그인해 첫 화면을 본다: 원격 서버만 보이고, PC가 붙으면 곧 PC 드라이브가 더해져야 한다.
  await login(page);
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  const before = await page.evaluate(async () => (await (await fetch("/api/v1/files/places")).json()) as { drives: { path: string }[]; pc?: unknown });
  expect(before.pc).toBeUndefined();
  expect(before.drives.map((drive) => drive.path)).toEqual(["remote:/"]);
  const pc = spawn(binary, ["web", "--data-dir", pcDir, "--port", String(port)], { cwd: pcDir, windowsHide: true, stdio: "pipe", env: { ...spawnEnv, RELAY_ALLOW_HTTP: "1" } });
  try {
    await expect.poll(() => page.evaluate(async () => ((await (await fetch("/api/v1/pcs")).json()) as { items: { online: boolean }[] }).items.some((item) => item.online)), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => page.evaluate(async () => ((await (await fetch("/api/v1/files/places")).json()) as { pc?: { name: string } }).pc?.name ?? null), { timeout: 10_000 }).toBe("test-pc");
    const note = path.join(share, "pc-note.txt");
    const pixel = path.join(share, "pc-pixel.png");
    const result = await page.evaluate(async ({ share, note, pixel }) => {
      const places = await (await fetch("/api/v1/files/places")).json() as { platform: string; drives: { path: string }[]; pc?: { name: string } };
      const listing = await (await fetch(`/api/v1/files?path=${encodeURIComponent(share)}`)).json() as { path: string; entries: { name: string; path: string }[] };
      const text = await (await fetch(`/api/v1/files/content?path=${encodeURIComponent(note)}`)).text();
      const image = new Image();
      image.src = `/api/v1/files/content?path=${encodeURIComponent(pixel)}`;
      await image.decode();
      const server = await (await fetch("/api/v1/files?path=remote%3A%2F")).json() as { entries: { path: string }[] };
      const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((response) => response.status);
      return { places, listing, text, width: image.naturalWidth, server: server.entries.map((entry) => entry.path),
        open: await post("/api/v1/files/open", { path: note, action: "open" }),
        mixed: await post("/api/v1/files/paste", { sources: [note], destination: "remote:/", mode: "copy" }) };
    }, { share, note, pixel });
    expect(result.places.pc?.name).toBe("test-pc");
    expect(result.places.platform).toBe(process.platform);
    expect(result.places.drives.map((drive) => drive.path)).toContain("remote:/");
    expect(result.listing.path).toBe(share);
    expect(result.listing.entries.map((entry) => entry.name)).toEqual(expect.arrayContaining(["pc-note.txt", "pc-pixel.png"]));
    expect(result.listing.entries.find((entry) => entry.name === "pc-note.txt")?.path).toBe(note);
    expect(result.text).toBe("PC에 있는 메모");
    expect(result.width).toBe(1);
    expect(result.server).toContain("remote:/remote-note.txt");
    expect(result.open).toBe(403);
    expect(result.mixed).toBe(403);

    // 파일 탐색기 창: PC 드라이브와 원격 서버 드라이브가 함께 보이고, PC 폴더를 열면 그 PC의 파일이 보인다.
    await page.locator('.dock-item[aria-label="파일 탐색기"]').click();
    const files = page.locator('.window[data-window="files"]');
    await expect(files.getByText("원격 서버").first()).toBeVisible();
  } finally {
    const done = new Promise((resolve) => pc.once("exit", resolve));
    pc.kill("SIGTERM");
    await done;
  }
});

test("원격 모드로 켜 둔 PC의 저장소를 휴대폰 브라우저에서 비교해 커밋하고 보내며 그 PC의 봇이 바꾼 파일을 본다. 나누기를 끄거나 PC가 꺼지면 그 까닭을 보인다", async ({ browser }) => {
  test.setTimeout(200_000);
  const pcDir = path.join(dir, "git-pc"), repo = path.join(pcDir, "sample"), bare = path.join(pcDir, "remote.git"), git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", ...args], { cwd: repo, windowsHide: true });
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "a.ts"), "const a = 1;\nconst b = 2;\n"); writeFileSync(path.join(repo, "pixel.png"), PIXEL);
  git("init", "-q", "-b", "main"); git("config", "core.autocrlf", "false"); git("config", "user.name", "Sample"); git("config", "user.email", "sample@example.invalid"); git("add", "-A"); git("commit", "-q", "-m", "처음");
  git("init", "-q", "--bare", "-b", "main", bare); git("remote", "add", "origin", bare); git("push", "-q", "-u", "origin", "main");
  writeFileSync(path.join(repo, "src", "a.ts"), "const a = 1;\nconst b = 3;\n"); writeFileSync(path.join(repo, "pixel.png"), Buffer.concat([PIXEL, Buffer.from([0])]));
  const { device } = await (await fetch(`${fixture.url}/api/v1/devices/register`, { method: "POST",
    headers: { Authorization: `Bearer ${fixture.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: "git-pc", platform: process.platform }) })).json() as { device: { id: string } };
  const port = await freePort();
  let pc: ChildProcess | null = null;
  const startPc = async (shareFiles: boolean) => {
    writeFileSync(path.join(pcDir, "config.json"), JSON.stringify({ schemaVersion: 1, mode: "remote", remote: { url: fixture.url, token: fixture.token, deviceId: device.id, deviceName: "git-pc", shareFiles, shareChat: true } }));
    pc = spawn(binary, ["web", "--data-dir", pcDir, "--port", String(port)], { cwd: pcDir, windowsHide: true, stdio: "pipe", env: { ...spawnEnv, RELAY_ALLOW_HTTP: "1", ...FAKE_AGENTS, RELAY_USER_HOME: pcDir } });
    const seen = async () => ((await (await fetch(`${fixture.url}/api/v1/pcs`, { headers: { Authorization: `Bearer ${fixture.token}` } })).json()) as { items: { id: string; online: boolean; git: boolean }[] }).items.find((item) => item.id === device.id);
    await expect.poll(async () => { const item = await seen(); return [item?.online, item?.git]; }, { timeout: 30_000 }).toEqual([true, shareFiles]);
  };
  const stopPc = async () => { if (!pc || pc.exitCode !== null || pc.signalCode !== null) return; const done = new Promise((resolve) => pc!.once("exit", resolve)); pc.kill("SIGTERM"); await done; };
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  try {
    await startPc(true);
    const phone = await context.newPage(), asked: string[] = [];
    // 그림(<img>)은 서비스 워커가 그 PC의 주소로 바꿔 보내므로 여기서 세지 않는다. 그림이 뜨는지로 본다.
    phone.on("request", (request) => { if (request.url().includes("/git/") && request.resourceType() !== "image") asked.push(new URL(request.url()).pathname); });
    await login(phone);
    await goApp(phone, "Git", "git");
    const app = appView(phone, "git"), row = (file: string) => app.locator(`.git-row[data-file="${file}"]`);
    // 바로 앞 시험의 PC가 아직 붙어 있는 것으로 보이면 PC마다 길이 하나씩 있다.
    await app.getByRole("button", { name: /^(git-pc에서 )?폴더 고르기$/ }).tap();
    const dialog = phone.getByRole("dialog");
    await dialog.getByLabel("폴더 찾기").fill(path.join(repo, "src"));
    await dialog.getByLabel("폴더 찾기").press("Enter");
    await dialog.getByRole("button", { name: "이 폴더 고르기" }).tap();
    await row("src/a.ts").tap();
    await expect(app.locator(".git-diff .cm-line", { hasText: "const b" })).toHaveText(["const b = 2;", "const b = 3;"]);
    await phone.getByRole("button", { name: "뒤로가기" }).tap();
    // 그림은 화면의 fetch를 거치지 않는다. 앞의 그림(Git이 가진 것)과 지금 그림(파일) 모두 그 PC에서 온다.
    await row("pixel.png").tap();
    await expect(app.locator(".git-pictures figcaption")).toHaveText([/1×1/, /1×1/]);
    await phone.getByRole("button", { name: "뒤로가기" }).tap();
    await expect(app.locator(".git-chip[data-kind=repo]")).toHaveText("samplegit-pc");
    // 고른 파일만 그 PC의 저장소에 커밋한다.
    await row("pixel.png").locator(".git-row-pick").tap();
    await app.locator(".git-steps button", { hasText: "커밋" }).tap();
    const sheet = phone.getByRole("dialog", { name: "커밋" });
    await sheet.getByRole("textbox", { name: "커밋 글" }).fill("휴대폰에서 커밋");
    await sheet.getByRole("button", { name: "커밋", exact: true }).tap();
    await expect(phone.locator(".copy-toast")).toContainText("커밋했습니다");
    await expect(row("src/a.ts")).toHaveCount(0);
    await expect(row("pixel.png")).toBeVisible();
    expect(String(git("show", "--format=%s", "--name-only", "HEAD")).trim().split(/\n+/)).toEqual(["휴대폰에서 커밋", "src/a.ts"]);
    // 그 PC에서 난 충돌도 여기서 푼다. 세 쪽을 읽고, 푼 글을 보내고, 합치는 커밋을 만드는 것까지 그 PC의 Git이 한다.
    git("checkout", "-q", "--", "pixel.png"); git("switch", "-q", "-c", "다른-일", "HEAD~1"); writeFileSync(path.join(repo, "src", "a.ts"), "const a = 1;\nconst b = 4;\n"); git("commit", "-q", "-a", "-m", "다른 값"); git("switch", "-q", "main");
    try { git("merge", "다른-일"); } catch { /* 충돌하면 1로 끝난다. */ }
    const doing = app.getByRole("region", { name: "하던 일" });
    await doing.getByRole("button", { name: "충돌 1개 남음" }).tap();
    await expect(app.getByRole("article", { name: "충돌 1/1" })).toContainText("받은 변경 · 다른-일");
    await app.getByRole("article", { name: "충돌 1/1" }).getByRole("button", { name: "받은 것" }).tap();
    await app.getByRole("button", { name: "풀기 완료" }).tap();
    await expect(doing).toContainText("모두 풀었습니다");
    await doing.getByRole("button", { name: "합치기 마치기" }).tap();
    await expect(phone.locator(".copy-toast")).toContainText("모두 마쳤습니다");
    expect([String(git("show", "HEAD:src/a.ts")), String(git("rev-list", "--parents", "-1", "HEAD")).trim().split(" ").length]).toEqual(["const a = 1;\nconst b = 4;\n", 3]);
    // 쌓인 커밋을 그 PC의 원격 저장소로 보낸다.
    await app.locator('button.git-chip[data-kind="branch"]').tap();
    await phone.getByRole("dialog", { name: "브랜치", exact: true }).getByRole("button", { name: /^보내기/ }).tap();
    await expect(phone.locator(".copy-toast")).toHaveText("커밋 3개를 보냈습니다.");
    expect(String(git("rev-parse", "HEAD"))).toBe(String(execFileSync("git", ["rev-parse", "main"], { cwd: bare, windowsHide: true })));
    // 그 PC의 봇이 답하는 동안 바뀐 파일도 답 아래에서 연다. 기록은 그 PC에 있다.
    const local = `http://127.0.0.1:${port}`;
    expect((await fetch(`${local}/api/v1/bots/native`, { method: "POST", headers: { Origin: local, "Content-Type": "application/json" }, body: JSON.stringify({ name: "작업실 조수", level: "work", projectPaths: [repo] }) })).status).toBeLessThan(300);
    await goApp(phone, "설정", "settings");
    await openLeft(phone);
    await left(phone).getByRole("button", { name: /^연결과 저장소/ }).tap();
    await phone.locator("#settings-pc").selectOption(device.id);
    await goApp(phone, "채팅", "chat");
    await openLeft(phone);
    await left(phone).getByRole("button", { name: "작업실 조수와 새 채팅" }).tap();
    const chat = appView(phone, "chat");
    await chat.getByLabel("보낼 말").fill("#edit 고쳐 줘");
    await chat.getByRole("button", { name: "보내기" }).tap();
    await editInTurn(repo, { "src/a.ts": "const a = 1;\nconst b = 5;\n" }, { data: pcDir });
    await chat.getByRole("button", { name: "파일 1개 바뀜 1줄 더함 1줄 지움" }).tap({ timeout: 45_000 });
    await expect(app.getByRole("heading", { name: "작업실 조수의 차례" })).toBeVisible();
    await row("src/a.ts").tap();
    await expect(app.locator(".git-diff .cm-line", { hasText: "const b" })).toHaveText(["const b = 4;", "const b = 5;"]);
    await shot(phone, "phone-away-turn");
    // 요청은 모두 그 PC에만 간다.
    expect(asked.length).toBeGreaterThan(3);
    expect(asked.filter((url) => !url.startsWith(`/api/v1/pcs/${device.id}/git/`))).toEqual([]);

    // 나누기를 끄고 다시 켠 PC와 꺼진 PC는 다른 안내다.
    await stopPc();
    await startPc(false);
    await phone.reload();
    await expect(app.getByRole("alert")).toContainText("git-pc의 파일 나누기가 꺼져 있습니다");
    await stopPc();
    await expect.poll(async () => { await app.getByRole("button", { name: "다시 시도" }).tap(); return app.getByRole("alert").textContent(); }, { timeout: 60_000, intervals: [1500] }).toContain("git-pc에 연결할 수 없습니다");
  } finally {
    await context.close();
    await stopPc();
  }
});

/** 진짜 에이전트 대신 도는 가짜(tests/fixtures/native-bot). 보낸 말에 #ask가 있으면 허락을 묻는다. */
const fake = (file: string) => JSON.stringify([path.join(root, "tests", "fixtures", "native-bot", file)]);
const BUN = path.join(root, "node_modules", "bun", "bin", "bun.exe");
const FAKE_AGENTS: Record<string, string> = {
  RELAY_CLAUDE_CLI: BUN, RELAY_CLAUDE_CLI_ARGS: fake("fake-agent.ts"),
  RELAY_CODEX_CLI: BUN, RELAY_CODEX_CLI_ARGS: fake("fake-engines.ts"),
  RELAY_ANTIGRAVITY_CLI: BUN, RELAY_ANTIGRAVITY_CLI_ARGS: fake("fake-engines.ts"),
  RELAY_GROK_CLI: BUN, RELAY_GROK_CLI_ARGS: fake("fake-engines.ts"),
  FAKE_AGENT_DELAY: "250", RELAY_NO_AGENT_USAGE: "0",
};

test("휴대폰과 다른 PC의 브라우저에서 원격 서버를 거쳐 PC의 봇과 채팅하고, PC가 꺼졌다 켜지면 저절로 이어진다", async ({ browser, page }, testInfo) => {
  test.setTimeout(300_000);
  const BOT = "집 PC 조수";
  const pcDir = path.join(dir, "chat-pc");
  mkdirSync(pcDir, { recursive: true });
  const { device } = await (await fetch(`${fixture.url}/api/v1/devices/register`, { method: "POST",
    headers: { Authorization: `Bearer ${fixture.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: "chat-pc", platform: process.platform }) })).json() as { device: { id: string } };
  writeFileSync(path.join(pcDir, "config.json"), JSON.stringify({ schemaVersion: 1, mode: "remote",
    remote: { url: fixture.url, token: fixture.token, deviceId: device.id, deviceName: "chat-pc" } }));
  const port = await freePort();
  const local = `http://127.0.0.1:${port}`;
  const startPc = async () => {
    const child = spawn(binary, ["web", "--data-dir", pcDir, "--port", String(port)], { cwd: pcDir, windowsHide: true, stdio: "pipe", env: { ...spawnEnv, RELAY_ALLOW_HTTP: "1", ...FAKE_AGENTS } });
    await expect.poll(() => fetch(`${local}/api/v1/health`, { signal: AbortSignal.timeout(2000) }).then((response) => response.status, () => 0), { timeout: 30_000 }).toBe(200);
    return child;
  };
  const stopPc = async (child: ChildProcess) => { const done = new Promise((resolve) => child.once("exit", resolve)); child.kill("SIGTERM"); await done; };
  const errors: string[] = [];

  // 휴대폰: 손가락으로 쓰는 좁은 화면. PC가 꺼져 있으면 기다리고 있다고 알린다.
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const phone = await context.newPage();
  for (const target of [phone, page]) target.on("pageerror", (error) => errors.push(error.message));
  await login(phone);
  // 휴대폰에서는 저절로 모바일 화면이 뜬다: 메뉴바도 독도 없다.
  await expect(phone.locator(".mobile")).toBeVisible();
  await expect(phone.locator(".menubar, .dock")).toHaveCount(0);
  // 로그인하면 홈에서 시작한다.
  await phone.getByRole("button", { name: "전체 앱" }).tap();
  await phone.locator(".mh-panel").getByRole("button", { name: "설정", exact: true }).tap();
  await expect(appView(phone, "settings")).toBeVisible();
  await openLeft(phone);
  await left(phone).getByRole("button", { name: /^연결과 저장소/ }).tap();
  await expect(appView(phone, "settings").locator(".settings-connection")).toContainText("연결됨");
  await phone.locator("#settings-pc").selectOption(device.id);
  await goApp(phone, "채팅", "chat");
  const chat = appView(phone, "chat");
  await expect(chat.getByText("봇이 있는 PC를 기다리고 있습니다")).toBeVisible();
  await openLeft(phone);
  await expect(left(phone).getByText("PC 연결을 기다리고 있습니다.")).toBeVisible();
  await phone.screenshot({ path: testInfo.outputPath("phone-away.png") });

  let pc = await startPc();
  try {
    // 봇은 PC에서 만들거나 휴대폰·웹에서 바로 만들고 설정할 수 있다.
    const made = await fetch(`${local}/api/v1/bots/native`, { method: "POST", headers: { Origin: local, "Content-Type": "application/json" }, body: JSON.stringify({ name: BOT, ask: true }) });
    expect(made.status).toBeLessThan(300);
    const group = left(phone).getByRole("button", { name: `${BOT}와 새 채팅` });
    await expect(group).toBeVisible({ timeout: 45_000 });
    await expect(left(phone).locator(".m-pc")).toContainText("chat-pc");
    // 휴대폰에서도 봇 만들기와 봇 설정(권한·성격·기억·예약)을 바로 열고 저장할 수 있다.
    await expect(left(phone).locator(`button[aria-label="${BOT} 설정"]`)).toBeVisible();
    await expect(left(phone).locator('button[aria-label="봇 만들기"]')).toBeVisible();
    await left(phone).locator(`button[aria-label="${BOT} 설정"]`).tap();
    const phoneDialog = phone.locator(".planner-dialog.botset");
    await expect(phoneDialog).toBeVisible();
    await phoneDialog.getByRole("tab", { name: "성격" }).tap();
    await expect(phoneDialog.getByLabel("고정 영역")).toBeEnabled();
    await phoneDialog.getByLabel("고정 영역").fill("- 휴대폰에서 저장한 성격");
    await phoneDialog.getByRole("button", { name: "저장" }).tap();
    await expect(phoneDialog.locator(".botset-saved")).toContainText("저장했습니다");
    await phoneDialog.getByRole("tab", { name: "예약" }).tap();
    await phoneDialog.getByRole("button", { name: "새 예약" }).tap();
    await phoneDialog.getByLabel("시킬 말").fill("모바일 예약");
    await phoneDialog.getByRole("button", { name: "예약 만들기" }).tap();
    await expect(phoneDialog.getByRole("article", { name: "모바일 예약" })).toBeVisible();
    await phoneDialog.getByRole("button", { name: "지우기" }).tap();
    await phone.getByRole("alertdialog").getByRole("button", { name: "지우기" }).tap();
    await expect(phoneDialog.getByRole("article", { name: "모바일 예약" })).toHaveCount(0);
    await phoneDialog.getByRole("button", { name: "닫기" }).tap();
    await expect(phoneDialog).toHaveCount(0);
    await phone.screenshot({ path: testInfo.outputPath("phone-list.png") });

    await group.tap();
    await expect(left(phone)).not.toHaveAttribute("data-open", "");
    const input = chat.getByLabel("보낼 말");
    const send = chat.getByRole("button", { name: "보내기" });
    const replies = chat.locator('.chat-msg[data-role="assistant"]');
    await expect(chat.locator(".chat-welcome")).toBeVisible();
    // 화면 키보드가 저절로 뜨지 않고, 글자가 작아 iOS가 화면을 확대하지 않는다.
    await expect(input).not.toBeFocused();
    expect(await input.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // 모델을 고르고, Enter로 줄을 바꾸고, 단추로 보낸다.
    const model = chat.getByRole("combobox", { name: /^모델/ });
    await expect(model).toBeVisible({ timeout: 20_000 });
    await model.tap();
    await phone.getByRole("option", { name: "Opus Fake" }).tap();
    await expect(model).toHaveText("Opus Fake");
    await input.tap();
    await input.fill("밖에서 보내는 말");
    await input.press("End");
    await input.press("Enter");
    await input.pressSequentially("두 번째 줄");
    await expectTyped(input, "밖에서 보내는 말\n두 번째 줄");

    // 휴대폰 키보드가 뜨면(보이는 높이가 줄면) 입력창이 그 위에 붙는다.
    await phone.setViewportSize({ width: 390, height: 440 });
    await expect(phone.locator("html")).toHaveAttribute("data-keyboard", "");
    await expect.poll(async () => { const box = await send.boundingBox(); return box ? Math.round(440 - box.y - box.height) : -1; }).toBeLessThan(30);
    await phone.screenshot({ path: testInfo.outputPath("phone-keyboard.png") });
    await phone.setViewportSize({ width: 390, height: 780 });
    await expect(phone.locator("html")).not.toHaveAttribute("data-keyboard", "");

    await send.tap();
    await expect(replies.first().locator(":scope > .chat-reply .chat-prose")).toContainText("밖에서 보내는 말", { timeout: 30_000 });
    await expect(replies.first().locator(".chat-stats")).toContainText("opus");
    await phone.screenshot({ path: testInfo.outputPath("phone-chat.png") });

    // 그림을 붙이고, 봇이 묻는 일을 허락한다.
    await phone.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await chat.locator('.chat-composer input[type="file"]').setInputFiles({ name: "사진.png", mimeType: "image/png", buffer: PIXEL });
    const thumb = chat.locator(".chat-composer .chat-chip-thumb");
    await expect.poll(() => thumb.evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 15_000 }).toBe(1);
    await input.fill("#ask 올려 주세요");
    await send.tap();
    const ask = chat.locator(".chat-ask");
    await expect(ask).toContainText("git push origin main", { timeout: 30_000 });
    await phone.screenshot({ path: testInfo.outputPath("phone-ask.png") });
    await ask.getByRole("button", { name: "허락", exact: true }).tap();
    await expect(replies.nth(1).locator(":scope > .chat-reply .chat-prose")).toContainText("#ask 올려 주세요", { timeout: 30_000 });

    // 화면을 새로 열어도 보던 채팅이 바로 뜬다(휴대폰 브라우저는 다른 앱에 다녀오면 화면을 처음부터 연다).
    await phone.reload();
    await expect(chat.locator(".chat-msg")).toHaveCount(4, { timeout: 30_000 });

    // 다른 PC의 브라우저에서 같은 채팅을 본다.
    await keepChatPanel(page);
    await login(page);
    await expect(page.locator("#connection-state")).toContainText("연결됨");
    await page.locator('.dock-item[aria-label="설정"]').click();
    await page.locator("#settings-pc").selectOption(device.id);
    await page.locator('.dock-item[aria-label="채팅"]').click();
    const wide = page.locator('.window[data-window="chat"]');
    await wide.locator(".chat-bot-toggle", { hasText: BOT }).click({ timeout: 45_000 });
    await wide.locator(".chat-thread").first().click();
    await expect(wide.locator(".chat-msg")).toHaveCount(4, { timeout: 30_000 });
    await wide.getByLabel("보낼 말").fill("웹에서 이어서");
    await wide.getByLabel("보낼 말").press("Enter");
    await expect(wide.locator('.chat-msg[data-role="assistant"]').nth(2).locator(":scope > .chat-reply .chat-prose")).toContainText("웹에서 이어서", { timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("web-chat.png") });
    // 웹에서도 봇 만들기·설정과 입력창 모드 전환을 쓸 수 있고, PC 화면의 외부 앱 열기만 막는다.
    await expect(wide.locator(`button[aria-label="${BOT} 설정"]`)).toBeVisible();
    await expect(wide.locator('button[aria-label="봇 만들기"]')).toBeVisible();
    await wide.locator('button[aria-label="봇 만들기"]').click();
    const webDialog = page.locator(".planner-dialog.botset");
    await webDialog.locator("#botset-name").fill("웹에서 만든 봇");
    await webDialog.getByRole("button", { name: "봇 만들기" }).click();
    await expect(webDialog).toHaveCount(0);
    await expect.poll(async () => ((await (await fetch(`${local}/api/v1/bots/native`)).json()) as { items: Array<{ name: string }> }).items.some((item) => item.name === "웹에서 만든 봇")).toBe(true);
    await wide.locator('button[aria-label="웹에서 만든 봇 설정"]').click();
    await webDialog.getByRole("button", { name: "봇 지우기" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "지우기" }).click();
    await expect(webDialog).toHaveCount(0);
    await expect.poll(async () => ((await (await fetch(`${local}/api/v1/bots/native`)).json()) as { items: Array<{ name: string }> }).items.some((item) => item.name === "웹에서 만든 봇")).toBe(false);
    const refused = await page.evaluate(async () => {
      const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((response) => response.status);
      const { items } = await (await fetch("/api/v1/chats")).json() as { items: Array<{ id: string }> };
      return [await post(`/api/v1/chats/${items[0]!.id}/open`, {})];
    });
    expect(refused).toEqual([403]);

    // 휴대폰에도 이어 온 말이 보인다. PC가 꺼지면 기다리고, 다시 켜지면 저절로 이어진다.
    await expect(chat.locator(".chat-msg")).toHaveCount(6, { timeout: 30_000 });
    await stopPc(pc);
    await expect(chat.locator(".chat-away")).toBeVisible({ timeout: 60_000 });
    await expect(chat.locator(".chat-msg")).toHaveCount(6);
    await phone.screenshot({ path: testInfo.outputPath("phone-lost.png") });
    pc = await startPc();
    await expect(chat.locator(".chat-away")).toHaveCount(0, { timeout: 60_000 });
    await input.fill("다시 왔어요");
    await send.tap();
    await expect(replies.nth(3).locator(":scope > .chat-reply .chat-prose")).toContainText("다시 왔어요", { timeout: 30_000 });
    expect(errors).toEqual([]);
  } finally {
    await stopPc(pc);
    await context.close();
  }
});

test("서버에 새 화면이 올라와도 쓰던 화면을 그대로 열고, 공개 목록을 보고 새 버전을 알린다", async ({ page, context }, testInfo) => {
  test.setTimeout(150_000);
  const { current, build } = { current: hosted.current, build: manifestOf(hosted.current).build };
  try {
    // 지금 화면이 2.11.1로 공개돼 있다.
    hosted.releases = first("2.11.1");
    currentRelease(hosted.releases)!.components.web.build = build;
    await login(page);
    await expect(page.locator("#connection-state")).toContainText("연결됨");
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    const now = (one: Page) => one.locator('meta[name="relay-build"]').getAttribute("content");
    const shelves = () => page.evaluate(async () => (await caches.keys()).filter((name) => name.startsWith("relay-web-build-")));
    expect(await shelves()).toEqual([`relay-web-build-${build}`]);
    await page.locator('.dock-item[aria-label="설정"]').click();
    const settings = page.locator("#update-settings");
    await settings.locator("#update-check").click();
    await expect(settings.locator("#update-state")).toHaveText("최신 버전입니다");
    await expect(settings.locator("#update-current")).toHaveText("RELAY v2.11.1");

    // 확인 간격은 이 브라우저에 남고, 고른 만큼 지났을 때만 스스로 다시 본다.
    await expect(settings.locator("#update-every")).toHaveText("5분");
    await settings.locator("#update-every").click();
    await page.getByRole("option", { name: "10분" }).click();
    await expect(settings.locator("#update-every")).toHaveText("10분");
    let looks = 0;
    const count = (request: { url(): string }) => { if (request.url().endsWith("/releases.json")) looks++; };
    page.on("request", count);
    const ago = (minutes: number) => page.evaluate((ms) => { const kept = JSON.parse(localStorage.getItem("relay-update-v1")!); localStorage.setItem("relay-update-v1", JSON.stringify({ ...kept, checkedAt: Date.now() - ms, triedAt: Date.now() - ms })); }, minutes * 60_000);
    await ago(8); await page.waitForTimeout(6500);
    expect(looks).toBe(0);
    await ago(10);
    await expect.poll(() => looks, { timeout: 12_000 }).toBe(1);
    await expect.poll(() => page.evaluate(() => { const kept = JSON.parse(localStorage.getItem("relay-update-v1")!); return [kept.every, Date.now() - kept.checkedAt < 60_000]; })).toEqual([10, true]);
    page.off("request", count);

    // 다른 기기나 관리자가 서버의 화면을 바꿨다. 새로 고치거나 새 탭을 열어도 쓰던 화면이 열린다.
    deploy("next1", "2.12.0");
    await page.reload();
    await expect(page.locator("#connection-state")).toContainText("연결됨");
    expect(await now(page)).toBe(build);
    const other = await context.newPage();
    await other.goto(`${site}/sessions/none`);
    expect(await now(other)).toBe(build);
    // 존재하지 않는 세션 링크여도 새 탭의 첫 응답이 끝난 뒤에 초점을 전환한다.
    await expect(other.locator("#connection-state")).toContainText(/연결됨|연결 끊김/);
    // 알림은 나중에 앞에 온 탭의 것이다. 새 탭이 다 떠서 제 소식을 알린 뒤에 앞 탭으로 돌아가야 차례가 뒤바뀌지 않는다.
    await expect.poll(() => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("relay-update-windows-v1") ?? "{}").windows ?? {}).length), { timeout: 60_000 }).toBe(2);
    // 헤드리스에서는 탭을 앞으로 가져와도 초점 소식이 오지 않는다.
    await page.bringToFront(); await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await settings.locator("#update-check").click();
    const notice = page.locator("#update-notice");
    await expect(notice).toContainText("2.11.1 → 2.12.0", { timeout: 15_000 });
    await page.waitForTimeout(1500);
    await expect(other.locator("#update-notice")).toHaveCount(0);
    await expect(settings).toContainText("이 브라우저의 Relay 화면만 새로 엽니다.");
    await page.screenshot({ path: testInfo.outputPath("web-notice.png") });
    // 알림을 닫으면 이 브라우저의 모든 탭에서 다시 보이지 않는다.
    await notice.getByRole("button", { name: "알림 닫기" }).click();
    await page.reload(); await page.waitForTimeout(6000);
    await expect(notice).toHaveCount(0); await expect(other.locator("#update-notice")).toHaveCount(0);
    expect(await now(page)).toBe(build);

    // 받기만 해서는 바뀌지 않고, 고른 뒤 다시 열 때 바뀐다. 다시 설치하거나 로그인하지 않는다.
    const tell = (type: string) => page.evaluate((type) => new Promise<unknown>((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = ({ data }) => { if (data.ok || data.error) resolve(data); };
      navigator.serviceWorker.controller!.postMessage({ type, build: "next1" }, [port2]);
    }), type);
    expect(await tell("relay-web-prepare")).toEqual({ ok: true });
    await page.reload();
    expect(await now(page)).toBe(build);
    expect(await tell("relay-web-use")).toEqual({ ok: true });
    await page.reload();
    await expect(page.locator("#connection-state")).toContainText("연결됨");
    expect(await now(page)).toBe("next1");
    // 제대로 떴다고 알리면 앞 화면을 치운다.
    await expect.poll(shelves, { timeout: 10_000 }).toEqual(["relay-web-build-next1"]);
    await page.locator('.dock-item[aria-label="설정"]').click();
    await expect(settings.locator("#update-state")).toHaveText("최신 버전입니다");
    await expect(settings.locator("#update-current")).toHaveText("RELAY v2.12.0");
  } finally { hosted.current = current; hosted.releases = null; }
});

test("설정에서 업데이트를 누르면 이 브라우저의 화면만 바꾸고, 바쁘거나 취소했거나 파일이 다르면 쓰던 화면에 머문다", async ({ page, context }, testInfo) => {
  test.setTimeout(150_000);
  const { current, build } = { current: hosted.current, build: manifestOf(hosted.current).build };
  try {
    hosted.releases = first("2.11.1");
    currentRelease(hosted.releases)!.components.web.build = build;
    await login(page);
    await expect(page.locator("#connection-state")).toContainText("연결됨");
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    const now = (one: Page) => one.locator('meta[name="relay-build"]').getAttribute("content");
    const settings = page.locator("#update-settings"), install = settings.locator("#update-install"), why = settings.locator("#update-why"), step = settings.locator("#update-step");
    const other = await context.newPage();
    await other.goto(site);
    await expect(other.locator("#connection-state")).toContainText("연결됨");
    await page.bringToFront();
    deploy("press1", "2.12.0");
    // 앞 화면과 같은 파일은 다시 받지 않으므로, 받는 동안을 보려고 하나를 바꿔 둔다.
    rewrite(hosted.current, "/app.js", (text) => `${text}\n/* 2.12.0 */`);
    await page.locator('.dock-item[aria-label="설정"]').click();
    await settings.locator("#update-check").click();
    await expect(install).toHaveText("업데이트");

    // 다른 탭에 쓰던 글이 있으면 받지 않고 까닭을 보인다.
    await other.evaluate(() => { const field = document.createElement("textarea"); field.id = "draft"; document.body.append(field); field.value = "쓰던 글"; field.focus(); });
    await expect(why).toContainText("다른 탭: 입력 칸에 쓰던 글이 있습니다", { timeout: 15_000 });
    await expect(install).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath("install-busy.png") });
    // 끝나면 단추만 다시 열리고 스스로 설치하지 않는다.
    await other.evaluate(() => document.querySelector("#draft")!.remove());
    await expect(install).toBeEnabled({ timeout: 15_000 });
    await page.waitForTimeout(2000);
    expect(await now(page)).toBe(build);

    // 받는 동안 취소하면 쓰던 화면 그대로다.
    hosted.slow = 2500;
    await install.click();
    await expect(step).toHaveText("새 화면을 받는 중입니다", { timeout: 10_000 });
    await page.screenshot({ path: testInfo.outputPath("install-download.png") });
    await settings.locator("#update-cancel").click();
    await expect(install).toHaveText("업데이트");
    await page.reload();
    expect(await now(page)).toBe(build);
    const open = async () => { if (!await settings.isVisible()) await page.locator('.dock-item[aria-label="설정"]').click(); await expect(install).toBeVisible(); };

    // 받은 파일이 목록의 해시와 다르면 쓰지 않는다.
    hosted.slow = 0; hosted.broken = "/app.js";
    await open(); await install.click();
    await expect(why).toContainText("새 화면을 다 받지 못했습니다", { timeout: 15_000 });
    await expect(install).toHaveText("다시 시도");
    await page.screenshot({ path: testInfo.outputPath("install-failed.png") });
    expect(await now(page)).toBe(build);
    hosted.broken = "";

    // 받는 사이에 철회되면 바꾸지 않는다.
    const open2120 = hosted.releases!;
    hosted.slow = 2500;
    await install.click();
    await expect(step).toHaveText("새 화면을 받는 중입니다", { timeout: 10_000 });
    hosted.releases = withdraw(open2120, currentRelease(open2120)!.id, "오류", "2026-12-17T01:00:00.000Z");
    await expect(settings.locator("#update-state")).toHaveText("최신 버전입니다", { timeout: 20_000 });
    await expect(install).toHaveCount(0);
    expect(await now(page)).toBe(build);
    hosted.slow = 0;

    // 다음 버전이 나왔다. 누른 탭이 바뀌면 다른 탭도 하던 일이 없으므로 새 화면이 된다.
    deploy("press2", "2.12.1");
    await settings.locator("#update-check").click();
    await expect(settings.locator("#update-new")).toHaveText("새 버전 2.12.1");
    await install.click();
    await expect.poll(() => now(page).catch(() => null), { timeout: 20_000 }).toBe("press2");
    await expect(page.locator("#connection-state")).toContainText("연결됨");
    await expect.poll(() => now(other).catch(() => null), { timeout: 20_000 }).toBe("press2");
    await expect(other.locator("#connection-state")).toContainText("연결됨");
    if (!await settings.isVisible()) await page.locator('.dock-item[aria-label="설정"]').click();
    await expect(settings.locator("#update-current")).toHaveText("RELAY v2.12.1");
    await expect(settings.locator("#update-state")).toHaveText("최신 버전입니다");
    await expect(page.locator("#update-notice")).toHaveCount(0);
  } finally { Object.assign(hosted, { current, releases: null, slow: 0, broken: "" }); }
});
