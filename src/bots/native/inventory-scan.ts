import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { NativeBot, NativeBotEngine } from "@relay/core";
import { RelayError } from "../../errors";
import { skillHead } from "./commands";
import { filesIn, listSkills, skillsRoot } from "./skills";

export type Kind = "skill" | "mcp" | "cli";
export type Origin = NativeBotEngine | "relay" | "pc";
export type Tool = {
  id: string;
  name: string;
  kind: Kind;
  engine: Origin;
  origin: string;
  /** Provenance for re-import only. Never used to load the copy. */
  source?: { id: string; engine: Origin; origin: string; account?: string; project?: string };
  digest: string;
  description: string;
  reason?: string;
  disabled?: boolean;
  bots?: string[];
  files?: number;
  dependencies?: string[];
  manifest?: Record<string, string>;
  account?: string;
  project?: string;
};
export type Definition = { tool: Tool; location?: string; entry?: string; server?: Record<string, unknown>; content?: Record<string, string> };
export type Environment = {
  device?: string;
  root: string;
  home: string;
  bots: NativeBot[];
  cwd?: string;
  profile?: (engine: NativeBotEngine, account?: string) => { id: string; env: Record<string, string> };
};
export const hash = (...args: unknown[]) => createHash("sha256").update(JSON.stringify(args)).digest("hex");
export function refuse(message: string): never {
  throw new RelayError("INVALID_ARGUMENT", message);
}
const secret =
  /(?:-----BEGIN [\w ]*PRIVATE KEY|(?:sk-|gh[pousr]_|xox[baprs]-)[\w-]{12,}|(?:authorization|password|api[_-]?key|token|secret)\s*["']?\s*[:=]\s*["']?[^\s$<{]{5,}|Bearer\s+[\w.-]{6,})/i;
const valid = (text: string) => typeof text === "string" && /^[\p{L}\d_][\p{L}\d_.:-]{0,119}$/u.test(text) && !secret.test(text);
export function skillFolder(name: string) {
  if (!valid(name) || name.includes(":") || name.endsWith(".") || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name))
    refuse("스킬 폴더 이름을 확인하세요.");
  return name;
}
const record = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const summary = (text: string) => (secret.test(text) ? "" : text.replace(/\s+/g, " ").slice(0, 240));
const link = (file: string) => lstatSync(file).isSymbolicLink();
export const executable = (name: string) =>
  path.isAbsolute(name) ? (existsSync(name) && lstatSync(name).isFile() ? name : null) : /^[\w.-]+$/.test(name) ? Bun.which(name) : null;

// Only copy portable settings. Never persist credentials from a profile.
export function serverDefinition(raw: unknown): Pick<Definition, "server"> {
  const data = record(raw);
  if (Object.keys(data).some((k) => !["type", "url", "serverUrl", "command", "args", "enabled", "disabled", "env"].includes(k))) return {};
  if (data.env != null && JSON.stringify(data.env) !== "{}") return {};
  const address = data.url ?? data.serverUrl;
  if (typeof address === "string" && !data.command && !data.args) {
    try {
      const url = new URL(address);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !/^\/(mcp|sse)?\/?$/.test(url.pathname))
        return {};
      return { server: { type: data.type === "sse" ? "sse" : "http", url: url.href } };
    } catch {
      return {};
    }
  }
  const args = data.args ?? [];
  if (
    typeof data.command !== "string" ||
    secret.test(data.command) ||
    !/^[\w.-]{1,80}$/.test(data.command) ||
    !Array.isArray(args) ||
    args.length > 40 ||
    args.some(
      (a) => typeof a !== "string" || secret.test(a) || !/^[-@a-zA-Z0-9_./]{1,96}$/.test(a) || /token|key|secret|auth|pass|[a-z0-9]{24}/i.test(a)
    )
  )
    return {};
  return { server: { command: data.command, args } };
}

export function snapshot(folder: string) {
  if (link(folder)) refuse("링크는 가져올 수 없습니다.");
  const content: Record<string, string> = Object.create(null);
  for (const { relative } of filesIn(folder)) {
    const bytes = readFileSync(path.join(folder, relative));
    content[relative] = checkedFile(relative, bytes);
  }
  if (!content["SKILL.md"]) refuse("SKILL.md가 없습니다.");
  return content;
}

export function checkedFile(relative: string, bytes: Buffer) {
  if (
    /\.(pem|pfx|key|exe|dll|com|msi|so|dylib)$/i.test(relative) ||
    /^(credentials|auth)\.json$/i.test(path.basename(relative)) ||
    secret.test(relative) ||
    secret.test(bytes.toString())
  )
    refuse("민감 정보 또는 실행 파일이 있습니다. 원본을 검토하세요.");
  return bytes.toString("base64");
}

