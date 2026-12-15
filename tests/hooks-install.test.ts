import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { installHostHooks, isRelayBinary, shouldAutoInstallHooks, wrapperScript } from "../src/hooks/install";
import { GROK_RULE_MARKER, SESSION_START_PROMPT } from "../src/hooks/context";
import { cleanup, cli, root, temporary } from "./helpers";

let dir: string;
beforeEach(() => { dir = temporary(); });
afterEach(() => cleanup(dir));

function home() { return path.join(dir, "home"); }
function bin() { return path.join(dir, "bin"); }
function install(codexHomes = [path.join(home(), ".codex")]) {
  return installHostHooks({ homeDirectory: home(), binDirectory: bin(), executablePath: path.join(bin(), "relay.exe"), codexHomes });
}

test("install-hooks registers Claude, Grok, Codex and Cursor session hooks and the compaction note without clobbering other hooks", () => {
  mkdirSync(path.join(home(), ".claude"), { recursive: true });
  writeFileSync(path.join(home(), ".claude", "settings.json"), JSON.stringify({
    model: "keep-me",
    hooks: {
      SessionStart: [{ hooks: [{ type: "command", command: "C:\\\\orca\\\\claude-hook.cmd", timeout: 10 }] }],
      Stop: [{ hooks: [{ type: "command", command: "keep-stop" }] }],
    },
  }, null, 2));
  mkdirSync(path.join(home(), ".codex"), { recursive: true });
  writeFileSync(path.join(home(), ".codex", "hooks.json"), JSON.stringify({
    hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "keep-prompt" }] }] },
  }));

  mkdirSync(path.join(home(), ".cursor"), { recursive: true });
  writeFileSync(path.join(home(), ".cursor", "hooks.json"), JSON.stringify({
    version: 1, hooks: { beforeShellExecution: [{ command: "keep-shell", timeout: 10 }] },
  }));

  const first = install();
  expect(first.hosts.map(h => [h.host, h.status])).toEqual([["claude", "added"], ["grok", "added"], ["codex", "added"], ["cursor", "added"], ["gemini", "added"]]);
  if (process.platform === "win32") {
    expect(first.wrappers.map(w => w.status)).toEqual(Array(10).fill("added"));
    expect(readFileSync(path.join(bin(), "relay-hook-grok.cmd"), "utf8")).toBe(wrapperScript("grok"));
    expect(readFileSync(path.join(bin(), "relay-hook-grok-end.cmd"), "utf8")).toBe(wrapperScript("grok", "SessionEnd"));
    expect(readFileSync(path.join(bin(), "relay-hook-cursor-compact.cmd"), "utf8")).toBe(wrapperScript("cursor", "PreCompact"));
    expect(wrapperScript("codex", "SessionEnd")).toContain("hook codex --end");
    expect(wrapperScript("codex", "PreCompact")).toContain("hook codex --compact");
    expect(wrapperScript("codex")).not.toContain("--end");
    expect(wrapperScript("codex")).not.toContain("--compact");
  }

  const claude = JSON.parse(readFileSync(path.join(home(), ".claude", "settings.json"), "utf8"));
  expect(claude.model).toBe("keep-me");
  expect(claude.hooks.Stop[0].hooks[0].command).toBe("keep-stop");
  expect(claude.hooks.SessionStart[0].hooks[0].command).toContain("claude-hook.cmd");
  expect(claude.hooks.SessionStart[1].hooks[0].command).toContain("hook claude");
  expect(claude.hooks.SessionStart[1].hooks[0].command).not.toContain("--end");
  expect(claude.hooks.SessionEnd).toHaveLength(1);
  expect(claude.hooks.SessionEnd[0].hooks[0].command).toContain("hook claude --end");
  expect(claude.hooks.SessionEnd[0].hooks[0].timeout).toBe(10);
  expect(claude.hooks.PreCompact).toHaveLength(1);
  expect(claude.hooks.PreCompact[0].hooks[0].command).toContain("hook claude --compact");
  // Only Claude Code says when the session changes model; the switch adds the new model to the record's list.
  expect(claude.hooks.PostModelSwitch).toHaveLength(1);
  expect(claude.hooks.PostModelSwitch[0]).not.toHaveProperty("matcher");
  expect(claude.hooks.PostModelSwitch[0].hooks[0].command).toContain("hook claude --model-switch");
  expect(claude.hooks.PostModelSwitch[0].hooks[0].timeout).toBe(10);
  expect(claude.hooks.SessionStart[1].hooks[0].command).not.toContain("--model-switch");

  const grok = JSON.parse(readFileSync(path.join(home(), ".grok", "hooks", "relay.json"), "utf8"));
  const grokCommand = String(grok.hooks.SessionStart[0].hooks[0].command).toLowerCase();
  expect(grokCommand.includes("hook grok") || grokCommand.includes("relay-hook-grok")).toBe(true);
  expect(grokCommand).not.toContain("-end");
  const grokEnd = String(grok.hooks.SessionEnd[0].hooks[0].command).toLowerCase();
  expect(grokEnd.includes("hook grok --end") || grokEnd.includes("relay-hook-grok-end.cmd")).toBe(true);

  const codex = JSON.parse(readFileSync(path.join(home(), ".codex", "hooks.json"), "utf8"));
  expect(codex.hooks.UserPromptSubmit[0].hooks[0].command).toBe("keep-prompt");
  const codexCommand = String(codex.hooks.SessionStart[0].hooks[0].command).toLowerCase();
  expect(codexCommand.includes("hook codex") || codexCommand.includes("relay-hook-codex")).toBe(true);
  expect(codex.hooks.SessionStart[0].hooks[0].statusMessage).toBe("Relay session record");
  const codexEnd = String(codex.hooks.SessionEnd[0].hooks[0].command).toLowerCase();
  expect(codexEnd.includes("hook codex --end") || codexEnd.includes("relay-hook-codex-end.cmd")).toBe(true);
  expect(codex.hooks.SessionEnd[0].hooks[0].statusMessage).toBe("Relay session end");
  expect(codex.hooks.SessionStart[0].hooks[0].timeout).toBe(10);
  // Codex allows SessionEnd hooks at most three seconds.
  expect(codex.hooks.SessionEnd[0].hooks[0].timeout).toBe(3);
  const codexCompact = String(codex.hooks.PreCompact[0].hooks[0].command).toLowerCase();
  expect(codexCompact.includes("hook codex --compact") || codexCompact.includes("relay-hook-codex-compact.cmd")).toBe(true);
  expect(codex.hooks.PreCompact[0].hooks[0].statusMessage).toBe("Relay compaction note");
  expect(codex.hooks).not.toHaveProperty("PostModelSwitch");
  expect(grok.hooks).not.toHaveProperty("PostModelSwitch");

  // Cursor keeps its own file shape: a version, and plain command lists per camelCase event.
  const cursor = JSON.parse(readFileSync(path.join(home(), ".cursor", "hooks.json"), "utf8"));
  expect(cursor.version).toBe(1);
  expect(cursor.hooks.beforeShellExecution).toEqual([{ command: "keep-shell", timeout: 10 }]);
  for (const [event, flag] of [["sessionStart", ""], ["sessionEnd", "-end"], ["preCompact", "-compact"]]) {
    expect(cursor.hooks[event]).toHaveLength(1);
    expect(cursor.hooks[event][0]).not.toHaveProperty("type");
    expect(cursor.hooks[event][0].timeout).toBe(10);
    const command = String(cursor.hooks[event][0].command).toLowerCase();
    expect(command.includes(`relay-hook-cursor${flag}.cmd`) || command.includes(`hook cursor${flag.replace("-", " --")}`)).toBe(true);
  }
  expect(String(cursor.hooks.sessionStart[0].command).toLowerCase()).not.toMatch(/--end|--compact|-end\.cmd|-compact\.cmd/);

  const second = install();
  expect(second.hosts.every(h => h.status === "unchanged")).toBe(true);
  expect(first.instructions[0]!.status).toBe("added");
  expect(second.instructions[0]!.status).toBe("unchanged");
  expect(JSON.parse(readFileSync(path.join(home(), ".claude", "settings.json"), "utf8")).model).toBe("keep-me");
  // Each event holds exactly one Relay entry after any number of runs.
  const settled = JSON.parse(readFileSync(path.join(home(), ".claude", "settings.json"), "utf8"));
  expect(settled.hooks.SessionStart).toHaveLength(2);
  expect(settled.hooks.SessionEnd).toHaveLength(1);
  expect(settled.hooks.PreCompact).toHaveLength(1);
  expect(settled.hooks.PostModelSwitch).toHaveLength(1);
  const cursorAgain = JSON.parse(readFileSync(path.join(home(), ".cursor", "hooks.json"), "utf8"));
  expect(cursorAgain.hooks.sessionStart).toHaveLength(1);
  expect(cursorAgain.hooks.preCompact).toHaveLength(1);
});

