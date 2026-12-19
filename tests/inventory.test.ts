import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NativeBot } from "@relay/core";
import { discover, manual, type Environment } from "../src/bots/native/inventory-scan";
import { assignSkills, assignedSkills, writeSkill } from "../src/bots/native/skills";

let env: Environment;
const a = "bot_000000000001",
  b = "bot_000000000002";
const skill = "---\nname: draw\ndescription: Draw\n---\n";
function put(file: string, text: string) {
  const dest = path.join(env.home, file);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, text);
  return dest;
}
beforeEach(() => {
  const home = mkdtempSync(path.join(tmpdir(), "inventory-"));
  env = {
    home,
    root: path.join(home, "data", "bots"),
    bots: [a, b].map(
      (id) => ({ id, name: id, level: "full", engine: "codex", mcp: "", projectPaths: [], allowedTools: [] }) as unknown as NativeBot
    ),
  };
  put(".codex/config.toml", '[mcp_servers.docs]\ncommand="node"\nargs=["server.js"]');
  put(".claude/skills/draw/SKILL.md", skill);
  put(".claude/skills/draw/scripts/main.js", "1");
  put(".gemini/config/mcp_config.json", JSON.stringify({ mcpServers: { docs: { command: "node", env: { KEY: "sample-private" } } } }));
});
afterEach(() => rmSync(env.home, { force: true, recursive: true }));

test("discovery keeps distinct sources, legacy assignments and originals, never copies credentials", () => {
  writeSkill(env.root, "draw", skill);
  assignSkills(env.root, a, ["draw"]);
  env.bots[0]!.mcp = JSON.stringify({ mcpServers: { docs: { command: "node", args: ["--token", "sample-private"] } } });
  const scan = () => discover(env, ["codex", "claude", "antigravity", "relay", "pc"], [], true);
  const first = scan();
  expect(first.warnings).toEqual([]);
  expect(first).toEqual(scan());
  expect(JSON.stringify(first)).not.toContain("sample-private");
  expect(new Set(first.found.filter((d) => d.tool.name === "docs").map((d) => d.tool.id)).size).toBe(3);
  expect(first.found.find((d) => d.tool.engine === "claude")?.tool.files).toBe(2);
  expect(first.found.some((d) => d.tool.kind === "cli")).toBe(true);
  expect(assignedSkills(env.root, a)).toEqual(["draw"]);
  expect(readFileSync(path.join(env.home, ".claude/skills/draw/SKILL.md"), "utf8")).toBe(skill);
  expect(() => manual("mcp", "demo", '{"url":"https://example.invalid/mcp?token=sample-private"}')).toThrow();
  put(".claude/skills/draw/token.txt", "token=sample-private");
  expect(scan().found.find((d) => d.tool.engine === "claude")?.content).toBeUndefined();
});

import { catalog, type Op } from "../src/bots/native/inventory";
function draw(): Op[] {
  const def = discover(env, ["claude"], [], true).found[0]!;
  return [
    { op: "import", targetId: def.tool.id, as: "d" },
    { op: "pin", botId: a, itemRef: "d" },
  ];
}
test("approved snapshots are immutable, retry is idempotent and stale reviews fail atomically", () =>
  catalog(env, (db) => {
    const stale = db.plan(0, draw());
    put(".claude/skills/draw/scripts/main.js", "2");
    expect(() => db.apply(stale.id)).toThrow();
    expect(db.current().revision).toBe(0);
    const p = db.plan(0, draw(), "bot");
    expect(() => db.apply(p.id, "bot")).toThrow();
    const first = db.apply(p.id);
    expect(db.apply(p.id)).toEqual(first);
    put(".claude/skills/draw/scripts/main.js", "3");
    const update = db.plan(1, [draw()[0]!, draw()[0]!]);
    db.apply(update.id);
    const { state } = db.current();
    expect(state.items[0]!.versions).toHaveLength(2);
    expect(state.rules[0]!.tool.digest).toBe(state.items[0]!.versions[0]!.digest);
    expect(() => db.rollback(first.id)).toThrow();
    db.apply(db.rollback(update.id).id);
    expect(db.current().state.items[0]!.versions).toHaveLength(1);
  }));
test("bulk assignment respects exclusions and contradictory plans leave no changes", () =>
  catalog(env, (db) => {
    const targetId = draw()[0]!.targetId!;
    db.apply(db.plan(0, [...draw(), { op: "exclude", botId: b, targetId }, { op: "group", name: "디자인", ids: [targetId] }]).id);
    const p = db.plan(1, [{ op: "bundle", botId: b, name: "디자인" }]);
    expect(p.lines[0]).toContain("제외 유지");
    expect(() =>
      db.plan(1, [
        { op: "inherit", botId: b, targetId },
        { op: "pin", botId: b, targetId },
      ])
    ).toThrow();
    expect(() => db.plan(1, [{ op: "delete", targetId }])).toThrow();
    expect(db.current().state.rules[1]?.action).toBe("exclude");
  }));