export function filesOf(content: Record<string, string>) {
  const manifest = Object.fromEntries(Object.entries(content).map(([file, bytes]) => [file.replaceAll("\\", "/"), hash(bytes)]));
  const dependencies = Object.keys(manifest).filter((f) => /\.(py|sh|ps1|c?js|mjs|ts|bat)$/i.test(f));
  const guide = Buffer.from(content["SKILL.md"]!, "base64").toString();
  const refs = guide.matchAll(/(?:^|[\s("'\x60])(?:\.\/)?(scripts\/[\w./-]+\.(?:py|sh|ps1|c?js|mjs|ts|bat))(?=$|[\s)"'\x60])/gim);
  const missing = [...refs].some((m) => !Object.hasOwn(manifest, m[1]!));
  return {
    files: Object.keys(manifest).length,
    dependencies,
    manifest,
    ...(missing ? { reason: "참조한 스크립트 누락 · 원본을 확인하세요." } : {}),
  };
}

export function manual(kind: Kind, name: string, value: string): Definition {
  if (!valid(name) || !value || value.length > 200000) refuse("이름과 정의를 확인하세요.");
  const tool: Tool = { id: hash("manual", kind, name), engine: "pc", origin: "직접 등록", kind, name, digest: hash(value), description: "" };
  if (kind === "skill") {
    if (!path.isAbsolute(value)) refuse("폴더 절대 경로를 입력하세요.");
    skillFolder(name);
    const content = snapshot(value);
    const head = skillHead(Buffer.from(content["SKILL.md"]!, "base64").toString());
    if (head.name && head.name !== name) refuse("SKILL.md 이름을 확인하세요.");
    return { tool: { ...tool, description: summary(head.description ?? ""), digest: hash(content), ...filesOf(content) }, content };
  }
  if (kind === "cli") {
    const location = executable(value);
    if (!location) refuse("이 PC에서 실행 파일을 찾지 못했습니다.");
    return { tool: { ...tool, description: path.basename(location), digest: hash(location) }, location };
  }
  if (kind !== "mcp" || !/^[\w-]{1,40}$/.test(name)) refuse("MCP 별칭을 확인하세요.");
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    refuse("서버 하나의 JSON 설정을 입력하세요.");
  }
  const { server } = serverDefinition(raw);
  if (!server) refuse("인증값과 지원하지 않는 옵션을 제거하고 다시 등록하세요.");
  return { tool: { ...tool, description: JSON.stringify(server), digest: hash(server) }, server };
}

export function discover(env: Environment, engines: Origin[], projects: string[] = [], capture: boolean | Set<string> = false) {
  const found: Definition[] = [],
    warnings = new Set<string>();
  const { home, root } = env;
  for (const engine of new Set(engines)) {
    const profile = engine === "pc" || engine === "relay" ? undefined : env.profile?.(engine);
    const account = profile?.id;
    const warn = (origin: string) => warnings.add(engine + " · " + origin + " 읽기 실패");
    function config(file: string) {
      if (!existsSync(file)) return {};
      try {
        if (link(file) || lstatSync(file).size > 8_388_608) throw Error();
        const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
        return record(file.endsWith(".toml") ? Bun.TOML.parse(text) : JSON.parse(text));
      } catch {
        warn("설정");
        return {};
      }
    }
    function servers(raw: unknown, file: string, origin: string, project?: string, bots?: string[]) {
      for (const [name, data] of Object.entries(record(raw))) {
        if (!valid(name)) continue;
        const { server } = serverDefinition(data);
        const disabled = record(data).enabled === false || record(data).disabled === true;
        found.push({
          server,
          tool: {
            id: hash(engine, account, file, name, project),
            name,
            engine,
            account,
            project,
            origin,
            kind: "mcp",
            bots,
            digest: hash(data),
            disabled,
            description: server ? JSON.stringify(server) : "",
            ...(!server ? { reason: "인증값 또는 지원하지 않는 옵션이 있어 복사할 수 없습니다." } : {}),
          },
        });
      }
    }
    function children(folder: string) {
      try {
        return existsSync(folder)
          ? readdirSync(folder, { withFileTypes: true })
              .filter((d) => d.isDirectory() && !d.name.startsWith("."))
              .map((d) => path.join(folder, d.name))
          : [];
      } catch {
        warn("스킬");
        return [];
      }
    }
    function skills(folder: string, origin: string, project?: string, bots?: Map<string, string[]>, depth = 0) {
      for (const location of children(folder)) {
        const file = path.join(location, "SKILL.md");
        if (!existsSync(file)) {
          if (!bots && depth < 2 && path.basename(location) !== "node_modules") skills(location, origin, project, bots, depth + 1);
          continue;
        }
        try {
          if (link(file) || lstatSync(file).size > 8_388_608) {
            warn(origin);
            continue;
          }
          const text = readFileSync(file, "utf8"),
            head = skillHead(text),
            name = head.name ?? path.basename(location);
          if (!valid(name)) continue;
          let content: Definition["content"], reason: string | undefined;
          if (capture === true || (capture && capture.has(hash(engine, account, file)))) {
            try {
              skillFolder(name);
              content = snapshot(location);
            } catch (error) {
              reason = error instanceof RelayError ? error.message : "스킬 파일을 복사할 수 없습니다.";
            }
          }
          found.push({
            location,
            content,
            tool: {
              id: hash(engine, account, file),
              name,
              engine,
              account,
              project,
              origin,
              kind: "skill",
              reason,
              description: summary(head.description ?? ""),
              digest: hash(content ?? text),
              bots: bots?.get(path.basename(location)),
              ...(content ? filesOf(content) : {}),
            },
          });
        } catch {
          warn(origin);
        }
      }
    }
    if (engine === "relay") {
      skills(skillsRoot(root), "기존 보관함", undefined, new Map(listSkills(root).map((s) => [s.name, s.bots])));
      for (const bot of env.bots) if (bot.mcp) servers(JSON.parse(bot.mcp).mcpServers, bot.id, "기존 봇 설정", undefined, [bot.id]);
      continue;
    }
    if (engine === "pc") {
      for (const name of ["node", "bun", "git", "gh", "playwright", "python", "relay"]) {
        const location = executable(name);
        if (location)
          found.push({
            location,
            tool: {
              id: hash(engine, name),
              engine,
              name,
              kind: "cli",
              origin: "이 PC",
              description: path.basename(location),
              digest: hash(location),
            },
          });
      }
      continue;
    }
    const base =
      engine === "codex"
        ? (profile?.env.CODEX_HOME ?? path.join(home, ".codex"))
        : engine === "claude"
          ? (profile?.env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude"))
          : path.join(home, engine === "grok" ? ".grok" : ".gemini");
    skills(path.join(base, "skills"), "개인");
    if (engine === "codex") {
      skills(path.join(home, ".agents", "skills"), "공용");
      skills(path.join(base, "skills", ".system"), "내장");
      const file = path.join(base, "config.toml");
      const settings = config(file);
      servers(settings.mcp_servers, file, "개인");
      const rules = record(settings.skills).config;
      if (Array.isArray(rules))
        for (const value of rules) {
          const rule = record(value);
          for (const { tool, location } of found) {
            if (tool.engine !== "codex" || !location) continue;
            if (rule.name === tool.name || (typeof rule.path === "string" && !path.relative(rule.path, path.join(location, "SKILL.md"))))
              tool.disabled = rule.enabled === false;
          }
        }
    }
    const claude = profile?.env.CLAUDE_CONFIG_DIR ? path.join(base, ".claude.json") : path.join(home, ".claude.json");
    const settings = engine === "claude" ? config(claude) : {};
    if (engine === "claude") servers(settings.mcpServers, claude, "개인");
    if (engine === "antigravity") {
      skills(path.join(base, "config", "skills"), "개인");
      for (const dir of ["config", "antigravity"]) {
        const file = path.join(base, dir, "mcp_config.json");
        servers(config(file).mcpServers, file, "개인");
      }
      for (const dir of children(path.join(base, "config", "plugins"))) skills(path.join(dir, "skills"), "플러그인 · " + path.basename(dir));
    }
    if (engine === "claude" || engine === "codex") {
      for (const vendor of children(path.join(base, "plugins", "cache")))
        for (const plugin of children(vendor))
          for (const version of children(plugin)) skills(path.join(version, "skills"), "플러그인 · " + path.basename(plugin));
    }
    for (const folder of new Set(projects)) {
      const project = hash(path.resolve(folder));
      skills(path.join(folder, engine === "claude" ? ".claude" : ".agents", "skills"), "프로젝트", project);
      if (engine === "claude") {
        const file = path.join(folder, ".mcp.json");
        servers(config(file).mcpServers, file, "프로젝트", project);
        for (const [key, entry] of Object.entries(record(settings.projects)))
          if (!path.relative(key, folder)) servers(record(entry).mcpServers, claude, "프로젝트 개인", project);
      } else if (engine === "codex") {
        const file = path.join(folder, ".codex", "config.toml");
        servers(config(file).mcp_servers, file, "프로젝트", project);
      }
    }
  }
  return { found, warnings: [...warnings] };
}
