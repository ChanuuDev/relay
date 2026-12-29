import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { NATIVE_BOT_ENGINES, type NativeBotEngine } from "@relay/core";
import { RelayError } from "../../errors";
import { localDirectory } from "../../storage/profile";
import { discover, hash, manual, refuse, type Definition, type Environment, type Kind, type Origin, type Tool } from "./inventory-scan";

export type Rule = { botId: string; tool: Tool; action: "pin" | "exclude"; scope: NativeBotEngine | "all"; required?: boolean };
export type Item = { id: string; versions: Tool[]; archived?: boolean };
export type Catalog = { items: Item[]; rules: Rule[]; groups: { name: string; ids: string[] }[] };
export type Op = {
  op: "import" | "enable" | "disable" | "pin" | "exclude" | "inherit" | "archive" | "restore" | "delete" | "group" | "bundle" | "manual";
  targetId?: string;
  candidateId?: string;
  as?: string;
  itemRef?: string;
  botId?: string;
  scope?: Rule["scope"];
  account?: string;
  engine?: Origin;
  digest?: string;
  required?: boolean;
  name?: string;
  kind?: Kind;
  value?: string;
  ids?: string[];
};
export type Proposal = { id: string; baseRevision: number; at: number; actor: string; approval?: "chat" | "delegated"; lines: string[]; operations: Op[]; outcomes?: string[] };
type Change = Proposal & { revision: number };
type Plan = Proposal & { chatRun?: string; next: Catalog; check: string; sources: string[] };
export const origins: Origin[] = ["codex", "claude", "antigravity", "grok", "pc", "relay"];
const conflict = (): never => {
  throw new RelayError("REVISION_CONFLICT", "그동안 설정이나 원본이 바뀌었습니다. 변경 내용을 다시 확인하세요.", 2, 409);
};
const files = (env: Environment) => path.join(localDirectory(path.dirname(env.root)), "inventory.db");
export const hasCatalog = (env: Environment) => existsSync(files(env));
const brief = ({ id, baseRevision, at, actor, lines, operations }: Plan): Proposal => ({ id, baseRevision, at, actor, lines, operations });
function sourcesFor(env: Environment, ops: Op[], capture: Set<string>) {
  const projects = projectsOf(env);
  const { found } = discover(env, origins, projects, capture);
  const visited = new Set<string>();
  for (const { account, engine } of ops) {
    if (!account || !engine || engine === "pc" || engine === "relay" || !env.profile || !NATIVE_BOT_ENGINES.includes(engine)) continue;
    const key = hash(engine, account);
    if (visited.has(key) || account === env.profile(engine).id) continue;
    visited.add(key);
    const profile = env.profile(engine, account);
    found.push(...discover({ ...env, profile: () => profile }, [engine], projects, capture).found);
  }
  return found;
}
const empty = (): Catalog => ({ items: [], rules: [], groups: [] });
export const projectsOf = (env: Environment) => [...new Set(env.bots.flatMap((bot) => bot.projectPaths))];
const sign = (env: Environment, sources: string[], found: Definition[]) =>
  hash(
    env.bots.map((b) => [b.id, b.updatedAt, b.engine, b.level, b.model, b.mcp, b.projectPaths, b.allowedTools]),
    NATIVE_BOT_ENGINES.map((engine) => env.profile?.(engine).id),
    found.filter((d) => sources.includes(d.tool.id)).map((d) => [d.tool.id, d.tool.digest, d.tool.bots, d.tool.disabled])
  );