function antigravityFile() { return path.join(home(), ".gemini", "config", "hooks.json"); }
function antigravity(result = install()) { return result.hosts.find(h => h.host === "gemini")!; }

test("install-hooks gives Antigravity one start hook in a group of its own and leaves the other groups alone", () => {
  const others = {
    "orca-status": {
      PreInvocation: [{ type: "command", command: "C:\\orca\\antigravity-pre-invocation.cmd", timeout: 30 }],
      Stop: [{ type: "command", command: "C:\\orca\\antigravity-stop.cmd", timeout: 30 }],
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "C:\\orca\\antigravity-pre-tool-use.cmd", timeout: 30 }] }],
    },
    mine: { enabled: false, SessionStart: [{ command: "echo {}" }] },
  };
  mkdirSync(path.dirname(antigravityFile()), { recursive: true });
  // Antigravity accepts a byte order mark, so a file saved with one is still the user's file.
  writeFileSync(antigravityFile(), `\ufeff${JSON.stringify(others)}`);
  const first = antigravity();
  expect(first).toEqual({ host: "gemini", path: antigravityFile(), status: "added" });
  const written = readFileSync(antigravityFile(), "utf8");
  const { "relay-session": own, ...rest } = JSON.parse(written);
  expect(rest).toEqual(others);
  // Antigravity has no session end or compaction event, and its Stop only ends one answer.
  expect(Object.keys(own)).toEqual(["SessionStart"]);
  expect(own.SessionStart).toHaveLength(1);
  expect(own.SessionStart[0]).toMatchObject({ type: "command", timeout: 10 });
  expect(own.SessionStart[0].command).toMatch(process.platform === "win32" ? /^\S+relay-hook-gemini\.cmd$/ : /relay\.exe" hook gemini \|\| echo \{\}$/);
  if (process.platform === "win32") {
    expect(readFileSync(path.join(bin(), "relay-hook-gemini.cmd"), "utf8")).toBe(wrapperScript("gemini"));
    expect(existsSync(path.join(bin(), "relay-hook-gemini-end.cmd"))).toBe(false);
    expect(existsSync(path.join(bin(), "relay-hook-gemini-compact.cmd"))).toBe(false);
  }
  expect(antigravity().status).toBe("unchanged");
  expect(readFileSync(antigravityFile(), "utf8")).toBe(written);
});

