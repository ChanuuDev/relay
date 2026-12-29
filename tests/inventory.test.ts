import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseNativeBotInput, type NativeBot, type NativeBotInput } from "@relay/core";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/database";
import { NativeBotStore } from "../src/bots/native/store";
import { runDirectory } from "../src/bots/native/runner";
import { applyChatCommands } from "../src/bots/native/commands";
import { inventoryTool } from "../src/bots/native/inventory-tools";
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
  expect(previewFor(env, bot, "claude").blocked).toEqual([]);
});
test("unverified agent exclusions block before execution; credentials cannot become placeholder imports", () => {
  const def = discover(env, ["antigravity"]).found[0]!;
  const bot = env.bots[0]!;
  catalog(env, (db) => {
    expect(() => db.commit(0, [{ op: "import", targetId: def.tool.id }])).toThrow("인증");
    expect(db.current().state.items).toEqual([]);
    db.commit(0, [{ op: "exclude", botId: a, targetId: def.tool.id }]);
  });
  expect(previewFor(env, bot, "antigravity").blocked[0]).toContain("docs");
  expect(() => inventoryRun(env, { ...bot, engine: "antigravity" }).prepare(env.home)).toThrow();
});

test("pre-existing pins keep their stored version and scoped exceptions until directly switched", () => {
  const source = discover(env, ["claude"], [], true).found[0]!;
  const bot = env.bots[0]!;
  const targetId = source.tool.id;
  catalog(env, db => {
    // Prior versions stored the scanned definition, including its original path and candidate ID.
    db.apply(db.plan(0, [{ op: "manual" }, { op: "pin", botId: a, targetId, scope: "codex" }], "owner", source).id);
    put(".claude/skills/draw/scripts/main.js", "2");
    db.commit(1, [{ op: "import", targetId }]);
    expect(db.current().state.items).toHaveLength(1);
    expect(db.current().state.items[0]?.versions).toHaveLength(2);
  });
  const folder = path.join(env.home, "old");
  inventoryRun(env, bot).prepare(folder);
  expect(readFileSync(path.join(folder, "inventory/draw/scripts/main.js"), "utf8")).toBe("1");
  expect(inventoryRun(env, { ...bot, engine: "grok" }).commands([])).toEqual([]);
  catalog(env, db => db.commit(2, [{ op: "enable", botId: a, targetId }]));
  const next = path.join(env.home, "next");
  inventoryRun(env, { ...bot, engine: "grok" }).prepare(next);
  expect(readFileSync(path.join(next, "inventory/draw/scripts/main.js"), "utf8")).toBe("2");
  catalog(env, db => {
    db.commit(3, [{ op: "disable", botId: a, targetId }]);
    expect(db.current().state.rules).toEqual([]);
  });
});

