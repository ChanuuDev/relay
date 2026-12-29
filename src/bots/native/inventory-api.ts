import { NATIVE_BOT_ENGINES } from "@relay/core";
import path from "node:path";
import { RelayError } from "../../errors";
import type { NativeBots } from "./index";
import { catalog, origins, projectsOf, type Op } from "./inventory";
import { inventoryRun, previewFor } from "./inventory-run";
import { discover, hash, refuse, type Origin } from "./inventory-scan";

export type InventoryRequest = {
  action: string;
  engine?: Origin;
  botId?: string;
  project?: string;
  copiesOnly?: boolean;
  baseRevision?: number;
  operations?: Op[];
  id?: string;
  account?: string;
};
export function inventoryAction(ctx: NativeBots, input: InventoryRequest, actor = "owner") {
  const env = ctx.adapter.inventoryEnvironment();
  const { action, engine, id, botId } = input;
  const projects = projectsOf(env).map((folder) => ({ folder, id: hash(path.resolve(folder)) }));
  const owner = actor === "owner";
  if (!owner && input.operations?.some((o) => !["enable", "disable", "pin", "exclude", "import", "inherit", "bundle"].includes(o.op)))
    refuse("봇은 가져오기와 배정 변경만 제안할 수 있습니다.");
  if (engine && !origins.includes(engine)) refuse("출처를 확인하세요.");
  if (!owner && !["list", "scan", "effective", "plan"].includes(action))
    throw new RelayError("FORBIDDEN", "봇은 인벤토리 설정을 직접 바꿀 수 없습니다.", 2, 403);
  const project = projects.find((p) => p.id === input.project)?.folder;
  if (input.project && (!project || (!owner && !env.bots.find((b) => b.id === actor.replace(/^bot:/, ""))?.projectPaths.includes(project))))
    refuse("프로젝트 범위를 확인하세요.");
  if (action === "scan") {
    if (!engine) refuse("가져올 출처를 선택하세요.");
    if (input.account && engine !== "relay" && engine !== "pc") {
      const selected = ctx.accounts.view(engine).accounts.find((a) => a.id === input.account);
      if (!owner || !selected) refuse("계정을 확인하세요.");
      env.profile = (e) => ctx.accounts.inventoryProfile(e, selected.id);
    }
    const { found, warnings } = discover(env, [engine], project ? [project] : [], true);
    const candidates = found.map((d) => d.tool);
    const account = engine === "pc" || engine === "relay" ? undefined : env.profile?.(engine).id;
    const missing = catalog(env, (db) =>
      db.current().state.items.flatMap((item) => {
        const t = item.versions.at(-1)!;
        const source = t.source ?? t;
        if (
          item.archived ||
          source.engine !== engine ||
          source.account !== account ||
          t.origin === "직접 등록" ||
          (source.project && source.project !== input.project) ||
          candidates.some((c) => c.id === source.id)
        )
          return [];
        return [t.name + (warnings.length ? " · 출처 확인 불가" : " · 현재 출처에 없음")];
      })
    );
    const accounts = owner && engine !== "pc" && engine !== "relay"
      ? ctx.accounts.view(engine).accounts.map(({ id, label }) => ({ id, label })) : [];
    return { candidates, warnings, missing, accounts, scanId: hash(candidates), at: Date.now() };
  }
  if (action === "effective") {
    const bot = env.bots.find((b) => b.id === botId);
    if (!bot || engine === "pc" || engine === "relay") refuse("봇과 에이전트를 확인하세요.");
    if (project) env.cwd = project;
    if (input.copiesOnly && !engine) return inventoryRun(env, bot).effective;
    return previewFor(env, bot, engine);
  }
  return catalog(env, (db) => {
    if (action === "list") {
      const { found, warnings } = input.copiesOnly ? { found: [], warnings: [] } : discover(env, ["relay"]);
      const list = db.list();
      return {
        ...list,
        device: env.device,
        deviceKey: hash(env.root, env.device),
        ...(!owner ? { history: [], pending: [] } : {}),
        legacy: found.map((d) => d.tool),
        warnings,
        bots: env.bots.map(({ id, name, engine }) => ({ id, name, engine })),
        projects: projects
          .filter((p) => owner || env.bots.find((b) => b.id === actor.replace(/^bot:/, ""))?.projectPaths.includes(p.folder))
          .map((p) => ({ id: p.id, name: p.folder.split(/[\\/]/).pop() })),
        accounts: owner && !input.copiesOnly
          ? NATIVE_BOT_ENGINES.map((e) => ({
              engine: e,
              active: ctx.accounts.selectedId(e),
              choices: ctx.accounts.view(e).accounts.map(({ id, label }) => ({ id, label })),
            }))
          : [],
      };
    }
    if (action === "save") return db.commit(input.baseRevision!, input.operations!);
    if (action === "plan") {
      if (!owner && input.operations?.some((o) => o.account)) refuse("봇은 활성 계정만 사용할 수 있습니다.");
      const p = db.plan(input.baseRevision!, input.operations!, actor);
      const next = db.proposed(p.id);
      const targets = new Set(p.operations.map((o) => o.botId));
      p.outcomes = env.bots
        .filter((b) => targets.has(b.id))
        .flatMap((b) => {
          const { rows } = inventoryRun(env, b, true, next).effective;
          return rows
            .filter((r) => p.operations.some((o) => o.botId === b.id && o.targetId === r.tool.id))
            .map((r) => [b.name, b.engine, b.level, r.tool.name, r.status, r.reason].filter(Boolean).join(" · "));
        });
      return p;
    }
    if (!id || !/^[a-f0-9]{64}$/.test(id)) refuse("변경 ID를 확인하세요.");
    if (action === "apply") return db.apply(id, actor);
    if (action === "rollback") return db.rollback(id);
    if (action === "cancel") {
      db.cancel(id);
      return { removed: true };
    }
    return refuse("Inventory 동작을 확인하세요.");
  });
}