test("install-hooks corrects a moved Antigravity hook in place and keeps what the user changed around it", () => {
  mkdirSync(path.dirname(antigravityFile()), { recursive: true });
  writeFileSync(antigravityFile(), JSON.stringify({
    "relay-session": { enabled: false, SessionStart: [{ command: "keep-me" }, { type: "command", command: "C:\\old\\relay-hook-gemini.cmd", timeout: 30 }], Stop: [{ command: "keep-stop" }] },
  }));
  expect(antigravity().status).toBe("updated");
  const group = JSON.parse(readFileSync(antigravityFile(), "utf8"))["relay-session"];
  expect(group.enabled).toBe(false);
  expect(group.Stop).toEqual([{ command: "keep-stop" }]);
  expect(group.SessionStart).toHaveLength(2);
  expect(group.SessionStart[0]).toEqual({ command: "keep-me" });
  expect(group.SessionStart[1].command).not.toContain("old");
  expect(group.SessionStart[1].timeout).toBe(10);
  expect(antigravity().status).toBe("unchanged");
});

test("install-hooks leaves an Antigravity file it cannot read or a group it does not recognise as it was", () => {
  mkdirSync(path.dirname(antigravityFile()), { recursive: true });
  for (const content of ["not json", "[]", JSON.stringify({ "relay-session": "mine" }), JSON.stringify({ "relay-session": { SessionStart: {} } })]) {
    writeFileSync(antigravityFile(), content);
    const result = install();
    expect(antigravity(result).status).toBe("skipped");
    expect(antigravity(result).detail).toBeString();
    expect(readFileSync(antigravityFile(), "utf8")).toBe(content);
    expect(result.hosts.find(h => h.host === "claude")!.status).not.toBe("skipped");
  }
});

