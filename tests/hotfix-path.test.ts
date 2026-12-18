import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { checkHotfix, fixesIn, git, touchedSince } from "../scripts/release/components";
import { changedComponents, judge, offerFor, withdraw } from "../src/release/manifest";
import { candidate, first, released, at } from "./release-fixture";
import { cleanup, temporary } from "./helpers";

test("2.11.1에서 만든 2.11.2 수정만 허용하고 2.15.0은 반영 뒤 다시 판정한다", () => {
  const dir = temporary();
  const run = (...args: string[]) => git(["-c", "user.name=Relay", "-c", "user.email=relay@example.invalid", "-c", "commit.gpgsign=false", ...args], dir).trim();
  function change(file: string, text: string, fix = false) {
    writeFileSync(path.join(dir, file), text);
    run("add", file);
    run("commit", "-qm", text + (fix ? "\n\nRelay-Fix: login-loop" : ""));
    return run("rev-parse", "HEAD");
  }
  try {
    run("init", "-q", "-b", "main");
    const base = change("base", "2.11.1");
    const dev = change("feature", "2.15.0");
    expect(() => checkHotfix(base, dev, dir)).toThrow("Relay-Fix");
    run("checkout", "-q", "-b", "hotfix/2.11.2", base);
    const fix = change("login", "login correction", true);
    change("package.json", "2.11.2");
    checkHotfix(base, "HEAD", dir);
    expect(run("diff", "--name-only", base, "HEAD")).not.toContain("feature");
    expect(touchedSince(base, "HEAD", dir).client).toBe(false);
    const live = first("2.11.1");
    const hot = candidate("2.11.2", { api: "fix" }, { fixes: fixesIn("HEAD", dir), kind: "hotfix", touched: { server: true, client: false } });
    const scope = changedComponents(hot, live.releases[0]);
    expect(scope).toEqual(["api"]);
    const patched = released(live, hot, scope);
    expect(offerFor(patched, { app: "2.11.1", cli: "2.11.1" })).toBeNull();
    const judgeMain = (expected: string | null) => judge(candidate("2.15.0", {}, { fixes: fixesIn("main", dir) }), patched, { scope: ["api"], expected, required: [] }).map(x => x.code);
    expect(judgeMain(live.current)).toEqual(["BASE_MOVED", "FIX_MISSING"]);
    run("checkout", "-q", "main");
    run("cherry-pick", fix);
    expect(run("show", "HEAD:login")).toBe("login correction");
    expect(judgeMain(patched.current)).toEqual([]);
    const app = released(live, { ...hot, touched: { server: false, client: true } }, ["app", "cli", "setup"], "로그인 복구");
    expect(offerFor(app, { app: "2.11.1", cli: "2.11.1" })?.reason).toBe("로그인 복구");
    expect(offerFor(withdraw(app, "r-2.11.2", "취소", at), { app: "2.11.1", cli: "2.11.1" })).toBeNull();
  } finally { cleanup(dir); }
}, 30000);