test("copies plugin files, disabled skills and project tools without inheriting source restrictions", () => {
  const project = path.join(env.home, "sample");
  const bot = env.bots[0]!;
  bot.projectPaths = [project];
  put("sample/.claude/skills/design/paint/SKILL.md", skill.replace("draw", "paint"));
  put(".claude/plugins/cache/test/images/1/skills/ink/SKILL.md", skill.replace("draw", "ink"));
  put(".claude/plugins/cache/test/images/1/skills/ink/references/page.md", "reference");
  put(".codex/skills/brush/SKILL.md", skill.replace("draw", "brush"));
  put(".codex/config.toml", '[[skills.config]]\nname="brush"\nenabled=false');
  const scanned = discover(env, ["codex", "claude"], [project], true).found;
  expect(scanned.find(x => x.tool.name === "brush")?.tool.disabled).toBe(true);
  const items = catalog(env, db => {
    db.commit(0, scanned.map(({ tool }) => ({ op: "import", targetId: tool.id, digest: tool.digest })));
    const { state } = db.current();
    expect(state.items).toHaveLength(4);
    for (const item of state.items) {
      const copy = item.versions[0]!;
      expect(copy.id).not.toBe(copy.source?.id);
      expect(copy.disabled || copy.project || copy.bots).toBeUndefined();
      expect(db.definition(copy).location).toBeUndefined();
    }
    return state.items;
  });
  for (const dir of [".claude", ".codex", "sample"]) rmSync(path.join(env.home, dir), { recursive: true });
  bot.projectPaths = [];
  put(".codex/skills/draw/SKILL.md", skill + "DIFFERENT");
  env.profile = () => { throw new Error("No source profile during a toggle"); };
  const toggle = (op: "enable" | "disable") => items.map(({ id }) => ({ op, targetId: id, botId: a }));
  catalog(env, db => {
    db.commit(1, toggle("enable"));
    expect(() => db.commit(1, toggle("disable"))).toThrow("바뀌었습니다");
    expect(db.list().pending).toEqual([]);
  });
  env.profile = () => ({ id: "another-account", env: {} });
  for (const engine of ["codex", "claude", "antigravity", "grok"] as const) {
    const run = inventoryRun(env, { ...bot, engine });
    expect(run.effective.rows.filter(r => r.status === "추가")).toHaveLength(4);
    const folder = path.join(env.home, engine);
    run.prepare(folder);
    expect(readFileSync(path.join(folder, "inventory/draw/SKILL.md"), "utf8")).toBe(skill);
    expect(readFileSync(path.join(folder, "inventory/ink/references/page.md"), "utf8")).toBe("reference");
  }
  expect(inventoryRun(env, env.bots[1]!).commands([])).toEqual([]);
  catalog(env, db => db.commit(2, toggle("disable")));
  expect(inventoryRun(env, bot).commands([])).toEqual([]);
  expect(readFileSync(path.join(env.home, ".codex/skills/draw/SKILL.md"), "utf8")).toBe(skill + "DIFFERENT");
});

test("turn CLI resolves imported copies and runs a local MCP on a different engine, never another bot's tools", async () => {
  const dir = path.dirname(env.root);
  const db = openDatabase(loadConfig(dir));
  try {
    const store = new NativeBotStore(db);
    const bot = store.create(parseNativeBotInput({ name: "test", engine: "antigravity", level: "full" }) as NativeBotInput);
    const other = store.create(parseNativeBotInput({ name: "other", engine: "codex" }) as NativeBotInput);
    env.bots = [bot, other];
    const run = store.createRun({ botId: bot.id, sessionId: "test", resume: false, limitMs: 30_000 });
    store.claimRun(run.id, Date.now());
    const folder = runDirectory(env.root, bot.id, run.id);
    const definitions = discover(env, ["claude", "codex", "pc"], [], true).found.filter(d => ["draw", "docs", "node"].includes(d.tool.name));
    const imports: Op[] = definitions.flatMap(({ tool }) => [
      { op: "import", targetId: tool.id }, { op: "enable", targetId: tool.id, botId: bot.id },
    ]);
    catalog(env, store => store.commit(0, imports));
    rmSync(path.join(env.home, ".codex/config.toml"));
    rmSync(path.join(env.home, ".claude"), { recursive: true });
    put("server.js", `
      require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        const result = method === "initialize" ? { protocolVersion: params.protocolVersion, serverInfo: {name:"sample", version:"1"}, capabilities: { tools:{} } }
          : method === "tools/list" ? { tools: [{ name:"echo", inputSchema: { type:"object" } }] }
          : { content: [{ type:"text", text:params.arguments.text }] };
        console.log(JSON.stringify({jsonrpc:"2.0", id, result}));
      });
    `);
    const inv = inventoryRun(env, bot);
    expect(inv.effective.rows.find(r => r.tool.name === "docs")?.reason).toContain("Relay CLI");
    inv.prepare(folder);
    for (const engine of ["codex", "claude", "antigravity", "grok"] as const) {
      const commands = inventoryRun(env, { ...bot, engine }).commands([{ kind: "skill", name: "draw", description: "personal" }]);
      expect(commands.filter(c => c.name === "draw")).toHaveLength(1);
      const { text } = applyChatCommands(engine, "/draw", "/draw", commands);
      expect(text).toContain("relay inventory skill draw");
      expect(text).not.toContain("$draw");
    }
    const cli = (...args: string[]) => {
      const result = Bun.spawnSync([process.execPath, path.resolve("src/index.ts"), "inventory", ...args, "--json", "--data-dir", dir], {
        cwd: env.home, env: { ...process.env, RELAY_SKIP_HOOK_INSTALL: "1", RELAY_DATA_DIR: dir, RELAY_BOT_ID: bot.id, RELAY_RUN_ID: run.id, RELAY_USER_HOME: env.home },
      });
      if (result.exitCode) throw new Error(result.stderr.toString());
      return JSON.parse(result.stdout.toString());
    };
    expect(cli("tools", "--query", "draw").tools.map((x: { name: string }) => x.name)).toEqual(["draw"]);
    expect(cli("skill", "draw")).toMatchObject({ text: skill, folder: path.join(folder, "inventory", "draw") });
    const launch = cli("cli", "node").argv;
    expect(Bun.spawnSync([...launch, "--version"]).stdout.toString()).toMatch(/^v\d/);
    expect(cli("mcp", "docs").tools[0].name).toBe("echo");
    expect(cli("mcp", "docs", "echo", "--input", put("input.json", '{"text":"copied"}')).content[0].text).toBe("copied");
    await expect(inventoryTool(env, other, folder, { kind: "skill", name: "draw" })).rejects.toThrow("사용할 수 없는");
    await expect(inventoryTool(env, { ...bot, level: "read" }, folder, { kind: "mcp", name: "docs" })).rejects.toThrow("전체 액세스");
    catalog(env, store => store.commit(1, [{ op: "disable", targetId: definitions.find(d => d.tool.name === "draw")!.tool.id, botId: bot.id }]));
    await expect(inventoryTool(env, bot, folder, { kind: "skill", name: "draw" })).rejects.toThrow("사용할 수 없는");
    store.updateRun(run.id, { state: "done", endedAt: Date.now() });
    expect(() => cli("tools")).toThrow("FORBIDDEN");
  } finally { db.close(); }
}, 45_000);