test.if(process.platform === "win32")("the Antigravity wrapper answers {} without relay.exe, from a folder with a space too", () => {
  const spaced = path.join(dir, "bin (x86) folder");
  installHostHooks({ homeDirectory: home(), binDirectory: spaced, executablePath: path.join(spaced, "relay.exe"), codexHomes: [] });
  const { command } = JSON.parse(readFileSync(antigravityFile(), "utf8"))["relay-session"].SessionStart[0];
  expect(command).toBe(`call "${path.join(spaced, "relay-hook-gemini.cmd")}"`);
  // Antigravity hands the command to `cmd /c` exactly as written.
  const result = spawnSync("cmd.exe", ["/c", command], { input: "{}", windowsVerbatimArguments: true, windowsHide: true });
  expect(result.status).toBe(0);
  expect(result.stdout.toString().trim()).toBe("{}");
});

test("install-hooks adds the compaction note to files that only have the start and end hooks, and leaves a Cursor file of another version alone", () => {
  mkdirSync(path.join(home(), ".claude"), { recursive: true });
  const exe = path.join(bin(), "relay.exe").replaceAll("\\", "/");
  writeFileSync(path.join(home(), ".claude", "settings.json"), JSON.stringify({
    hooks: {
      SessionStart: [{ hooks: [{ type: "command", command: `"${exe}" hook claude || echo {}`, timeout: 10 }] }],
      SessionEnd: [{ hooks: [{ type: "command", command: `"${exe}" hook claude --end || echo {}`, timeout: 10 }] }],
    },
  }));
  mkdirSync(path.join(home(), ".cursor"), { recursive: true });
  writeFileSync(path.join(home(), ".cursor", "hooks.json"), JSON.stringify({ version: 2, hooks: {} }));
  const result = install();
  expect(result.hosts.find(h => h.host === "claude")!.status).toBe("added");
  const claude = JSON.parse(readFileSync(path.join(home(), ".claude", "settings.json"), "utf8"));
  expect(claude.hooks.SessionStart).toHaveLength(1);
  expect(claude.hooks.SessionEnd).toHaveLength(1);
  expect(claude.hooks.PreCompact[0].hooks[0].command).toContain("hook claude --compact");
  const cursor = result.hosts.find(h => h.host === "cursor")!;
  expect(cursor.status).toBe("skipped"); expect(cursor.detail).toContain("버전");
  expect(readFileSync(path.join(home(), ".cursor", "hooks.json"), "utf8")).toBe(JSON.stringify({ version: 2, hooks: {} }));
  expect(install().hosts.find(h => h.host === "claude")!.status).toBe("unchanged");
});

test("Grok gets the same session-start guidance through global rules, without changing user instructions", () => {
  mkdirSync(path.join(home(), ".grok", "rules"), { recursive: true });
  const agents = path.join(home(), ".grok", "AGENTS.md");
  const otherRule = path.join(home(), ".grok", "rules", "user.md");
  writeFileSync(agents, "Keep global instructions\r\n");
  writeFileSync(otherRule, "Keep other rules\n");
  const first = install();
  const rule = first.instructions[0]!;
  expect(rule.path).toBe(path.join(home(), ".grok", "rules", "relay-session.md"));
  const prompt = readFileSync(rule.path, "utf8");
  expect(prompt).toContain(SESSION_START_PROMPT);
  expect(prompt).toContain("GROK_SESSION_ID");
  expect(prompt).toContain("provider는 xai, agent는 grok");
  expect(prompt).not.toContain(process.env.CODEX_THREAD_ID ?? "no-test-host-session-id");
  expect(readFileSync(agents, "utf8")).toBe("Keep global instructions\r\n");
  expect(readFileSync(otherRule, "utf8")).toBe("Keep other rules\n");
  writeFileSync(rule.path, `${GROK_RULE_MARKER}\nOld Relay guidance\n`);
  expect(install().instructions[0]!.status).toBe("updated");
  expect(readFileSync(rule.path, "utf8")).toBe(prompt);
  expect(install().instructions[0]!.status).toBe("unchanged");
});

