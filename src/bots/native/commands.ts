import { closeSync, openSync, readdirSync, readFileSync, readSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { chatBuiltin, chatBuiltins, chatCommandName, chatCommandTokens, NATIVE_BOT_ENGINE_LABELS, nativeBotMcpServers, parseNativeBotInput, type ChatCommand, type ChatCommandsResponse, type NativeBot, type NativeBotEngine } from "@relay/core";
import { RelayError } from "../../errors";
import { ask, CLAUDE_ASK, isRecord, jsonLine, type EngineCli } from "./ask";
import { BOT_ENGINES } from "./engines";

/*
 * 채팅의 `/`: 이 봇이 쓸 수 있는 스킬과 명령, MCP 서버. 목록은 적어 두지 않고 그 에이전트 CLI에게 묻는다(토큰을 쓰지 않는다).
 * 물을 수 없는 에이전트(Antigravity)는 CLI가 읽는 폴더의 SKILL.md를 읽는다.
 * MCP 서버는 이름만 다룬다. 실행할 명령·주소·열쇠는 화면으로 내보내지 않는다.
 */

/** file은 스킬의 지침(SKILL.md)이 있는 자리다. 화면에는 보내지 않는다. */
export type BotCommand = ChatCommand & { file?: string };

const WAIT_MS = 20_000;
const TTL_MS = 3 * 60_000;
const FAILED_TTL_MS = 20_000;
const MAX_DESCRIPTION = 200;
const MAX_ITEMS = 600;
const HEAD_BYTES = 16 * 1024;

export const userHome = () => process.env.RELAY_USER_HOME?.trim() || homedir();

const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const brief = (value: unknown): string => {
  const line = textOf(value).replace(/\s+/g, " ");
  const chars = Array.from(line);
  return chars.length > MAX_DESCRIPTION ? `${chars.slice(0, MAX_DESCRIPTION - 1).join("")}…` : line;
};
const usable = (name: string) => /^[^\s/@"'`]{1,100}$/u.test(name);
const collator = new Intl.Collator("ko-KR", { numeric: true, sensitivity: "base" });

const GOAL = { name: "goal", description: "적은 조건이 이루어질 때까지 멈추지 않고 이어서 일합니다", hint: "[이룰 조건]" };
/** Claude Code에 들어 있는 명령 가운데 채팅에서 쓸 만한 것. 나머지(창을 여는 것, 설정을 바꾸는 것)는 보이지 않는다. */
const CLAUDE_COMMANDS: Record<string, string> = {
  goal: GOAL.description,
  compact: "지금까지 나눈 대화를 요약해 컨텍스트를 줄입니다",
  context: "컨텍스트를 무엇이 얼마나 차지하는지 보여 줍니다",
  usage: "구독 한도와 지금 세션의 비용을 보여 줍니다",
  recap: "지금까지 한 일을 짧게 간추립니다",
  init: "프로젝트를 살펴보고 안내 문서(CLAUDE.md)를 만듭니다",
  "code-review": "바뀐 코드를 검토해 버그와 고칠 점을 찾습니다",
  "security-review": "바뀐 코드의 보안 문제를 검토합니다",
  debug: "문제가 생긴 원인을 조사합니다",
  insights: "최근 Claude Code 사용 흐름을 분석합니다",
  "workflow-authoring": "반복 작업을 위한 워크플로를 작성합니다",
  "plugin-authoring": "Claude Code 플러그인 작성을 돕습니다",
  "run-skill-generator": "실행 방법을 정리한 스킬을 만듭니다",
  simplify: "바뀐 코드를 더 간결하게 다듬습니다",
  verify: "고친 것이 실제로 동작하는지 확인합니다",
  run: "프로젝트의 앱을 띄워 봅니다",
  batch: "큰 일을 여러 작업으로 나눠 함께 진행합니다",
  "deep-research": "주제를 깊이 조사해 출처와 함께 정리합니다",
  dataviz: "차트와 그래프를 만듭니다",
  "claude-api": "Claude API 문서를 참고해 답합니다",
};
/** 이름 뒤에 적을 것. */
const CLAUDE_HINTS: Record<string, string> = { goal: GOAL.hint, batch: "[할 일]", "deep-research": "[조사할 것]", compact: "[남길 것]" };
/** 모델에게 가지 않고 CLI가 바로 처리하는 명령. 다른 글을 붙이지 않고 그대로 보낸다. */
const BARE = new Set(["compact", "context", "usage", "recap"]);

/** `/goal`을 명령으로 알지 못하는 에이전트에도 같은 명령을 보이고, 보낼 때 무엇을 하라는 뜻인지 적어 준다. */
const goalItem = (): BotCommand => ({ kind: "command", ...GOAL });
/** Claude Code가 받는 목표의 길이(4,000자)보다 조금 짧게 잡는다. 넘으면 명령 대신 안내로 보낸다. */
const GOAL_LIMIT = 3_800;
/** 조건 없이 부른 `/goal`(지금 목표 보기)이나 목표를 푸는 말. */
const GOAL_BARE = /^(?:clear|stop|off|reset|none|cancel)?$/i;
/** 말에 `/goal`이 있는지. 명시적으로 `deliveryMinutes`를 둔 경우 전달과 같은 시간 제한을 적용할 때 쓴다. */
export const hasGoal = (said: string | undefined): boolean => Boolean(said && chatCommandTokens(said).some((token) => chatCommandName(token.value, (name) => name === GOAL.name)));

const ORIGINS: Record<string, string> = { "(user)": "내 스킬", "(project)": "프로젝트", "(claude.ai sync)": "claude.ai" };

/** Claude Code가 준비 응답에 적어 주는 명령 목록. */
export function claudeCommands(event: Record<string, unknown>): BotCommand[] | null {
  const outer = event.type === "control_response" && isRecord(event.response) ? event.response : null;
  const list = outer && isRecord(outer.response) && Array.isArray(outer.response.commands) ? outer.response.commands.filter(isRecord) : null;
  if (!list) return null;
  const items: BotCommand[] = [];
  for (const item of list) {
    const name = textOf(item.name);
    if (!usable(name)) continue;
    const aliases = Array.isArray(item.aliases) ? item.aliases.filter((alias): alias is string => typeof alias === "string" && usable(alias)) : [];
    if (item.builtin === true) {
      const description = CLAUDE_COMMANDS[name];
      if (description) items.push({ kind: "command", name, description, ...(CLAUDE_HINTS[name] ? { hint: CLAUDE_HINTS[name] } : {}), ...(aliases.length ? { aliases } : {}) });
      continue;
    }
    const ending = textOf(item.descriptionEnding);
    let description = textOf(item.description);
    if (ending && description.endsWith(ending)) description = description.slice(0, -ending.length);
    const plugin = name.includes(":") ? name.slice(0, name.indexOf(":")) : "";
    const hint = brief(item.argumentHint);
    const origin = ORIGINS[ending] ?? plugin;
    items.push({ kind: "skill", name, description: brief(description), ...(hint ? { hint } : {}), ...(origin ? { origin } : {}), ...(aliases.length ? { aliases } : {}) });
  }
  return items;
}

/** Codex의 `skills/list` 답. 플러그인은 실제로 켜는 실행에만 표시한다. */
export function codexCommands(event: Record<string, unknown>, full = true): BotCommand[] | null {
  const data = isRecord(event.result) && Array.isArray(event.result.data) ? event.result.data.filter(isRecord) : null;
  if (!data) return null;
  const items: BotCommand[] = [];
  for (const skill of data.flatMap((entry) => (Array.isArray(entry.skills) ? entry.skills.filter(isRecord) : []))) {
    const name = textOf(skill.name);
    const plugin = textOf(skill.pluginId);
    if (!usable(name) || skill.enabled === false || (plugin && !full)) continue;
    const scope = textOf(skill.scope);
    const origin = plugin || (scope === "user" ? "내 스킬" : scope === "repo" ? "프로젝트" : scope === "system" ? "기본" : "");
    items.push({ kind: "skill", name, description: brief(skill.shortDescription) || brief(skill.description), ...(origin ? { origin } : {}), ...(textOf(skill.path) ? { file: textOf(skill.path) } : {}) });
  }
  return items;
}

/** 글 속의 첫 JSON 객체. 앞뒤에 다른 글이 섞여 있어도 읽는다. */
function firstObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0; let quoted = false;
  for (let at = start; at < text.length; at += 1) {
    const char = text[at]!;
    if (quoted) { if (char === "\\") at += 1; else if (char === "\"") quoted = false; continue; }
    if (char === "\"") quoted = true;
    else if (char === "{") depth += 1;
    else if (char === "}") { depth -= 1; if (!depth) { try { const parsed: unknown = JSON.parse(text.slice(start, at + 1)); return isRecord(parsed) ? parsed : null; } catch { return null; } } }
  }
  return null;
}

/** `grok inspect --json`의 스킬과 MCP 서버. */
export function grokCommands(output: string, mcp: boolean): BotCommand[] | null {
  const parsed = firstObject(output);
  if (!parsed || !Array.isArray(parsed.skills)) return null;
  const items: BotCommand[] = [];
  for (const skill of parsed.skills.filter(isRecord)) {
    const source = isRecord(skill.source) ? skill.source : {};
    const file = textOf(source.path);
    const name = (textOf(skill.invocableAs) || textOf(skill.name)).replace(/^\//, "");
    if (!usable(name) || skill.userInvocable === false || /[\\/]\.(?:trash|staging)[\\/]/.test(file)) continue;
    const origin = textOf(source.plugin_name) || (source.type === "user" || source.type === "configToml" ? "내 스킬" : source.type === "bundled" ? "기본" : source.type === "project" ? "프로젝트" : "");
    items.push({ kind: "skill", name, description: brief(skill.description), ...(origin ? { origin } : {}), ...(file ? { file } : {}) });
  }
  if (mcp && Array.isArray(parsed.mcpServers)) for (const server of parsed.mcpServers.filter(isRecord)) {
    const name = textOf(server.name);
    if (usable(name) && server.enabled !== false && server.disabled !== true) items.push(mcpItem(name, "내 설정"));
  }
  return items;
}

const mcpItem = (name: string, origin: string, off = false): BotCommand => ({
  kind: "mcp", name: `mcp:${name}`, description: off ? "켜면 이 봇이 이 서버의 도구를 쓸 수 있습니다" : "이 서버의 도구를 쓰게 합니다", origin, ...(off ? { off } : {}),
});

/** SKILL.md 머리말의 name·description. 여러 줄 글(`>`·`|`)과 따옴표를 읽는다. */
export function skillHead(text: string): { name?: string; description?: string } {
  const body = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (!body) return {};
  const lines = body.split(/\r?\n/);
  const found: Record<string, string> = {};
  for (let at = 0; at < lines.length; at += 1) {
    const match = /^(name|description):\s*(.*)$/.exec(lines[at]!);
    if (!match) continue;
    let value = match[2]!.trim();
    const more: string[] = [];
    while (at + 1 < lines.length && (/^\s+\S/.test(lines[at + 1]!) || (more.length && !lines[at + 1]!.trim()))) { at += 1; more.push(lines[at]!.trim()); }
    value = [...(/^[>|][+-]?\d?$/.test(value) ? [] : [value]), ...more].filter(Boolean).join(" ");
    const quoted = /^(["'])([\s\S]*)\1$/.exec(value.trim());
    found[match[1]!] = quoted ? quoted[2]!.replaceAll(quoted[1] === "'" ? "''" : "\\\"", quoted[1]!) : value.trim();
  }
  return found;
}

function head(file: string): string {
  const handle = openSync(file, "r");
  try { const buffer = Buffer.alloc(HEAD_BYTES); return buffer.toString("utf8", 0, readSync(handle, buffer, 0, HEAD_BYTES, 0)); } finally { closeSync(handle); }
}

const foldersIn = (folder: string): Dirent[] => { try { return readdirSync(folder, { withFileTypes: true }).filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith(".")); } catch { return []; } };

/** 스킬 폴더 아래의 SKILL.md들. 묶음 폴더 안에 든 것까지 세 층을 본다. */
function skillsIn(folder: string, origin: string, depth = 0): BotCommand[] {
  return foldersIn(folder).flatMap((entry): BotCommand[] => {
    const directory = path.join(folder, entry.name);
    const file = path.join(directory, "SKILL.md");
    let text: string;
    try { text = head(file); } catch { return depth < 2 ? skillsIn(directory, origin, depth + 1) : []; }
    const { name = entry.name, description = "" } = skillHead(text);
    return usable(name) ? [{ kind: "skill", name, description: brief(description), origin, file }] : [];
  });
}

function readJson(file: string): Record<string, unknown> {
  try { const parsed: unknown = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")); return isRecord(parsed) ? parsed : {}; } catch { return {}; }
}

const serversOf = (value: unknown): Array<[string, Record<string, unknown>]> => (isRecord(value) ? Object.entries(value).filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1])) : []);

/** Antigravity가 읽는 폴더의 스킬과, 설정 파일의 MCP 서버 이름. 권한이 「전부」가 아니면 플러그인 폴더와 MCP 도구를 쓸 수 없다. */
export function antigravityCommands(bot: Pick<NativeBot, "level" | "projectPaths">, home: string): BotCommand[] {
  const base = path.join(home, ".gemini");
  const full = bot.level === "full";
  const plugins = path.join(base, "config", "plugins");
  const found = [
    ...bot.projectPaths.flatMap((folder) => skillsIn(path.join(folder, ".agents", "skills"), "프로젝트")),
    ...skillsIn(path.join(base, "config", "skills"), "내 스킬"), ...skillsIn(path.join(base, "skills"), "내 스킬"),
    ...(full ? foldersIn(plugins).flatMap((entry) => skillsIn(path.join(plugins, entry.name, "skills"), entry.name)) : []),
  ];
  const servers = full ? serversOf(readJson(path.join(base, "config", "mcp_config.json")).mcpServers).filter(([name, config]) => usable(name) && config.disabled !== true) : [];
  return [...found, ...servers.map(([name]) => mcpItem(name, "내 설정"))];
}

const samePath = (a: string, b: string) => { const norm = (value: string) => path.resolve(value).replaceAll("\\", "/").replace(/\/$/, "").toLowerCase(); return norm(a) === norm(b); };

/** 이 PC의 Claude Code 설정에 있는 MCP 서버. 같은 이름이면 프로젝트의 것이 앞선다. */
function claudeServers(projectPaths: readonly string[], home: string): Map<string, { config: Record<string, unknown>; origin: string }> {
  const found = new Map<string, { config: Record<string, unknown>; origin: string }>();
  const settings = readJson(path.join(home, ".claude.json"));
  const add = (value: unknown, origin: string) => { for (const [name, config] of serversOf(value)) found.set(name, { config, origin }); };
  add(settings.mcpServers, "내 설정");
  for (const folder of projectPaths) {
    for (const [key, project] of Object.entries(isRecord(settings.projects) ? settings.projects : {})) if (isRecord(project) && samePath(key, folder)) add(project.mcpServers, "프로젝트");
    add(readJson(path.join(folder, ".mcp.json")).mcpServers, "프로젝트");
  }
  return found;
}

/** 봇 설정에 이 서버를 더한 글. 봇 설정이 받지 않는 꼴이면 오류를 던진다. */
function mcpWith(bot: Pick<NativeBot, "mcp">, name: string, config: Record<string, unknown>): string {
  const own = bot.mcp ? (JSON.parse(bot.mcp) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {} : {};
  const given = typeof config.url === "string" && !config.type ? { type: "http", ...config } : config;
  return parseNativeBotInput({ mcp: JSON.stringify({ mcpServers: { ...own, [name]: given } }) }, true).mcp!;
}

/** 전체 액세스는 사용자 MCP를 상속한다. 추가 프로젝트의 서버는 별도로 켜야 한다. */
export function claudeMcp(bot: Pick<NativeBot, "level" | "mcp" | "projectPaths">, home: string): BotCommand[] {
  if (bot.level === "read") return [];
  const own = nativeBotMcpServers(bot.mcp);
  const others = [...claudeServers(bot.projectPaths, home)].filter(([name, { config }]) => {
    if (own.includes(name) || config.disabled === true) return false;
    try { return Boolean(mcpWith({ mcp: "" }, name, config)); } catch { return false; }
  });
  return [...own.map((name) => mcpItem(name, "이 봇")), ...others.map(([name, { origin }]) => mcpItem(name, origin, bot.level !== "full" || origin !== "내 설정"))];
}

/** 이 PC의 설정에 있는 MCP 서버를 봇에 켠다. 새 봇 설정의 mcp를 돌려준다. */
export function enableClaudeMcp(bot: NativeBot, name: string, home = userHome()): string {
  if (bot.engine !== "claude") throw new RelayError("INVALID_ARGUMENT", `${NATIVE_BOT_ENGINE_LABELS[bot.engine]} 봇에는 MCP 서버를 따로 켤 수 없습니다.`);
  if (bot.level === "read") throw new RelayError("INVALID_ARGUMENT", "읽기 수준의 봇은 MCP 서버를 쓰지 않습니다.");
  const found = claudeServers(bot.projectPaths, home).get(name);
  if (!found) throw new RelayError("NOT_FOUND", "그 MCP 서버를 이 PC의 설정에서 찾을 수 없습니다.", 3, 404);
  return mcpWith(bot, name, found.config);
}

/** CLI에 물어 스킬과 명령을 읽는다. 읽지 못하면 null이다. home은 봇의 집 폴더(CLI가 도는 자리)다. */
async function listed(bot: NativeBot, cli: EngineCli, home: string, accountEnv?: Record<string, string>): Promise<BotCommand[] | null> {
  switch (bot.engine) {
    case "claude": return ask(cli, [...CLAUDE_ASK, ...bot.projectPaths.flatMap((folder) => ["--add-dir", folder])], {
      input: `${JSON.stringify({ type: "control_request", request_id: "commands", request: { subtype: "initialize" } })}\n`, waitMs: WAIT_MS, cwd: home, env: accountEnv,
      until: (line) => { const event = jsonLine(line); return event ? claudeCommands(event) : null; },
    });
    case "codex": {
      const full = bot.level === "full";
      let skills: BotCommand[] | undefined;
      let servers: BotCommand[] | undefined = full ? undefined : [];
      const result = await ask(cli, ["app-server"], {
        input: [
          { id: 1, method: "initialize", params: { clientInfo: { name: "relay", version: "1" }, capabilities: { experimentalApi: true } } },
          { method: "initialized" },
          { id: 2, method: "skills/list", params: { cwds: full ? [home, ...bot.projectPaths] : [home] } },
          ...(full ? [{ id: 3, method: "config/read", params: { cwd: home, includeLayers: false } }] : []),
        ].map((line) => `${JSON.stringify(line)}\n`).join(""), waitMs: WAIT_MS, cwd: home, env: accountEnv,
        until: (line) => {
          const event = jsonLine(line);
          if (event?.id === 2) skills = codexCommands(event, full) ?? [];
          if (event?.id === 3 && full) {
            const config = isRecord(event.result) && isRecord(event.result.config) ? event.result.config : {};
            // 설정 원문을 저장하거나 채팅으로 보내지 않는다.
            servers = serversOf(config.mcp_servers).filter(([name, entry]) => usable(name) && entry.enabled !== false).map(([name]) => mcpItem(name, "내 설정"));
          }
          return skills && servers ? [...skills, ...servers] : null;
        },
      });
      return result ?? skills ?? null;
    }
    case "grok": {
      let output = "";
      await ask(cli, ["inspect", "--json"], { waitMs: WAIT_MS, cwd: home, env: { ...BOT_ENGINES.grok.env?.(bot), ...accountEnv }, until: (line) => { output += `${line}\n`; return null; } });
      return grokCommands(output, bot.level === "full");
    }
    case "antigravity": return [];
  }
}

const ORDER = { skill: 0, mcp: 1, command: 2 } as const;
/** 가까운 것(프로젝트, 내 것)부터 보인다. */
const nearness = (item: BotCommand) => (item.origin === "프로젝트" ? 0 : item.origin === "내 스킬" || item.origin === "이 봇" ? 1 : item.origin === "내 설정" ? 2 : item.origin === "기본" ? 4 : 3);

function arranged(items: readonly BotCommand[]): BotCommand[] {
  const seen = new Set<string>();
  return items
    .filter((item) => { const key = item.name.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; })
    .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || Number(a.off ?? false) - Number(b.off ?? false) || nearness(a) - nearness(b) || collator.compare(a.name, b.name))
    .slice(0, MAX_ITEMS);
}

export type BotCommandsOptions = {
  /** 시험용: CLI에 묻는 일과 사용자 폴더를 바꾼다. */
  readCommands?: (bot: NativeBot, cli: EngineCli, home: string) => Promise<BotCommand[] | null>;
  accountEnv?: (engine: NativeBotEngine) => Record<string, string>;
  accountKey?: (engine: NativeBotEngine) => string;
  userHome?: string;
  now?: () => number;
};
type Read = { items: BotCommand[]; failed: boolean };

/** 봇마다의 목록. 잠깐 붙들어 두고, 봇 설정이 바뀌면 다시 읽는다. */
export class BotCommands {
  private readonly held = new Map<string, { key: string; at: number; ttl: number; value: Promise<Read> }>();
  constructor(private readonly options: BotCommandsOptions = {}) {}

  private now() { return (this.options.now ?? Date.now)(); }

  private async read(bot: NativeBot, cli: EngineCli, home: string): Promise<Read> {
    const user = this.options.userHome ?? userHome();
    const env = this.options.accountEnv?.(bot.engine);
    const found = cli.path ? await (this.options.readCommands ? this.options.readCommands(bot, cli, home) : listed(bot, cli, home, env)).catch(() => null) : null;
    const extra = bot.engine === "claude" ? claudeMcp(bot, user) : [...(bot.engine === "antigravity" ? antigravityCommands(bot, user) : []), goalItem()];
    const builtins = chatBuiltins(bot.engine);
    return { items: arranged([...builtins, ...(found ?? []), ...extra]), failed: found === null };
  }

  private entry(bot: NativeBot, cli: EngineCli, home: string): Promise<Read> {
    const key = [bot.updatedAt, bot.level, cli.path, ...(cli.prefix ?? []), this.options.accountKey?.(bot.engine) ?? ""].join("\n");
    // 한 봇을 여러 에이전트로 부르면 목록도 에이전트와 폴더마다 다르다.
    const name = [bot.id, bot.engine, home].join("\n");
    const held = this.held.get(name);
    if (held && held.key === key && this.now() - held.at < held.ttl) return held.value;
    const value = this.read(bot, cli, home);
    const entry = { key, at: this.now(), ttl: TTL_MS, value };
    this.held.set(name, entry);
    void value.then((read) => { if (read.failed) entry.ttl = FAILED_TTL_MS; });
    return value;
  }

  async list(bot: NativeBot, cli: EngineCli, home: string): Promise<BotCommand[]> { return (await this.entry(bot, cli, home)).items; }

  /** 화면에 보낼 목록. 지침 파일의 자리는 뺀다. */
  async view(bot: NativeBot, cli: EngineCli, home: string): Promise<ChatCommandsResponse> {
    const { items, failed } = await this.entry(bot, cli, home);
    return {
      schemaVersion: 1, items: items.map(({ file: _file, ...item }) => item),
      ...(failed ? { error: cli.path ? `${NATIVE_BOT_ENGINE_LABELS[bot.engine]}의 스킬 목록을 읽지 못했습니다.` : cli.reason ?? `${NATIVE_BOT_ENGINE_LABELS[bot.engine]} CLI를 찾지 못했습니다.` } : {}),
    };
  }
}

const NOTE_HEAD = "[커맨드 — Relay Chat]";

// 터미널에서 요청문을 만들어 주는 명령도 봇 지침과 첨부, 사용자가 쓴 구체적인 조건을 유지한다.
const CODEX_REQUESTS: Record<string, string> = {
  init: "지정된 프로젝트를 확인해 AGENTS.md를 작성합니다. 기존 지침이 있으면 보존하고 필요한 보완점을 제안합니다. 대상이 불분명하면 먼저 묻습니다.",
  recap: "지금까지 나눈 대화의 핵심 결정, 진행 상황과 남은 일을 간추립니다. 작업을 새로 시작하지 않습니다.",
  diff: "대상 저장소에서 스테이징한 변경, 아직 스테이징하지 않은 변경과 새 파일을 읽기 전용으로 확인해 차이를 보여 줍니다. 비밀값은 가립니다.",
  pwd: "현재 실행 중인 작업 디렉토리를 확인해 경로만 답합니다.",
  review: "지정한 대상이나 현재 프로젝트의 미커밋 변경을 검토해 결함과 근거를 파일과 줄 번호로 보고합니다. 파일은 수정하지 않습니다.",
};

function noteLine(engine: NativeBotEngine, item: BotCommand): string | null {
  if (item.origin === "Inventory" && item.kind === "skill")
    return `- /${item.name}: relay inventory skill ${item.name}으로 이번 실행의 사본을 읽고 그 지침대로 합니다.`;
  if (item.origin === "Inventory" && item.kind === "mcp")
    return `- /${item.name}: 인벤토리의 ${item.name.slice(4)} MCP 도구를 씁니다. 같은 이름의 개인 설정은 사용하지 않습니다.`;
  if (item.kind === "mcp") { const name = item.name.replace(/^mcp:/, ""); return `- /${item.name}: 「${name}」 MCP 서버의 도구를 써서 합니다.`; }
  if (item.kind === "command" && item.name !== GOAL.name) return null;
  if (item.kind === "command" && item.name === GOAL.name) return `- /goal: 이 말에서 /goal 뒤에 적은 것을 목표로 삼습니다. ${engine === "codex" ? "create_goal 도구가 있으면 그것으로 목표를 만들고, " : ""}목표를 이룰 때까지 다음 할 일을 스스로 정해 멈추지 않고 이어서 합니다. 이루었는지 직접 확인한 뒤에만 답을 마치고${engine === "codex" ? "(update_goal 도구가 있으면 목표를 끝냄으로 바꿉니다)" : ""}, 사람의 결정이 꼭 필요할 때만 멈춰 무엇이 필요한지 적습니다.`;
  if (engine === "claude") return `- /${item.name}: Skill 도구로 「${item.name}」 스킬을 불러 그 지침대로 합니다.`;
  return `- /${item.name}: 「${item.name}」 스킬의 지침${item.file ? `(${item.file})` : ""}을 읽고 그대로 합니다.`;
}

/** 봇에게 보낼 글. again은 글 앞에 다른 것이 붙을 때(새 세션에 앞선 대화를 실을 때, 도는 중에 말을 더할 때) 쓸 글이다. */
export type CommandText = { text: string; again: string; control?: boolean; promptCommand?: string };

/**
 * 사용자의 말(said)에 든 `/스킬`을 그 에이전트가 알아듣는 글로 바꾼다. composed는 말에 머리말과 첨부 줄을 붙인 글이다.
 * CLI는 글 맨 앞의 `/스킬`만 스스로 펼치므로(Codex는 `$스킬`), 가운데에 적은 것은 무엇을 하라는 뜻인지 글 끝에 적어 준다.
 */
export function applyChatCommands(engine: NativeBotEngine, composed: string, said: string, items: readonly BotCommand[]): CommandText {
  const names = new Map<string, BotCommand>();
  for (const item of items) if (!item.off) { for (const alias of item.aliases ?? []) if (!names.has(alias)) names.set(alias, item); }
  for (const item of items) if (!item.off) names.set(item.name, item);
  const used = chatCommandTokens(said).flatMap((token) => {
    const name = chatCommandName(token.value, (value) => names.has(value));
    return name ? [{ start: token.start, end: token.start + 1 + name.length, item: names.get(name)!, name }] : [];
  });
  if (!used.length) return { text: composed, again: composed };
  if (engine === "codex") {
    let text = said;
    for (const { start, end, item } of [...used].reverse()) if (item.kind === "skill" && item.origin !== "Inventory") text = `${text.slice(0, start)}$${item.name}${text.slice(end)}`;
    const notes = new Set(used.filter(({ item }) => item.origin === "Inventory" || (item.kind === "command" && item.name === GOAL.name))
      .map(({ item }) => noteLine(engine, item)));
    const command = chatBuiltin(engine, said);
    if (command && CODEX_REQUESTS[command.name]) notes.add(`- /${command.name}: ${CODEX_REQUESTS[command.name]}`);
    const whole = `${composed.replace(said, () => text)}${notes.size ? `\n\n${NOTE_HEAD}\n${[...notes].join("\n")}` : ""}`;
    return { text: whole, again: whole };
  }
  const first = used[0]!;
  // `/pdf로`처럼 조사가 붙었으면 CLI가 이름을 알아보지 못한다. 가운데에 적은 것처럼 안내한다.
  const heads = first.start === 0 && first.item.kind !== "mcp" && /^(?:\s|$)/.test(said.slice(first.end)) && composed.startsWith(said);
  if (heads && first.item.kind === "command" && BARE.has(first.item.name)) return { text: said, again: composed, control: true };
  const goal = first.item.kind === "command" && first.item.name === GOAL.name;
  if (heads && goal && engine === "claude" && GOAL_BARE.test(said.slice(first.end).trim())) return { text: said, again: composed, control: true };
  // 목표는 글 전체가 조건이 된다. 너무 길면 CLI가 받지 않으므로 안내로 보낸다. `/goal`을 모르는 에이전트에도 안내로 보낸다.
  const direct = heads && first.item.origin !== "Inventory" && !(goal && (engine !== "claude" || composed.length > GOAL_LIMIT));
  const noted = (list: typeof used) => {
    const lines = [...new Set(list.map(({ item }) => noteLine(engine, item)).filter((line): line is string => line !== null))];
    return lines.length ? `${composed}\n\n${[NOTE_HEAD, ...lines].join("\n")}` : composed;
  };
  // 봇 지침·인벤토리를 붙인 뒤에도 CLI의 요청형 명령은 첫 단어여야 한다.
  const prompt = first.start === 0 && first.item.kind === "command" && /^(?:\s|$)/.test(said.slice(first.end))
    && (engine === "claude" && Object.hasOwn(CLAUDE_COMMANDS, first.item.name) && !goal && !BARE.has(first.item.name)
      || engine === "antigravity" && ["grill-me", "browser", "swarm"].includes(first.item.name));
  if (prompt) {
    const text = noted(used.slice(1));
    return { text, again: text, promptCommand: first.item.name };
  }
  return { text: noted(direct ? used.slice(1) : used), again: noted(used) };
}