import { inventoryRun, previewFor } from "../src/bots/native/inventory-run";
import { codexCommand } from "../src/bots/native/codex.engine";
test("missing linked scripts hold a skill until reviewed repair, with a file comparison", () => {
  put(".claude/skills/draw/SKILL.md", skill + "[run](scripts/draw.py)");
  catalog(env, (db) => db.apply(db.plan(0, draw()).id));
  const drawRow = () => previewFor(env, env.bots[0]!).rows.find((r) => r.tool.name === "draw");
  expect(drawRow()?.status).toBe("보류");
  put(".claude/skills/draw/scripts/draw.py", "print(1)");
  catalog(env, (db) => {
    const p = db.plan(1, draw());
    expect(p.lines[0]).toContain("추가 scripts/draw.py");
    db.apply(p.id);
  });
  expect(drawRow()?.status).toBe("추가");
});
test("only A loses default MCP and skill; distinct run folders and restored exclusions", () => {
  const file = put(".codex/skills/demo/SKILL.md", skill.replace("draw", "demo"));
  const defaults = discover(env, ["codex"]).found;
  const ban: Op[] = defaults.map((d) => ({ op: "exclude", botId: a, targetId: d.tool.id }));
  catalog(env, (db) => db.apply(db.plan(0, [...ban, ...draw()]).id));
  const bot = env.bots[0]!,
    run = () => inventoryRun(env, bot);
  const commands = [{ kind: "mcp" as const, name: "mcp:docs", description: "" }];
  expect(
    run()
      .commands(commands)
      .map((i) => i.name)
  ).toEqual(["draw"]);
  expect(inventoryRun(env, env.bots[1]!).commands(commands)).toEqual(commands);
  const invoke = (dir: string) =>
    run().prepare(dir)(codexCommand, {
      bot,
      home: dir,
      ask: false,
      question: false,
      attachments: [],
      title: "",
      sessionId: "",
      resume: false,
      text: "",
      files: { text: "", settings: "", mcp: "" },
    });
  const one = invoke(path.join(env.home, "one"));
  expect(one.args).toContain("mcp_servers.docs.enabled=false");
  expect(JSON.parse(one.stdin).inventory.skills).toEqual([file]);
  const two = invoke(path.join(env.home, "two"));
  expect(one.stdin).not.toEqual(two.stdin);
  expect(readFileSync(path.join(env.home, "one/inventory/draw/scripts/main.js"), "utf8")).toEqual("1");
  rmSync(file);
  expect(run().effective.rows.find((r) => r.tool.name === "demo")?.reason).toContain("규칙 유지");
  put(".codex/skills/demo/SKILL.md", skill.replace("draw", "demo"));
  expect(run().effective.rows.find((r) => r.tool.name === "demo")?.status).toBe("제외");
  expect(previewFor(env, bot, "claude").blocked.length).toBeGreaterThan(0);
});
test("unverified agent exclusions block before execution; optional credentials stay pending", () => {
  const def = discover(env, ["antigravity"]).found[0]!;
  const bot = env.bots[0]!;
  catalog(env, (db) =>
    db.apply(
      db.plan(0, [
        { op: "exclude", botId: a, targetId: def.tool.id },
        { op: "import", targetId: def.tool.id },
        { op: "pin", botId: b, targetId: def.tool.id },
      ]).id
    )
  );
  expect(previewFor(env, bot, "antigravity").blocked[0]).toContain("docs");
  expect(() => inventoryRun(env, { ...bot, engine: "antigravity" }).prepare(env.home)).toThrow();
  expect(previewFor(env, env.bots[1]!, "claude").rows.some((r) => r.status === "보류")).toBe(true);
});

import { inventoryAction } from "../src/bots/native/inventory-api";
import { serveNativeBots, type NativeBotApiContext } from "../src/bots/native/api";
test("bot proposal via CLI service needs owner review via API", async () => {
  const ctx = { adapter: { inventoryEnvironment: () => env } } as unknown as NativeBotApiContext;
  const plan = inventoryAction(ctx, { action: "plan", baseRevision: 0, operations: draw() }, "bot:" + a) as { id: string };
  expect(() => inventoryAction(ctx, { action: "apply", id: plan.id }, "bot:" + a)).toThrow();
  expect(() =>
    inventoryAction(
      ctx,
      { action: "plan", baseRevision: 0, operations: [{ op: "manual", kind: "cli", name: "demo", value: "node" }] },
      "bot:" + a
    )
  ).toThrow();
  const api = (action: string) => serveNativeBots(ctx, "POST", "/api/v1/bots/native/inventory", {}, { action, id: plan.id, botId: a });
  expect((await api("apply"))?.body).toMatchObject({ revision: 1 });
  expect((await api("effective"))?.body).toMatchObject({ blocked: [] });
});

import { PassThrough } from "node:stream";
import { codexLive } from "../src/bots/native/codex-live";
for (const [runtimeStatus, tools, accepted] of [
  ["disabled", {}, true],
  ["disabled", { echo: {} }, false],
  ["ready", {}, false],
  ["ready", { echo: {} }, false],
] as const) test(`Codex actual server exclusion: ${runtimeStatus} with ${Object.keys(tools).length} tools`, async () => {
  const stdin = new PassThrough(),
    stdout = new PassThrough(),
    sent: string[] = [],
    events: string[] = [];
  stdin.on("data", (v) => sent.push(JSON.parse(v.toString()).method));
  codexLive(
    stdin,
    stdout,
    JSON.stringify({ thread: { sandbox: "danger-full-access" }, input: [], inventory: { off: ["docs"], skills: [], on: [] } }),
    (e) => events.push(String(e.type)),
    () => []
  );
  for (const [id, result] of [
    [1, {}],
    [5, { config: { mcp_servers: { docs: { enabled: false } } } }],
    [3, { thread: { id: "example" } }],
    [7, { data: [{ name: "docs", runtimeStatus, tools }] }],
  ])
    stdout.write(JSON.stringify({ id, result }) + "\n");
  await Bun.sleep(10);
  expect(sent).toContain("mcpServerStatus/list");
  expect(sent.includes("turn/start")).toBe(accepted);
  expect(events.includes("turn.failed")).toBe(!accepted);
  stdout.end();
});