test("Grok instruction conflicts do not overwrite a user's file or stop hook registration", () => {
  const file = path.join(home(), ".grok", "rules", "relay-session.md");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "My own Relay instructions\n");
  const result = install();
  expect(result.instructions[0]!.status).toBe("skipped");
  expect(result.instructions[0]!.detail).toContain("보존");
  expect(readFileSync(file, "utf8")).toBe("My own Relay instructions\n");
  expect(result.hosts.every(host => host.status === "added")).toBe(true);
});

test("Grok instructions skip a linked rules directory and leave its target alone", () => {
  const outside = path.join(dir, "outside");
  mkdirSync(outside);
  mkdirSync(path.join(home(), ".grok"), { recursive: true });
  symlinkSync(outside, path.join(home(), ".grok", "rules"), process.platform === "win32" ? "junction" : "dir");
  const result = install();
  expect(result.instructions[0]!.status).toBe("skipped");
  expect(existsSync(path.join(outside, "relay-session.md"))).toBe(false);
  expect(result.hosts.find(host => host.host === "grok")!.status).toBe("added");
});

test("install-hooks adds the missing end hook to a file that only has the start hook", () => {
  mkdirSync(path.join(home(), ".claude"), { recursive: true });
  const start = `"${path.join(bin(), "relay.exe").replaceAll("\\", "/")}" hook claude || echo {}`;
  writeFileSync(path.join(home(), ".claude", "settings.json"), JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: start, timeout: 10 }] }] },
  }));
  const result = install();
  expect(result.hosts.find(h => h.host === "claude")!.status).toBe("added");
  const claude = JSON.parse(readFileSync(path.join(home(), ".claude", "settings.json"), "utf8"));
  expect(claude.hooks.SessionStart).toHaveLength(1);
  expect(claude.hooks.SessionEnd[0].hooks[0].command).toContain("hook claude --end");
  expect(install().hosts.find(h => h.host === "claude")!.status).toBe("unchanged");
});

test("install-hooks lowers a Codex end hook that was registered with the ten second timeout", () => {
  const codexHome = path.join(home(), ".codex");
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(path.join(codexHome, "hooks.json"), JSON.stringify({
    hooks: {
      SessionStart: [{ hooks: [{ type: "command", command: path.join(bin(), "relay-hook-codex.cmd"), timeout: 10, statusMessage: "Relay session record" }] }],
      SessionEnd: [{ hooks: [{ type: "command", command: path.join(bin(), "relay-hook-codex-end.cmd"), timeout: 10, statusMessage: "Relay session end" }] }],
    },
  }));
  expect(install().hosts.find(h => h.host === "codex")!.status).toBe("updated");
  const doc = JSON.parse(readFileSync(path.join(codexHome, "hooks.json"), "utf8"));
  expect(doc.hooks.SessionEnd).toHaveLength(1);
  expect(doc.hooks.SessionEnd[0].hooks[0].timeout).toBe(3);
  expect(doc.hooks.SessionStart[0].hooks[0].timeout).toBe(10);
  expect(install().hosts.find(h => h.host === "codex")!.status).toBe("unchanged");
});

test("install-hooks updates a moved relay path and skips invalid JSON", () => {
  mkdirSync(path.join(home(), ".claude"), { recursive: true });
  writeFileSync(path.join(home(), ".claude", "settings.json"), JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "\"C:/old/relay.exe\" hook claude || echo {}", timeout: 10 }] }] },
  }));
  mkdirSync(path.join(home(), ".grok", "hooks"), { recursive: true });
  writeFileSync(path.join(home(), ".grok", "hooks", "relay.json"), "not json");

  const result = install();
  const claude = result.hosts.find(h => h.host === "claude")!;
  const grok = result.hosts.find(h => h.host === "grok")!;
  expect(claude.status).toBe("updated");
  const moved = JSON.parse(readFileSync(path.join(home(), ".claude", "settings.json"), "utf8"));
  expect(moved.hooks.SessionStart[0].hooks[0].command).toContain(bin().replaceAll("\\", "/"));
  expect(moved.hooks.SessionStart).toHaveLength(1);
  expect(moved.hooks.SessionEnd[0].hooks[0].command).toContain(bin().replaceAll("\\", "/"));
  expect(grok.status).toBe("skipped");
  expect(readFileSync(path.join(home(), ".grok", "hooks", "relay.json"), "utf8")).toBe("not json");
});

