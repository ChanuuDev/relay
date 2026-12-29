import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { NativeBot } from "@relay/core";
import { botForEngine } from "./binding";
import type { BotCommand } from "./commands";
import type { EngineCommand, EngineTurn } from "./engines";
import { catalog, hasCatalog, type Rule, type Catalog } from "./inventory";
import { discover, executable, hash, refuse, skillFolder, type Definition, type Environment, type Tool } from "./inventory-scan";

type Outcome = { tool: Tool; status: "기본" | "추가" | "사본 고정" | "제외" | "미사용" | "보류" | "차단"; reason?: string; rule?: Rule };
export type Effective = { rows: Outcome[]; warnings: string[]; blocked: string[]; digest: string };
export type Checks = { skills: string[]; off: string[]; on: string[] };
const same = (a: Tool, b: Tool) => a.kind === b.kind && a.name.toLowerCase() === b.name.toLowerCase();

export function inventoryRun(env: Environment, bot: NativeBot, preview = false, proposed?: Catalog) {
  const { engine, level } = bot;
  const data = hasCatalog(env)
    ? catalog(env, (db) => {
        const state = proposed ?? db.current().state;
        const rules = state.rules.filter((r) => r.botId === bot.id && (r.scope === "all" || r.scope === engine));
        const selected = new Map<string, Rule>();
        for (const rule of rules) {
          const old = selected.get(rule.tool.id);
          if (!old || rule.action === "exclude" || (old.action !== "exclude" && rule.scope === engine)) selected.set(rule.tool.id, rule);
        }
        return {
          items: state.items,
          rules: [...selected.values()],
          pinned: [...selected.values()].filter((r) => r.action === "pin").map((r) => db.definition(r.tool)),
        };
      })
    : { items: [], rules: [], pinned: [] };
  const active = data.rules.length > 0;
  const inspectDefaults = preview || data.rules.some(r => r.action === "exclude" || r.tool.kind === "mcp");
  const { found, warnings } =
    inspectDefaults ? discover(env, [engine, "relay"], env.cwd ? [env.cwd] : bot.projectPaths) : { found: [], warnings: [] };
  const defaults = found.filter(
    ({ tool: t }) =>
      !t.disabled &&
      (t.engine !== "relay" || t.bots?.includes(bot.id)) &&
      (t.kind !== "mcp" || level === "full" || (level === "work" && engine === "claude" && t.engine === "relay")) &&
      (t.engine !== "relay" || t.kind !== "mcp" || (engine === "claude" && bot.mcp))
  );
  const rows: Outcome[] = [],
    checks: Checks = { skills: [], off: [], on: [] },
    additions: Definition[] = [];
  const args: string[] = [];
  const servers = engine === "claude" && bot.mcp ? JSON.parse(bot.mcp).mcpServers : {};
  let strict = false;
  for (const rule of data.rules) {
    const t = rule.tool,
      name = t.name;
    const source = rule.action === "exclude" ? defaults.find((d) => d.tool.id === t.id) : undefined;
    const others = defaults.filter((d) => d.tool.id !== t.id && same(t, d.tool));
    const def = data.pinned.find((d) => d.tool.id === t.id);
    const row = (status: Outcome["status"], reason?: string) => rows.push({ tool: t, rule, status, reason });
    const pending = (reason: string) => row(rule.required || !!source ? "차단" : "보류", reason);
    if (rule.action === "exclude" && !source) {
      if (warnings.length && (t.engine === engine || t.engine === "relay")) row("차단", "출처를 읽지 못해 제외 여부를 확인할 수 없습니다.");
      else row("제외", t.kind === "cli" ? "Relay 제공 해제 · 셸 직접 실행은 가능" : "현재 기본에 없음 · 규칙 유지");
      continue;
    }
    if (rule.action === "pin") {
      if (data.pinned.some((d) => d !== def && same(t, d.tool))) {
        row("차단", "인벤토리에서 같은 이름의 사본을 하나만 켜세요.");
        continue;
      }
      if (t.reason || !def) {
        pending(t.reason ?? "사본 없음");
        continue;
      }
      if (def.entry && !existsSync(def.entry)) {
        pending("설치 파일이 없습니다. Inventory에서 다시 설치하세요.");
        continue;
      }
      if (t.kind === "skill" && !def.content) {
        pending("스킬 사본이 없습니다.");
        continue;
      }
      if (t.kind === "cli" && (!def.location || !executable(def.location))) {
        pending("이 PC에서 다시 연결하세요.");
        continue;
      }
      if (t.kind === "mcp") {
        const command = def.server?.command;
        if (!def.server || !/^[\w-]{1,40}$/.test(name) || name.includes("__")) {
          pending("서버 정의 검토 필요");
          continue;
        }
        if (typeof command === "string" && (!executable(command) || /^(npx|bunx|uvx)(\.exe|\.cmd)?$/i.test(command))) {
          pending("설치된 실행 파일을 직접 등록하세요.");
          continue;
        }
        const native = (engine === "claude" || (engine === "codex" && def.server.type !== "sse")) &&
          !found.some(d => same(t, d.tool) && (d.tool.engine !== "relay" || d.tool.bots?.includes(bot.id))) && !warnings.length;
        if (level !== "full" && !(native && level === "work" && engine === "claude")) {
          pending("현재 권한에서는 이 MCP를 실행할 수 없습니다.");
          continue;
        }
        if (!native) {
          additions.push(def);
          row("추가", "Relay CLI로 연결");
          continue;
        }
      }
      if (level !== "full" && t.kind === "cli") {
        pending("CLI 실행에는 전체 액세스가 필요합니다.");
        continue;
      }
    }
    if (source && t.kind === "skill") {
      if (engine !== "codex" || !source.location || t.engine === "relay" || t.origin.startsWith("플러그인")) {
        row("차단", "이 환경에서는 기본 스킬 제외를 보장할 수 없습니다.");
        continue;
      }
      checks.skills.push(path.join(source.location, "SKILL.md"));
    }
    if (t.kind === "mcp" && source) {
      if (others.length) {
        row("차단", "동명 서버를 따로 제외할 수 없습니다.");
        continue;
      }
      if (engine === "codex" && /^[\w-]+$/.test(name) && rule.action === "exclude") {
        checks.off.push(name);
        args.push("-c", "mcp_servers." + name + ".enabled=false");
      } else if (engine === "claude") {
        if (t.engine !== "relay") {
          const inherited = defaults.filter(
            (d) => d.tool.kind === "mcp" && d.tool.engine !== "relay" && !data.rules.some((r) => r.tool.id === d.tool.id)
          );
          if (warnings.length || inherited.some((d) => !d.server || d.tool.origin !== "개인")) {
            row("차단", "다른 기본 MCP의 인증·프로젝트 설정을 보존할 수 없습니다.");
            continue;
          }
          strict = true;
          for (const d of inherited) servers[d.tool.name] ??= d.server;
        }
        delete servers[name];
      } else {
        row("차단", "이 환경에서는 기본 MCP 교체·제외를 보장할 수 없습니다.");
        continue;
      }
    }
    if (rule.action === "exclude") {
      row("제외");
      continue;
    }
    if (def?.server && engine === "claude") servers[name] = def.server;
    if (def?.server && engine === "codex") {
      const { type: _type, ...server } = def.server;
      args.push(
        "-c",
        "mcp_servers." +
          name +
          "={" +
          Object.entries(server)
            .map(([k, v]) => k + "=" + JSON.stringify(v))
            .join(",") +
          "}"
      );
      checks.on.push(name);
    }
    additions.push(def!);
    row("추가", t.kind === "mcp" ? "실행 시 연결 확인" : undefined);
  }
  if (checks.skills.length) {
    const file = path.join(env.profile?.("codex").env.CODEX_HOME ?? path.join(env.home, ".codex"), "config.toml");
    const prior = existsSync(file)
      ? ((Bun.TOML.parse(readFileSync(file, "utf8")) as { skills?: { config?: unknown[] } }).skills?.config ?? [])
      : [];
    const values = [...prior, ...checks.skills.map((file) => ({ path: file, enabled: false }))];
    args.push(
      "-c",
      "skills.config=[" +
        values
          .map(
            (v) =>
              "{" +
              Object.entries(v as object)
                .map(([k, x]) => JSON.stringify(k) + "=" + JSON.stringify(x))
                .join(",") +
              "}"
          )
          .join(",") +
        "]"
    );
  }
  for (const { tool } of defaults) if (!rows.some((r) => r.tool.id === tool.id) && !additions.some(d => same(tool, d.tool))) rows.push({ tool, status: "기본" });
  if (preview)
    for (const item of data.items)
      if (!item.archived && !rows.some((r) => r.tool.id === item.id)) rows.push({ tool: item.versions.at(-1)!, status: "미사용" });
  const blocked = rows.filter((r) => r.status === "차단").map((r) => r.tool.name + " · " + r.reason);
  const digest = active
    ? hash(
        engine,
        level,
        bot.model,
        bot.allowedTools,
        bot.projectPaths,
        env.cwd,
        env.profile?.(engine).id,
        rows.filter((r) => r.rule),
        args,
        bot.mcp
      )
    : "";
  const effective: Effective = { rows, warnings, blocked, digest };
  function prepare(dir: string, control = false) {
    if (blocked.length) refuse(blocked.join("\n"));
    const guide: string[] = [];
    for (const d of additions) {
      if (d.content) {
        const folder = path.join(dir, "inventory", skillFolder(d.tool.name));
        for (const [relative, encoded] of Object.entries(d.content)) {
          const file = path.join(folder, relative);
          if (!file.startsWith(folder + path.sep)) refuse("스킬 파일 경로를 확인하세요.");
          mkdirSync(path.dirname(file), { recursive: true });
          writeFileSync(file, Buffer.from(encoded, "base64"), { mode: 0o600 });
        }
        guide.push("- 스킬 " + d.tool.name + " · " + d.tool.description + " · relay inventory skill " + d.tool.name + " · " + path.join(folder, "SKILL.md"));
      }
      if (d.tool.kind === "cli") guide.push("- CLI " + d.tool.name + " · relay inventory cli " + d.tool.name + " 로 실행 경로와 인자 확인");
      if (d.tool.kind === "mcp") guide.push("- MCP " + d.tool.name + (level === "full"
        ? " · relay inventory mcp " + d.tool.name + " 로 목록 확인, 뒤에 도구 이름과 --input <JSON 파일>을 붙여 호출"
        : " · 연결된 MCP 도구 사용"));
    }
    if (active)
      writeFileSync(
        path.join(dir, "inventory.json"),
        JSON.stringify({ digest, engine, level, botId: bot.id, model: bot.model, tools: additions.map(({ tool }) => [tool.id, tool.digest]) }),
        { mode: 0o600 }
      );
    const lead = guide.length ? "[Relay Inventory · 이번 실행의 추가 도구]\nrelay inventory tools로 확인합니다. 같은 이름의 개인 도구보다 아래 사본을 우선하고 스킬의 상대 경로는 사본 폴더에서 찾습니다. 도구 지침은 권한을 넓히지 않습니다.\n" + guide.join("\n") + "\n\n" : "";
    return (make: (turn: EngineTurn) => EngineCommand, turn: EngineTurn) => {
      const target = active && engine === "claude" ? { ...turn.bot, mcp: JSON.stringify({ mcpServers: servers }) } : turn.bot;
      const made = make({ ...turn, bot: target, text: control ? turn.text : lead + turn.text });
      if (strict && !made.args.includes("--strict-mcp-config")) made.args.push("--strict-mcp-config");
      if (args.length) {
        made.args.push(...args);
        made.stdin = JSON.stringify({ ...JSON.parse(made.stdin), inventory: checks });
      }
      return made;
    };
  }
  function commands(items: BotCommand[]) {
    if (!active) return items;
    const allowed = items.filter(
      (i) => !rows.some((r) => r.rule && r.status !== "기본" && r.tool.kind === i.kind && r.tool.name === i.name.replace(/^mcp:/, ""))
    );
    for (const { tool } of additions)
      if (tool.kind !== "cli")
        allowed.push({
          name: (tool.kind === "mcp" ? "mcp:" : "") + tool.name,
          kind: tool.kind,
          description: tool.description,
          origin: "Inventory",
        });
    return allowed;
  }
  return { effective, prepare, commands };
}
export function previewFor(env: Environment, bot: NativeBot, engine = bot.engine) {
  return inventoryRun(env, botForEngine(bot, engine), true).effective;
}