export const keyOf = (tool: Tool) => hash(tool.id, tool.digest);
function copyOf(def: Definition, items: Item[]): Definition {
  const { id, engine, origin, project, account, bots: _bots, disabled: _disabled, ...rest } = def.tool;
  if ((rest.kind === "skill" && !def.content) || (rest.kind === "mcp" && !def.server) || (rest.kind === "cli" && !def.location))
    refuse(rest.name + " · " + (rest.reason ?? "복사할 내용이 없습니다."));
  // Older catalogues used the candidate ID as the item ID. Keep their versions and pins together.
  const itemId = items.some(i => i.id === id) ? id : hash("inventory", id);
  const tool: Tool = { ...rest, id: itemId, engine: "relay", origin: "인벤토리", source: { id, engine, origin, account, project } };
  if (tool.kind === "skill") return { tool, content: def.content };
  if (tool.kind === "mcp") return { tool, server: def.server };
  return { tool, location: def.location };
}
function differences(before: Tool | undefined, after: Tool) {
  if (!before) return "";
  if (after.kind !== "skill") return [before.description, after.description].join(" → ");
  const a = before.manifest ?? {},
    b = after.manifest ?? {};
  const changes = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => a[f] !== b[f]);
  if (!changes.length) return "";
  return (
    "파일 변경 " +
    changes.length +
    "개 · " +
    changes
      .slice(0, 8)
      .map((f) => (a[f] ? (b[f] ? "수정 " : "삭제 ") : "추가 ") + f)
      .join(", ")
  );
}
export function catalog<T>(env: Environment, action: (store: Inventory) => T): T {
  mkdirSync(path.dirname(files(env)), { recursive: true });
  const db = new Database(files(env), { create: true, strict: true });
  try {
    db.exec(
      "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS log(rev INTEGER PRIMARY KEY, id TEXT UNIQUE, data TEXT, result TEXT); CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY, data TEXT); CREATE TABLE IF NOT EXISTS payloads(id TEXT PRIMARY KEY, data TEXT)"
    );
    return action(new Inventory(db, env));
  } finally {
    db.close();
  }
}