test("CLI install-hooks writes into RELAY_USER_HOME and --bin-dir", () => {
  const result = Bun.spawnSync(
    [process.execPath, path.join(root, "src/index.ts"), "install-hooks", "--bin-dir", bin(), "--json"],
    { cwd: root, env: { ...process.env, RELAY_USER_HOME: home(), RELAY_HOOK_BIN_DIR: bin(), CODEX_HOME: undefined }, stdout: "pipe", stderr: "pipe" },
  );
  expect(result.exitCode).toBe(0);
  const data = JSON.parse(result.stdout.toString());
  expect(data.schemaVersion).toBe(1);
  expect(data.hosts).toHaveLength(5);
  expect(data.hosts.every((h: { status: string }) => h.status === "added")).toBe(true);
  expect(JSON.parse(readFileSync(path.join(home(), ".cursor", "hooks.json"), "utf8")).hooks.sessionStart).toHaveLength(1);
  expect(JSON.parse(readFileSync(antigravityFile(), "utf8"))["relay-session"].SessionStart).toHaveLength(1);
  expect(data.instructions[0].status).toBe("added");
  expect(data.skills.map((skill: { skill: string; host: string }) => `${skill.skill}:${skill.host}`)).toEqual([
    "relay-session:claude", "relay-session:grok", "relay-session:codex", "relay-session:gemini",
    "relay-memo:claude", "relay-memo:grok", "relay-memo:codex", "relay-memo:gemini",
    "relay-graph:claude", "relay-graph:grok", "relay-graph:codex", "relay-graph:gemini",
    "relay-embedding:claude", "relay-embedding:grok", "relay-embedding:codex", "relay-embedding:gemini",
    "relay-blueprint:claude", "relay-blueprint:grok", "relay-blueprint:codex", "relay-blueprint:gemini",
    "relay-task:claude", "relay-task:grok", "relay-task:codex", "relay-task:gemini",
  ]);
  for (const agent of ["claude", "grok", "codex", "gemini"]) {
    expect(readFileSync(path.join(home(), `.${agent}`, "skills", "relay-session", "SKILL.md"), "utf8")).toContain("relay update");
    expect(readFileSync(path.join(home(), `.${agent}`, "skills", "relay-memo", "SKILL.md"), "utf8")).toContain("relay memo --find <ID>");
    expect(readFileSync(path.join(home(), `.${agent}`, "skills", "relay-graph", "SKILL.md"), "utf8")).toContain("relay graph context");
    expect(readFileSync(path.join(home(), `.${agent}`, "skills", "relay-embedding", "SKILL.md"), "utf8")).toContain("relay embed cards");
    expect(readFileSync(path.join(home(), `.${agent}`, "skills", "relay-blueprint", "SKILL.md"), "utf8")).toContain("relay blueprint <ID>");
    expect(readFileSync(path.join(home(), `.${agent}`, "skills", "relay-task", "SKILL.md"), "utf8")).toContain("relay task plan plan.json");
  }
});

test("CLI hook registration follows GROK_HOME for hooks, start guidance and skills", () => {
  const grokHome = path.join(dir, "custom-grok");
  const result = Bun.spawnSync(
    [process.execPath, path.join(root, "src/index.ts"), "install-hooks", "--bin-dir", bin(), "--json"],
    { cwd: root, env: { ...process.env, RELAY_USER_HOME: home(), GROK_HOME: grokHome, CODEX_HOME: undefined }, stdout: "pipe", stderr: "pipe" },
  );
  expect(result.exitCode).toBe(0);
  const data = JSON.parse(result.stdout.toString());
  expect(data.hosts.find((item: { host: string }) => item.host === "grok").path).toBe(path.join(grokHome, "hooks", "relay.json"));
  expect(data.instructions[0].path).toBe(path.join(grokHome, "rules", "relay-session.md"));
  expect(readFileSync(path.join(grokHome, "skills", "relay-session", "SKILL.md"), "utf8")).toContain("relay update");
  expect(existsSync(path.join(home(), ".grok"))).toBe(false);
});