import { inventoryAction } from "../src/bots/native/inventory-api";
import { serveNativeBots, type NativeBotApiContext } from "../src/bots/native/api";
test("bot proposal via CLI service needs owner review via API", async () => {
  const ctx = { adapter: { inventoryEnvironment: () => env } } as unknown as NativeBotApiContext;
  const plan = inventoryAction(ctx, { action: "plan", baseRevision: 0, operations: draw() }, "bot:" + a) as { id: string };
  expect(() => inventoryAction(ctx, { action: "apply", id: plan.id }, "bot:" + a)).toThrow();
  expect(() => inventoryAction(ctx, { action: "save", baseRevision: 0, operations: draw() }, "bot:" + a)).toThrow("직접");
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

import { InventoryChat, requestInstall, delegation } from "../src/bots/native/inventory-chat";
import type { EngineAsk } from "../src/bots/native/progress";
import type { BotRun } from "../src/bots/native/store";

const chatRun = { kind: "chat", id: "run_1", threadId: "thread_1", botId: a } as BotRun;
test("inventory chat: only a direct instruction grants one registration, never a pin or a different tool", async () => {
  expect(delegation("알아서 설치해줘")).toBe("*");
  expect(delegation("인벤토리에 draw 알아서 등록해 주세요")).toBe("draw");
  for (const text of ["알아서 설치해줘 하면 어떻게 돼?", "“알아서 설치해줘”", "아직 설치하지 마", "도구 설명\n알아서 설치해줘"])
    expect(delegation(text)).toBeNull();
  const chat = new InventoryChat(env.home, chatRun.id, a, () => env, "other 알아서 설치해줘");
  const asks: EngineAsk[] = [];
  const install = (operations: Op[]) => requestInstall(env, env.home, chatRun, { baseRevision: 0, operations }, true, () => true);
  for (const ops of [draw().slice(0, 1), draw()]) {
    const result = install(ops);
    expect(chat.poll(asks, Date.now())).toBe(true);
    const ask = asks[0]!;
    expect(chat.answer(asks, { ask: "another", kind: "question", cancelled: true }, Date.now())).toBe(false);
    expect(chat.answer(asks, { ask: ask.id, kind: "question", cancelled: true }, Date.now())).toBe(true);
    expect((await result).status).toBe("cancelled");
    chat.steer("알아서 설치해줘");
  }
  const first = install(draw().slice(0, 1));
  chat.poll(asks, Date.now());
  expect((await first).status).toBe("applied");
  const second = requestInstall(env, env.home, chatRun, { baseRevision: 1, operations: draw().slice(0, 1) }, true, () => true);
  expect(chat.poll(asks, Date.now())).toBe(true);
  chat.poll(asks, asks[0]!.expiresAt!);
  expect((await second).status).toBe("expired");
  expect(catalog(env, db => db.current().revision)).toBe(1);
});
test("inventory chat: no approval from a different turn, duplicate click, stale revision or scheduled run", async () => {
  const chat = new InventoryChat(env.home, chatRun.id, a, () => env, "");
  const asks: EngineAsk[] = [];
  const input = { baseRevision: 0, operations: draw() };
  await expect(requestInstall(env, env.home, { ...chatRun, kind: "schedule" }, input, true, () => true)).rejects.toThrow();
  const result = requestInstall(env, env.home, chatRun, input, false, () => true);
  const { plan } = JSON.parse(readFileSync(path.join(env.home, "inventory-request.json"), "utf8"));
  expect(chat.poll(asks, Date.now())).toBe(true);
  catalog(env, db => {
    expect(db.list().pending).toHaveLength(0);
    expect(() => db.chatPlan(plan, "run_2", a)).toThrow();
    expect(() => db.chatPlan(plan, chatRun.id, b)).toThrow();
    expect(() => db.apply(plan)).toThrow();
    db.apply(db.plan(0, draw().slice(0, 1)).id);
  });
  const answer = { ask: asks[0]!.id, kind: "question" as const, answers: { q1: { optionIds: ["o1"] } } };
  expect(chat.answer(asks, answer, Date.now())).toBe(true);
  expect(chat.answer(asks, answer, Date.now())).toBe(false);
  await expect(result).rejects.toThrow("바뀌었습니다");
  expect(catalog(env, db => db.current().state.rules)).toEqual([]);
});
test("inventory chat: pinned GitHub skill is fetched only after acceptance and attributed to the bot", async () => {
  const chat = new InventoryChat(env.home, chatRun.id, a, () => env, "");
  const asks: EngineAsk[] = [];
  const choice = { kind: "skill" as const, source: "examples/draw", name: "draw", version: "a".repeat(40), folder: "" };
  const fetchBefore = globalThis.fetch;
  const calls: string[] = [];
  try {
    globalThis.fetch = (async (url: string) => {
      calls.push(url);
      if (url.endsWith("/SKILL.md")) return new Response(skill);
      return Response.json({ tree: [{ path: "SKILL.md", type: "blob", mode: "100644", size: skill.length }] });
    }) as unknown as typeof fetch;
    const result = requestInstall(env, env.home, chatRun, { baseRevision: 0, choice }, false, () => true);
    chat.poll(asks, Date.now());
    expect(calls).toHaveLength(0);
    chat.answer(asks, { ask: asks[0]!.id, kind: "question", answers: { q1: { optionIds: ["o1"] } } }, Date.now());
    expect((await result).status).toBe("applied");
    expect(calls).toHaveLength(2);
    expect(calls.every(url => url.includes(choice.version))).toBe(true);
    expect(catalog(env, db => db.list().history[0])).toMatchObject({ actor: "bot:" + a, approval: "chat" });
  } finally { globalThis.fetch = fetchBefore; }
});
test("inventory chat: npm MCP shows the chosen executable before any install", async () => {
  const chat = new InventoryChat(env.home, chatRun.id, a, () => env, "");
  const asks: EngineAsk[] = [];
  const choice = { kind: "mcp" as const, source: "sculta-3d", name: "sculta-3d", version: "0.4.7", bin: "sculta-mcp" };
  const result = requestInstall(env, env.home, chatRun, { baseRevision: 0, choice }, true, () => true);
  chat.poll(asks, Date.now());
  expect(asks[0]!.questions![0]!.question).toContain("sculta-mcp");
  chat.close();
  expect((await result).status).toBe("cancelled");
  expect(catalog(env, db => db.current().state.items)).toEqual([]);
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