class Inventory {
  constructor(
    private db: Database,
    private env: Environment
  ) {}
  current() {
    const row = this.db.query<{ rev: number; data: string }, []>("SELECT rev,data FROM log ORDER BY rev DESC LIMIT 1").get();
    return { revision: row?.rev ?? 0, state: row ? (JSON.parse(row.data) as Catalog) : empty() };
  }
  definition(tool: Tool): Definition {
    const row = this.db.query<{ data: string }, [string]>("SELECT data FROM payloads WHERE id=?").get(keyOf(tool));
    if (!row) refuse("저장한 도구 사본을 찾지 못했습니다.");
    return JSON.parse(row.data);
  }
  list() {
    const history = this.db
      .query<{ result: string }, []>("SELECT result FROM log ORDER BY rev DESC LIMIT 25")
      .all()
      .map((row) => JSON.parse(row.result) as Change);
    const pending = this.db
      .query<{ data: string }, []>("SELECT data FROM plans WHERE json_extract(data, '$.chatRun') IS NULL ORDER BY rowid DESC LIMIT 20")
      .all()
      .map((row) => brief(JSON.parse(row.data)));
    return { ...this.current(), pending, history };
  }
  proposed(id: string): Catalog {
    const row = this.db.query<{ data: string }, [string]>("SELECT data FROM plans WHERE id=?").get(id);
    return row ? (JSON.parse(row.data) as Plan).next : conflict();
  }
  private storeCopies(payloads: Definition[]) {
    for (const def of payloads) this.db.query("INSERT OR IGNORE INTO payloads VALUES (?,?)").run(keyOf(def.tool), JSON.stringify(def));
  }
  private append(change: Proposal, next: Catalog): Change {
    const result = { ...change, revision: change.baseRevision + 1 };
    this.db.query("INSERT INTO log VALUES (?,?,?,?)").run(result.revision, change.id, JSON.stringify(next), JSON.stringify(result));
    return result;
  }
  private save(plan: Omit<Plan, "id" | "at">, payloads: Definition[]) {
    const data: Plan = { ...plan, at: Date.now(), id: hash(plan, Date.now()) };
    this.db.transaction(() => {
      this.storeCopies(payloads);
      this.db.query("INSERT INTO plans VALUES (?,?)").run(data.id, JSON.stringify(data));
    })();
    return brief(data);
  }
  chatPlan(id: string, run: string, bot: string) {
    const row = this.db.query<{ data: string }, [string]>("SELECT data FROM plans WHERE id=?").get(id);
    if (!row) return conflict();
    const plan: Plan = JSON.parse(row.data);
    if (plan.chatRun !== run || plan.actor !== "bot:" + bot || plan.baseRevision !== this.current().revision) return conflict();
    const op = plan.operations[0];
    const name = plan.operations.length === 1 && op?.op === "import"
      ? plan.next.items.find(i => i.id === op.targetId)?.versions.find(v => v.digest === op.digest)?.name
      : undefined;
    return { lines: plan.lines, name };
  }
  private changes(baseRevision: number, ops: Op[], actor: string, installed?: Definition, chatRun?: string) {
    const { revision, state: next } = this.current();
    if (baseRevision !== revision) conflict();
    if (!Array.isArray(ops) || !ops.length || ops.length > 300) refuse("변경 항목을 1~300개 선택하세요.");
    if (ops.some((o) => !o || typeof o !== "object" || (o.account !== undefined && typeof o.account !== "string")))
      refuse("변경 내용을 확인하세요.");
    if (chatRun && ops.some(o => o.account !== undefined || !["manual", "import", "enable", "disable", "pin", "exclude", "inherit", "bundle"].includes(o.op)))
      refuse("채팅에서는 등록과 배정만 요청할 수 있습니다.");
    const capture = new Set(ops.filter(o => o.op === "import" || o.op === "exclude").map(o => o.targetId ?? o.candidateId ?? ""));
    const found = capture.size ? sourcesFor(this.env, ops, capture) : [];
    const lines: string[] = [],
      sources: string[] = [],
      operations: Op[] = [],
      payloads: Definition[] = [];
    const aliases = new Map<string, string>(),
      edited = new Set<string>();
    const apply = (op: Op, bulk = false) => {
      const ref = op.targetId ?? op.candidateId ?? op.itemRef;
      // A legacy "exclude" can target the engine's original even after a copy was imported.
      const lookupCopy = op.op === "pin" || op.op === "enable" || op.op === "disable";
      const id = op.op === "import" || !ref ? ref : aliases.get(ref) ??
        (lookupCopy ? next.items.find(i => i.versions.at(-1)?.source?.id === ref)?.id : undefined) ?? ref;
      const item = next.items.find((i) => i.id === id);
      if (op.op === "group" || op.op === "bundle") {
        if (!op.name || !/^[\p{L}\d _-]{1,48}$/u.test(op.name)) refuse("묶음 이름을 확인하세요.");
        const group = next.groups.find((g) => g.name === op.name);
        if (op.op === "bundle") {
          if (!group) refuse("묶음을 찾지 못했습니다.");
          for (const targetId of group.ids) apply({ op: "pin", botId: op.botId, targetId, scope: op.scope }, true);
        } else {
          const ids = Array.isArray(op.ids) ? op.ids.map(x => aliases.get(x) ?? x) : [];
          if (!ids.length || ids.some((x) => !next.items.some((i) => i.id === x && !i.archived)))
            refuse("보관 중인 항목을 골라 주세요.");
          next.groups = [...next.groups.filter((g) => g !== group), { name: op.name, ids: [...new Set(ids)] }];
          lines.push("묶음 저장 · " + op.name + " · " + ids.length + "개");
          operations.push({ op: op.op, name: op.name, ids });
        }
        return;
      }
      if (op.op === "import" || op.op === "manual") {
        if (op.op === "manual" && actor !== "owner" && !chatRun && !installed) refuse("직접 등록은 사용자만 할 수 있습니다.");
        const input = op.op === "manual" ? installed ?? manual(op.kind!, op.name!, op.value!) : found.find((d) => d.tool.id === id);
        if (!input) refuse("출처를 다시 확인하세요.");
        const source = input.tool;
        if (
          actor !== "owner" &&
          source.project &&
          !this.env.bots.find((b) => b.id === actor.replace(/^bot:/, ""))?.projectPaths.some((p) => hash(path.resolve(p)) === source.project)
        )
          refuse("이 봇이 읽을 수 있는 프로젝트만 가져올 수 있습니다.");
        if (op.digest && op.digest !== source.digest) conflict();
        const def = op.op === "import" ? copyOf(input, next.items) : input;
        const t = def.tool;
        if (op.op === "import") {
          sources.push(source.id);
          aliases.set(source.id, t.id);
        }
        if (op.as) aliases.set(op.as, t.id);
        const existing = next.items.find((i) => i.id === t.id);
        if (existing?.archived) refuse("먼저 보관을 재개하세요.");
        const same = existing?.versions.find((x) => x.digest === t.digest);
        const previous = existing?.versions.at(-1);
        const collision = next.items.find((i) => i.id !== t.id && i.versions.some((x) => x.kind === t.kind && x.name === t.name));
        if (!same) {
          if (existing) existing.versions.push(t);
          else next.items.push({ id: t.id, versions: [t] });
          payloads.push(def);
        }
        lines.push(
          [
            same ? "변경 없음" : existing ? "새 버전" : collision ? "동명 별도 보관" : "보관",
            source.engine,
            source.origin,
            t.name,
            t.kind,
            t.digest.slice(0, 8),
            t.description,
            t.reason,
            same ? "" : differences(previous, t),
            t.dependencies?.length ? "스크립트 " + t.dependencies.length + "개" : "",
          ]
            .filter(Boolean)
            .join(" · ")
        );
        operations.push({ op: "import", targetId: t.id, candidateId: source.id, digest: t.digest, ...(op.account ? { account: source.account, engine: source.engine } : {}) });
        return;
      }
      if (op.op === "archive" || op.op === "restore" || op.op === "delete") {
        if (!item) refuse("보관 항목이 없습니다.");
        if (op.op === "delete") {
          if (next.rules.some((r) => r.tool.id === id)) refuse("봇 규칙을 먼저 해제하세요.");
          for (const group of next.groups.filter(g=>g.ids.includes(item.id))) {
            group.ids = group.ids.filter(x=>x!==item.id);
            lines.push("묶음에서 제거 · " + group.name);
          }
          next.groups=next.groups.filter(g=>g.ids.length);
          next.items.splice(next.items.indexOf(item), 1);
        } else item.archived = op.op === "archive";
        lines.push({ archive: "보관 중지", restore: "보관 재개", delete: "삭제" }[op.op] + " · " + item.versions[0]!.name);
        operations.push({ op: op.op, targetId: id });
        return;
      }
      const bot = this.env.bots.find((b) => b.id === op.botId) ??
        (actor === "owner" && op.op === "inherit" && op.botId ? { id: op.botId, name: "삭제된 봇" } : undefined);
      if (op.op === "enable" || op.op === "disable") {
        if (!bot || !item) refuse("봇과 인벤토리 도구를 확인하세요.");
        const tool = op.digest ? item.versions.find(v => v.digest === op.digest) : item.versions.at(-1);
        if (!tool) refuse("저장된 버전을 확인하세요.");
        const on = op.op === "enable";
        if (on && item.archived) refuse("먼저 보관을 재개하세요.");
        if (on && tool.reason) refuse(tool.reason);
        const old = next.rules.filter(r => r.botId === bot.id && r.tool.id === item.id);
        next.rules = next.rules.filter(r => !old.includes(r));
        if (on) {
          if (next.rules.some(r => r.botId === bot.id && r.action === "pin" && r.tool.kind === tool.kind && r.tool.name.toLowerCase() === tool.name.toLowerCase()))
            refuse("이 봇에서 같은 이름으로 켜 둔 다른 사본을 먼저 끄세요.");
          next.rules.push({ botId: bot.id, scope: "all", tool, action: "pin" });
        }
        lines.push([bot.name, tool.name, tool.kind, on ? "켜기" : "끄기", tool.digest.slice(0, 8), on && tool.kind === "mcp" ? tool.description : ""].filter(Boolean).join(" · "));
        operations.push({ op: op.op, targetId: tool.id, botId: bot.id, digest: tool.digest });
        return;
      }
      if (!bot || !id || !["pin", "exclude", "inherit"].includes(op.op)) refuse("대상 봇과 동작을 확인하세요.");
      const scope = op.scope ?? "all";
      if (scope !== "all" && !NATIVE_BOT_ENGINES.includes(scope)) refuse("에이전트를 확인하세요.");
      const matches = (r: Rule) => r.tool.id === id && r.botId === bot.id;
      const old = next.rules.find((r) => matches(r) && r.scope === scope);
      const from = found.find((d) => d.tool.id === id)?.tool;
      const version = op.digest ? item?.versions.find((v) => v.digest === op.digest) : item?.versions.at(-1);
      const tool = op.op === "inherit" ? old?.tool : op.op === "pin" ? version : (old?.tool ?? from ?? version);
      if (!tool || (op.op === "pin" && item?.archived)) refuse("도구와 선택한 버전을 확인하세요.");
      if (bulk && next.rules.some((r) => matches(r) && r.action === "exclude")) {
        lines.push("제외 유지 · " + tool.name);
        return;
      }
      const key = hash(bot.id, id, scope);
      if (edited.has(key)) refuse("같은 범위에 규칙을 하나만 선택하세요.");
      edited.add(key);
      if (from && !item) sources.push(id);
      if (old) next.rules.splice(next.rules.indexOf(old), 1);
      if (op.op !== "inherit") next.rules.push({ botId: bot.id, scope, tool, action: op.op as Rule["action"], required: op.required === true });
      const unchanged = old?.action === op.op && old.tool.digest === tool.digest && !!old.required === !!op.required;
      const label = unchanged
        ? "변경 없음"
        : op.op === "pin"
          ? "배정"
          : op.op === "exclude"
            ? "제외"
            : from
              ? "기본 따르기 · 기본 도구는 계속 사용"
              : "해제";
      lines.push(
        [
          label,
          bot.name,
          scope,
          tool.engine,
          tool.kind,
          tool.name,
          tool.digest.slice(0, 8),
          tool.reason,
          op.op === "pin" && tool.kind === "mcp" ? "다음 실행에 연결 · " + tool.description : "",
        ]
          .filter(Boolean)
          .join(" · ")
      );
      operations.push({ op: op.op, targetId: id, botId: bot.id, scope, digest: tool.digest, required: op.required === true });
    };
    for (const op of ops) apply(op);
    return { next, lines, operations, sources, found, payloads };
  }
  plan(baseRevision: number, ops: Op[], actor = "owner", installed?: Definition, chatRun?: string) {
    const { next, lines, operations, sources, found, payloads } = this.changes(baseRevision, ops, actor, installed, chatRun);
    return this.save({ baseRevision, next, lines, operations, actor, ...(chatRun ? { chatRun } : {}), sources, check: sign(this.env, sources, found) }, payloads);
  }
  /** Capture once before taking the write lock. Direct owner actions never enter the review queue. */
  commit(baseRevision: number, ops: Op[]) {
    const { next, lines, operations, payloads } = this.changes(baseRevision, ops, "owner");
    return this.db.transaction(() => {
      if (this.current().revision !== baseRevision) conflict();
      this.storeCopies(payloads);
      const at = Date.now();
      return this.append({ id: hash(baseRevision, operations, at), baseRevision, at, actor: "owner", lines, operations }, next);
    }).immediate();
  }
  rollback(id: string) {
    const { revision } = this.current();
    const latest = this.list().history[0];
    if (!latest || latest.id !== id) return conflict();
    const row = this.db.query<{ data: string }, [number]>("SELECT data FROM log WHERE rev=?").get(revision - 1);
    const next = row ? (JSON.parse(row.data) as Catalog) : empty();
    const found: Definition[] = [];
    return this.save(
      {
        baseRevision: revision,
        next,
        lines: ["다음 변경 전체 되돌리기", ...latest.lines],
        operations: [],
        actor: "owner",
        sources: [],
        check: sign(this.env, [], found),
      },
      []
    );
  }
  cancel(id: string) {
    this.db.query("DELETE FROM plans WHERE id=?").run(id);
  }
  apply(id: string, actor = "owner", approval?: "chat" | "delegated", chatRun?: string): Change {
    if (actor !== "owner") throw new RelayError("FORBIDDEN", "사용자 검토가 필요합니다.", 2, 403);
    const previous = this.db.query<{ result: string }, [string]>("SELECT result FROM log WHERE id=?").get(id);
    if (previous) return JSON.parse(previous.result);
    const row = this.db.query<{ data: string }, [string]>("SELECT data FROM plans WHERE id=?").get(id);
    if (!row) return conflict();
    const plan: Plan = JSON.parse(row.data);
    if (plan.chatRun !== chatRun || (plan.chatRun && !approval)) refuse("이 채팅에서 등록 여부를 결정하세요.");
    const found = plan.sources.length ? sourcesFor(this.env, plan.operations, new Set(plan.sources)) : [];
    if (sign(this.env, plan.sources, found) !== plan.check) conflict();
    return this.db.transaction(() => {
      if (this.db.query("DELETE FROM plans WHERE id=?").run(id).changes !== 1 || this.current().revision !== plan.baseRevision) conflict();
      return this.append({ ...brief(plan), ...(approval ? { approval } : {}) }, plan.next);
    })();
  }
}

export function inventoryStamp(root: string, botId: string) {
  const env = { root, home: "", bots: [] };
  if (!hasCatalog(env)) return "";
  const rules = catalog(env, (db) => db.current().state.rules.filter((r) => r.botId === botId));
  return rules.length ? hash(rules) : "";
}