test("CLI hook registration preserves an edited skill while installing the start guidance", () => {
  const skill = path.join(home(), ".claude", "skills", "relay-session", "SKILL.md");
  mkdirSync(path.dirname(skill), { recursive: true });
  writeFileSync(skill, "User-customized skill\n");
  const result = Bun.spawnSync(
    [process.execPath, path.join(root, "src/index.ts"), "install-hooks", "--bin-dir", bin(), "--json"],
    { cwd: root, env: { ...process.env, RELAY_USER_HOME: home(), GROK_HOME: undefined, CODEX_HOME: undefined }, stdout: "pipe", stderr: "pipe" },
  );
  expect(result.exitCode).toBe(0);
  const data = JSON.parse(result.stdout.toString());
  expect(data.skills.find((item: { host: string }) => item.host === "claude").status).toBe("skipped");
  expect(readFileSync(skill, "utf8")).toBe("User-customized skill\n");
  expect(data.instructions[0].status).toBe("added");
});

test("install-hooks registers Codex in CODEX_HOME as well as ~/.codex, once when they are the same folder", () => {
  const orca = path.join(dir, "orca-codex-home");
  const both = install([orca, path.join(home(), ".codex")]);
  expect(both.hosts.filter(h => h.host === "codex").map(h => h.path)).toEqual([path.join(orca, "hooks.json"), path.join(home(), ".codex", "hooks.json")]);
  for (const file of [path.join(orca, "hooks.json"), path.join(home(), ".codex", "hooks.json")]) {
    const doc = JSON.parse(readFileSync(file, "utf8"));
    expect(String(doc.hooks.SessionStart[0].hooks[0].command).toLowerCase()).toContain("relay-hook-codex");
    expect(String(doc.hooks.SessionEnd[0].hooks[0].command).toLowerCase()).toContain("relay-hook-codex");
  }
  // The environment variable is what Codex itself reads, so the CLI follows it without a flag.
  const result = Bun.spawnSync(
    [process.execPath, path.join(root, "src/index.ts"), "install-hooks", "--bin-dir", bin(), "--json"],
    { cwd: root, env: { ...process.env, RELAY_USER_HOME: home(), RELAY_HOOK_BIN_DIR: bin(), CODEX_HOME: orca }, stdout: "pipe", stderr: "pipe" },
  );
  expect(result.exitCode).toBe(0);
  const data = JSON.parse(result.stdout.toString()) as { hosts: { host: string; path: string; status: string }[] };
  expect(data.hosts.filter(h => h.host === "codex").map(h => h.status)).toEqual(["unchanged", "unchanged"]);
  const same = Bun.spawnSync(
    [process.execPath, path.join(root, "src/index.ts"), "install-hooks", "--bin-dir", bin(), "--json"],
    { cwd: root, env: { ...process.env, RELAY_USER_HOME: home(), RELAY_HOOK_BIN_DIR: bin(), CODEX_HOME: path.join(home(), ".codex") }, stdout: "pipe", stderr: "pipe" },
  );
  expect((JSON.parse(same.stdout.toString()) as { hosts: { host: string }[] }).hosts.filter(h => h.host === "codex")).toHaveLength(1);
});

test("shouldAutoInstallHooks skips bun, tests, hook invocations and the skip flag", () => {
  expect(isRelayBinary(process.execPath)).toBe(false);
  expect(shouldAutoInstallHooks({ execPath: process.execPath })).toBe(false);
  expect(shouldAutoInstallHooks({ execPath: path.join(bin(), "relay.exe"), env: { BUN_TEST: "1" } })).toBe(false);
  expect(shouldAutoInstallHooks({ execPath: path.join(bin(), "relay.exe"), env: { RELAY_SKIP_HOOK_INSTALL: "1" } })).toBe(false);
  expect(shouldAutoInstallHooks({
    execPath: path.join(bin(), "relay.exe"), argv: ["relay.exe", "hook", "grok"], env: {},
  })).toBe(false);
  expect(shouldAutoInstallHooks({
    execPath: path.join(bin(), "relay.exe"), argv: ["relay.exe", "hook", "claude", "--end"], env: {},
  })).toBe(false);
  expect(shouldAutoInstallHooks({
    execPath: path.join(bin(), "relay.exe"), argv: ["relay.exe", "list"], env: {},
  })).toBe(true);
});

test("source CLI invocations do not auto-install host hooks", () => {
  expect(shouldAutoInstallHooks()).toBe(false);
  expect(cli(dir, ["list"]).code).toBe(0);
});
