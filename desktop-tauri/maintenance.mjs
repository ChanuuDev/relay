// 시험 전용 두 빌드만 임시 루트에 복사한다. 설치된 CLI나 운영 저널은 사용하지 않는다.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { setTimeout as delay } from "node:timers/promises";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.env.RELAY_HIDDEN_DESKTOP !== "1" || !process.argv[2])
  throw Error("Run via scripts/full-speed.ts with a prior CLI build");
const root = await mkdtemp(join(tmpdir(), "relay-trial-"));
const prior = process.argv[2],
  bundle = join(root, "relay.bundle.exe"),
  target = join(root, "relay.exe");
const backup = join(root, "relay-preview-previous.exe");
const journal = join(root, "relay-preview-cli.json");
const data = join(root, "data");
const hash = async (path) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
const phase = async () => JSON.parse(await readFile(journal, "utf8")).phase;
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(RELAY_|WEBVIEW2_|CLAUDE_|GROK_|CODEX_)/i.test(key)),
  ),
  RELAY_DATA_DIR: data,
  RELAY_TRIAL_PROFILE: join(root, "profile"),
  RELAY_TRIAL_PORT: String(port),
  RELAY_USER_HOME: join(root, "home"),
  RELAY_SKIP_HOOK_INSTALL: "1",
  CODEX_HOME: join(root, "home", ".codex"),
};
const preview = "desktop-tauri/target/debug/relay-preview.exe";
async function notice(text) {
  const free = createServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  const debug = free.address().port;
  await new Promise((resolve) => free.close(resolve));
  const child = spawn(preview, [], {
    env: { ...env, RELAY_TRIAL_PROFILE:join(root,"notice-"+crypto.randomUUID()), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug },
    windowsHide: true,
    stdio: "ignore",
  });
  const endpoint = "http://127.0.0.1:" + debug;
  let browser;
  try {
    for (let i = 0; i < 80; i++) {
      if (await fetch(endpoint + "/json/version").catch(() => null)) break;
      await delay(150);
    }
    browser = await chromium.connectOverCDP(endpoint);
    const ctx = browser.contexts()[0];
    const page = ctx.pages()[0] ?? (await ctx.waitForEvent("page", { timeout: 5000 }));
    await page.getByText(text).waitFor({ timeout: 5000 });
    assert.equal(ctx.pages().length, 1);
    assert(
      await page.evaluate(() =>
        window.__TAURI_INTERNALS__.invoke("start_local", { port: 1024 }).then(
          () => false,
          () => true,
        ),
      ),
    );
    assert.equal(await fetch("http://127.0.0.1:" + port + "/api/v1/health").catch(() => null), null);
  } finally {
    await browser?.close();
    if (child.exitCode === null) {
      const ended = once(child, "exit");
      child.kill();
      await ended;
    }
  }
}
async function run(expected, stop = "") {
  const child = spawn(preview, ["--trial-install"], {
    env: { ...env, RELAY_TRIAL_CHECKPOINT: stop },
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let output = "";
  let checkpoint;
  const reached = new Promise((resolve) => {
    checkpoint = resolve;
  });
  child.stderr.on("data", (buf) => {
    output += buf.toString();
    if (output.includes("preview checkpoint")) checkpoint(true);
  });
  const closed = once(child, "close", { signal: AbortSignal.timeout(90000) });
  try {
    if (stop) {
      assert(await Promise.race([reached, closed.then(() => false)]), "checkpoint " + stop);
      assert.equal(await phase(), stop);
      await run("Busy");
      child.kill();
      await closed;
    } else {
      const [code] = await closed;
      assert.equal(code, output.includes("preview rejected:") ? 3 : 0, expected);
      assert(output.includes(": " + expected), expected);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

try {
  await mkdir(data);
  await copyFile("dist/relay.exe", bundle);
  const old = await hash(prior),
    next = await hash(bundle);
  assert(old !== next);
  await notice(/Relay CLI를 찾지 못했습니다/);
  await assert.rejects(readFile(target), { code: "ENOENT" });
  await run("verified-isolated");
  assert((await hash(target)) === next);
  await run("same");
  console.log("first install, health and same hash OK");
  await copyFile(prior, target);
  await notice(/호환되는 CLI/);
  for (const [name, phases] of [
    ["relay-desktop-update.json", ["waiting", "installing", "verifying"]],
    ["relay-handoff.json", ["freezing", "copying", "activating"]],
    ["relay-update.json", ["staging", "registering"]],
  ]) {
    for (const phase of phases) {
      await writeFile(join(root, name), JSON.stringify({ phase }));
      await run("UpdatePending");
    }
    await rm(join(root, name));
  }
  await writeFile(join(root, "relay-update.json"), JSON.stringify({ phase: "switching" }));
  await run("ManualRecovery");
  await rm(join(root, "relay-update.json"));
  assert((await hash(target)) === old);
  console.log("desktop, handoff, legacy update and missing backup blocked OK");
  await run(null, "staging");
  await notice(/앱 전환이 끝나지/);
  await run("staging-aborted");
  assert((await hash(target)) === old);
  await run(null, "switching");
  await run("rolled-back");
  assert((await hash(target)) === old);
  console.log("staging and switching interruption OK");
  await run(null, "verifying");
  assert((await hash(target)) === next);
  await run(null, "rollback");
  await writeFile(backup, "changed");
  await run("ManualRecovery");
  assert((await hash(target)) === next);
  await copyFile(prior, backup);
  await run("rolled-back");
  assert.equal(await phase(), "rolled-back");
  assert((await hash(target)) === old);
  console.log("verification and rollback interruption, changed backup refused OK");
  await run(null, "registering");
  await run("verified-isolated");
  assert.equal(await phase(), "completed");
  assert((await hash(target)) === next);
  await writeFile(bundle, "changed");
  await run("Integrity");
  assert((await hash(target)) === next);
  console.log("registration checkpoint, reverified server and hash mismatch OK");
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
