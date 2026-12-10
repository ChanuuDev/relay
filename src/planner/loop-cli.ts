import type { Command } from "commander";
import { LOOP_STAGE_LABELS, loopState, parseTaskBatch, parseTaskPlan, planTasks, resolveBlueprint, startedBy, stepTask, TASK_PROVIDERS, type Blueprint, type LoopState, type Task, type TaskActor } from "@relay/core";
import { loadConfig, type Config } from "../config";
import { invalid, RelayError } from "../errors";
import { loadBlueprints } from "../blueprint/blueprint-cli";
import { withIndex } from "../notes/embed-cli";
import { putNote } from "../notes/memo-write";
import { actorOf, known, label, noteId, noteTitles, print, providerOf, readText, showText, withActor, withTasks, type Tools } from "./task-cli";

// `relay loop`: 설계 메모 → Task 등록 → 하나씩 진행 → 마무리를 한 흐름으로 잇는다. 에이전트는 `start` 한 번, 그 뒤 Task를 끝낼 때마다 `next`를 부른다.
// 단계를 따로 저장하지 않고 묶음(같은 설계 메모나 블루프린트에서 나온 Task)의 상태에서 계산하므로 `relay task`·화면에서 옮긴 것도 그대로 따라간다.

type Options = { design?: string; blueprint?: string; sessionId?: string; sessionProvider?: string };
type Bundle = { design: string | null; blueprint: string | null };
type Extra = { lines?: string[]; data?: Record<string, unknown> };

const withBundle = (command: Command) => withActor(command
  .option("--design <id>", "설계 메모 ID (한 업무 묶음의 열쇠)")
  .option("--blueprint <id>", "출처 블루프린트 ID·슬러그"));
/** 윗 명령(relay loop)과 하위 명령이 같은 이름의 옵션을 가지면 commander가 윗 명령 쪽으로 읽기도 한다. 합쳐서 읽는다. */
const merged = <T extends object>(own: T, c: Command): T & Options => ({ ...(c.optsWithGlobals() as Options), ...own });

const members = (all: Task[], bundle: Bundle) => all.filter((task) => (bundle.design ? task.design === bundle.design : bundle.blueprint !== null && task.blueprint === bundle.blueprint));
const refOf = (bundle: Bundle) => (bundle.design ? `--design ${bundle.design.slice(0, 8)}` : `--blueprint ${bundle.blueprint}`);
const merge = (all: Task[], changed: Task[]) => { const byId = new Map(changed.map((item) => [item.id, item])); return [...all.map((item) => byId.get(item.id) ?? item), ...changed.filter((item) => !all.some((old) => old.id === item.id))]; };

/** 이 명령이 다룰 묶음. --design·--blueprint가 없으면 지금 세션이 시작한 진행 중 Task의 묶음을 쓴다. 그것도 없으면 null이다. */
async function findBundle(tools: Tools, config: Config, o: Options, all: Task[], actor: TaskActor): Promise<Bundle | null> {
  let design: string | null = null, blueprint: string | null = null;
  if (o.design !== undefined) {
    design = known(all.map((task) => task.design), o.design);
    if (!all.some((task) => task.design === design)) design = noteId(await tools.memoIndex(config), o.design, "--design");
  }
  if (o.blueprint !== undefined) {
    blueprint = known(all.map((task) => task.blueprint), o.blueprint);
    if (!all.some((task) => task.blueprint === blueprint)) blueprint = resolveBlueprint((await loadBlueprints(config)).items, o.blueprint).id;
  }
  if (design || blueprint) return { design, blueprint: blueprint ?? all.find((task) => task.design === design && task.blueprint)?.blueprint ?? null };
  const mine = actor.sessionId ? all.filter((task) => (task.design || task.blueprint) && startedBy(task)?.sessionId === actor.sessionId).sort((a, b) => b.updatedAt - a.updatedAt)[0] : undefined;
  return mine ? { design: mine.design, blueprint: mine.blueprint } : null;
}
const START_HINT = "relay loop start --design-file <설계.md> --plan <plan.json>";
/** 끝나지 않은 Task가 있는 설계 묶음들: 묶음을 정하지 않고 불렀을 때 고를 수 있게 보인다. */
async function openBundles(tools: Tools, config: Config, all: Task[]) {
  const ids = [...new Set(all.filter((task) => task.design && task.status !== "done").map((task) => task.design!))];
  const titles = await noteTitles(tools, config, ids);
  const items = ids.map((id) => ({ design: id, title: titles.get(id) ?? "메모", progress: loopState(all.filter((task) => task.design === id)).progress }));
  return { items, lines: items.map((item) => `- ${item.title} · 완료 ${item.progress.done}/${item.progress.total} · relay loop next --design ${item.design.slice(0, 8)}`) };
}
async function bundleOf(tools: Tools, config: Config, o: Options, all: Task[], actor: TaskActor): Promise<Bundle> {
  const found = await findBundle(tools, config, o, all, actor);
  if (found) return found;
  const open = await openBundles(tools, config, all);
  return invalid(["어느 묶음인지 알 수 없습니다. --design <설계 메모 ID>나 --blueprint <ID>를 붙이세요.",
    ...(open.lines.length ? ["끝나지 않은 묶음:", ...open.lines] : [`끝나지 않은 묶음이 없습니다. 새로 시작하려면 ${START_HINT}`])].join("\n"));
}

const lastResult = (task: Task) => [...task.log].reverse().find((entry) => (entry.kind === "done" || entry.kind === "review") && entry.text)?.text.replace(/\s*\n\s*/g, " ") ?? "";

/** 지금 단계를 글과 JSON으로 알린다. 글의 마지막 줄은 언제나 다음에 부를 명령이다. */
async function report(c: Command, tools: Tools, config: Config, bundle: Bundle, all: Task[], actor: TaskActor, extra: Extra = {}): Promise<void> {
  const tasks = members(all, bundle);
  const state: LoopState = loopState(tasks, actor);
  const ref = refOf(bundle);
  const { progress, current, upcoming } = state;
  const titles = await noteTitles(tools, config, [...new Set([...(bundle.design ? [bundle.design] : []), ...(current ? [...current.notes, ...(current.design ? [current.design] : [])] : [])])]);
  const head = `Relay loop · ${LOOP_STAGE_LABELS[state.stage]}${progress.total ? ` · 완료 ${progress.done}/${progress.total}${progress.review ? ` · 검토 ${progress.review}` : ""}` : ""}`
    + `${bundle.design ? ` · 설계 ${bundle.design.slice(0, 8)}` : ""}${bundle.blueprint ? ` · 블루프린트 ${bundle.blueprint.slice(0, 8)}` : ""}`;
  const lines = [head, ...(extra.lines?.length ? ["", ...extra.lines] : [])];
  let command: string | null;
  if (state.stage === "plan") {
    command = `relay loop start ${bundle.design ? `--design ${bundle.design.slice(0, 8)}` : "--design-file <설계.md>"}${bundle.blueprint ? ` --blueprint ${bundle.blueprint}` : ""} --plan <plan.json>`;
    lines.push("", "이 묶음에 등록된 Task가 없습니다. 어떻게 할지 설계를 Markdown 파일로, Task 분해를 JSON 파일로 쓴 뒤 한 번에 등록합니다.",
      "plan.json: { \"project\": \"<프로젝트>\", \"tasks\": [{ \"title\": \"<끝났을 때의 결과>\", \"memo\": \"<내용과 완료 조건>\" }] }", "", `다음: ${command}`);
  } else if (current) {
    command = `relay loop next ${ref} --result "<한 일과 확인한 방법>"`;
    const owner = startedBy(current);
    lines.push("", `## 지금 Task (${progress.done + progress.review + 1}/${progress.total})`, "",
      showText(current, titles, `중간 기록: relay task note ${current.id.slice(0, 8)} "<결정·막힌 점>"`),
      ...(state.foreign ? ["", `주의: 이 Task는 다른 세션(${owner?.provider ?? "세션"} ${owner?.sessionId?.slice(0, 8)})이 시작했습니다. 그 세션이 일하는 중이면 끝내지 않습니다. 이어받았으면 --take를 붙입니다.`] : []),
      "", `다음: 이 Task를 끝내고 확인했으면 ${command} (사람의 확인이 필요하면 --review를 붙임). 「모든 Task 완료」가 나올 때까지 되풀이합니다.`);
  } else if (upcoming) {
    command = `relay loop next ${ref}`;
    lines.push("", `진행 중인 Task가 없습니다. 다음 할 일: ${label(upcoming)} · ID: ${upcoming.id.slice(0, 8)}`, "", `다음: ${command} (다음 Task를 시작해 보입니다)`);
  } else if (state.stage === "review") {
    command = `relay loop next ${ref}`;
    lines.push("", `할 일은 모두 마쳤고, 검토 칸의 ${progress.review}개가 사람의 확인을 기다립니다.`, ...tasks.filter((task) => task.status === "review").map((task) => `- ${label(task)} · ID: ${task.id.slice(0, 8)}${lastResult(task) ? ` — ${lastResult(task)}` : ""}`),
      "", `다음: 사용자에게 검토를 요청합니다. 사람이 완료 칸으로 옮긴 뒤 ${command}로 마무리합니다.`);
  } else {
    command = null;
    lines.push("", `모든 Task 완료 · ${progress.done}/${progress.total}`, ...tasks.filter((task) => task.status === "done").sort((a, b) => (a.completedAt ?? 0) - (b.completedAt ?? 0))
      .map((task) => `- ${label(task)}${lastResult(task) ? ` — ${lastResult(task)}` : ""}`),
      "", `다음: loop가 끝났습니다.${bundle.design ? ` 세션 요약(relay update --summary)에 설계 메모 ID ${bundle.design.slice(0, 8)}를 적습니다.` : ""}${bundle.blueprint ? " 블루프린트 전달로 받은 일이면 relay inbox reply <deliveryId> --stdin으로 결과를 회신합니다." : ""}`);
  }
  print(c, tools, { schemaVersion: 1, stage: state.stage, design: bundle.design, blueprint: bundle.blueprint, progress, current, upcoming, foreign: state.foreign, command, ...extra.data }, lines.join("\n"));
}

/** 설계 메모의 상태가 초안이면 채택으로 바꾼다. 다른 상태(이미 채택·대체됨)나 문서 정보가 없는 메모는 건드리지 않는다. */
async function adopt(config: Config, design: string): Promise<boolean> {
  try {
    return await withIndex(config, async (api) => {
      const meta = (await api.metaList()).items.find((item) => item.noteId === design);
      if (meta?.docStatus !== "draft") return false;
      await api.setMeta({ noteId: design, docStatus: "adopted" });
      return true;
    });
  } catch { return false; }
}

export function loopCommands(program: Command, tools: Tools) {
  const loop = withBundle(program.command("loop").description("한 흐름으로 끝까지: 설계 메모 → Task 등록 → 하나씩 진행 → 마무리. start 한 번, 그 뒤 Task를 끝낼 때마다 next (relay-task 스킬 참고)"))
    .action((o: Options, c: Command) => status(o, c));

  async function status(own: Options, c: Command) {
    const o = merged(own, c);
    const config = loadConfig(c.optsWithGlobals().dataDir);
    const actor = actorOf(o);
    const all = (await withTasks(config, false, (access) => access.tasks())).items;
    const bundle = await findBundle(tools, config, o, all, actor);
    if (bundle) return report(c, tools, config, bundle, all, actor);
    // 묶음을 정하지 않았고 이 세션이 하던 일도 없다: 이어 갈 수 있는 묶음과 새로 시작하는 법을 보인다.
    const open = await openBundles(tools, config, all);
    print(c, tools, { schemaVersion: 1, stage: null, bundles: open.items, command: START_HINT }, ["Relay loop · 이 세션이 진행 중인 묶음이 없습니다.",
      ...(open.lines.length ? ["", "끝나지 않은 묶음(이어서 하려면 그 줄의 명령):", ...open.lines] : []),
      "", "새 일은 설계를 Markdown 파일로, Task 분해를 JSON 파일로 쓴 뒤 한 번에 등록합니다.",
      "plan.json: { \"project\": \"<프로젝트>\", \"tasks\": [{ \"title\": \"<끝났을 때의 결과>\", \"memo\": \"<내용과 완료 조건>\" }] }", "", `다음: ${START_HINT}`].join("\n"));
  }
  withBundle(loop.command("status").description("지금 단계와 다음에 부를 명령 (아무것도 바꾸지 않음)")).action((o: Options, c: Command) => status(o, c));

  /** 진행 중 Task를 끝내고(결과가 있을 때만) 다음 할 일을 시작한다. 남은 일이 없으면 설계 메모를 채택으로 바꾼다. */
  async function advance(c: Command, config: Config, bundle: Bundle, actor: TaskActor, o: { result?: string; review?: boolean; take?: boolean }, extra: Extra = {}) {
    const closing = o.result !== undefined || o.review === true;
    const result = o.result?.trim();
    if (o.result !== undefined && !result) invalid("--result가 비어 있습니다. 무엇을 했고 어떻게 확인했는지 적습니다.");
    if (closing && !o.review && !result) invalid("완료하려면 --result \"<한 일과 확인한 방법>\"을 적습니다.");
    const done = await withTasks(config, true, async (access) => {
      let all = (await access.tasks()).items;
      const before = loopState(members(all, bundle), actor);
      const lines: string[] = [];
      let touched: Task[] = [];
      const apply = (changed: Task[]) => { touched = merge(touched, changed); all = merge(all, changed); };
      if (closing) {
        if (!before.current) invalid("진행 중인 Task가 없어 결과를 남길 곳이 없습니다. 결과 없이 relay loop next를 불러 다음 Task를 시작합니다.");
        if (before.foreign && !o.take) {
          const owner = startedBy(before.current!);
          throw new RelayError("CONFLICT", `진행 중인 Task 「${label(before.current!)}」는 다른 세션(${owner?.provider ?? "세션"} ${owner?.sessionId?.slice(0, 8)})이 시작했습니다. 그 세션의 일이면 끝내지 않습니다. 이어받았으면 --take를 붙입니다.`, 2, 409);
        }
        apply(stepTask(all, before.current!.id, { kind: o.review ? "review" : "done", ...(result ? { text: result } : {}), actor }));
        lines.push(`[${o.review ? "검토" : "완료"}] ${label(before.current!)} · ID: ${before.current!.id.slice(0, 8)}`);
      }
      // 끝냈거나 진행 중이 없으면 다음 할 일을 시작한다. 진행 중이 있는데 결과를 주지 않았으면 아무것도 바꾸지 않고 그 Task를 다시 보인다.
      const middle = loopState(members(all, bundle), actor);
      if (!middle.current && middle.upcoming) { apply(stepTask(all, middle.upcoming.id, { kind: "start", actor })); lines.push(`[시작] ${label(middle.upcoming)} · ID: ${middle.upcoming.id.slice(0, 8)}`); }
      if (touched.length) await access.apply(parseTaskBatch({ upserts: touched, deletes: [] }));
      return { all, lines, changed: touched.length > 0 };
    });
    const stage = loopState(members(done.all, bundle), actor).stage;
    const adopted = stage === "done" && bundle.design ? await adopt(config, bundle.design) : false;
    await report(c, tools, config, bundle, done.all, actor, { lines: [...(extra.lines ?? []), ...done.lines, ...(adopted ? [`설계 메모를 채택(adopted)으로 바꿨습니다 · 메모 ID: ${bundle.design}`] : [])],
      data: { ...extra.data, changed: done.changed || Boolean(extra.data?.changed), adopted } });
  }

  withBundle(loop.command("next").description("진행 중 Task를 --result로 끝내고 다음 할 일을 시작해 보임. 결과 없이 부르면 지금 Task를 다시 보이거나(진행 중이 있을 때) 다음 Task를 시작. 남은 일이 없으면 마무리"))
    .option("--result <text>", "끝낸 Task의 결과 한두 줄: 무엇을 했고 어떻게 확인했는지")
    .option("--review", "완료 대신 검토 칸으로 옮김 (사람의 확인이 필요할 때)")
    .option("--take", "다른 세션이 시작한 진행 중 Task를 이어받아 끝냄")
    .action(async (own: Options & { result?: string; review?: boolean; take?: boolean }, c: Command) => {
      const o = merged(own, c);
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const actor = actorOf(o);
      const all = (await withTasks(config, false, (access) => access.tasks())).items;
      await advance(c, config, await bundleOf(tools, config, o, all, actor), actor, o);
    });

  withBundle(loop.command("start").description("한 번에 등록하고 시작: 설계 메모를 남기고(--design-file), Task를 업무 보드에 순서대로 올리고(--plan), 첫 Task를 시작해 보임. 이미 등록된 묶음이면 이어서 함"))
    .option("--design-file <path>", "설계 글(Markdown, UTF-8). 새 설계 메모로 저장하고, 같은 폴더에 같은 제목의 메모가 있으면 그 메모를 고침")
    .option("--plan <file>", "Task 분해 JSON {project, provider, tasks:[{title, memo, notes}]} (-는 표준 입력, relay task plan과 같은 모양)")
    .option("--title <text>", "설계 메모의 제목 (생략하면 글의 첫 # 제목)")
    .option("--path <folders>", "설계 메모를 넣을 폴더 경로 (기본 \"<프로젝트>/설계\")")
    .option("--project <name>", "프로젝트 이름 (plan 파일의 project를 덮어씀)")
    .option("--provider <provider>", `담당 에이전트 (plan 파일의 provider를 덮어씀): ${TASK_PROVIDERS.join(" | ")} | none`)
    .action(async (own: Options & { designFile?: string; plan?: string; title?: string; path?: string; project?: string; provider?: string }, c: Command) => {
      const o = merged(own, c);
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const actor = actorOf(o);
      if (o.designFile !== undefined && o.design !== undefined) invalid("--design-file(새 설계 메모)과 --design(있는 메모) 중 하나만 지정하세요.");
      if (o.plan === undefined) {
        if (o.designFile !== undefined) invalid("--design-file은 --plan <plan.json>과 함께 씁니다(설계와 Task 분해를 한 번에 등록합니다).");
        // 등록할 것이 없으면 있는 묶음을 이어서 한다. 묶음이 비어 있으면 무엇을 써야 하는지 알린다.
        const all = (await withTasks(config, false, (access) => access.tasks())).items;
        const bundle = await bundleOf(tools, config, o, all, actor);
        return members(all, bundle).length ? advance(c, config, bundle, actor, {}) : report(c, tools, config, bundle, all, actor);
      }

      let raw: unknown;
      try { raw = JSON.parse(readText(o.plan, "Task 분해 파일")); } catch (error) { if (error instanceof RelayError) throw error; invalid(`JSON 파일이 아닙니다: ${o.plan}`); }
      const given = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : invalid("Task 분해 파일은 {\"tasks\": [...]} 모양의 객체여야 합니다.");
      const provider = providerOf(o.provider);
      const plan = parseTaskPlan({ ...given, ...(o.project !== undefined ? { project: o.project } : {}), ...(provider !== undefined ? { provider } : {}) });
      const body = o.designFile !== undefined ? readText(o.designFile, "설계 파일") : null;
      if (body !== null && !body.trim()) invalid("설계 파일이 비어 있습니다.");

      const blueprintRef = o.blueprint ?? plan.blueprint;
      const blueprint: Blueprint | null = blueprintRef ? resolveBlueprint((await loadBlueprints(config)).items, blueprintRef) : null;
      const project = plan.project || blueprint?.project?.trim() || "";
      const designRef = o.design ?? plan.design;
      if (body === null && !designRef && !blueprint) invalid("묶음의 열쇠가 필요합니다: --design-file <설계.md>(새 설계 메모)나 --design <메모 ID>, 또는 --blueprint <ID>.");

      // 설계 메모: 새 글이면 쓰고(같은 제목이면 고치고), 있는 메모면 ID를 확인한다.
      const memoLines: string[] = [];
      let design: string | null = null;
      let memo: { action: string; noteId: string } | null = null;
      if (body !== null) {
        const title = o.title?.trim() || undefined;
        const written = await putNote(config, { path: o.path ?? (project ? `${project}/설계` : "설계"), body, ...(title ? { title } : {}) });
        design = written.item.id;
        memo = { action: written.action, noteId: design };
        try { await withIndex(config, (api) => api.setMeta({ noteId: written.item.id, docType: "design", ...(written.action === "created" ? { docStatus: "draft" as const } : {}), ...(project ? { project } : {}) })); } catch { /* 문서 정보를 모르는 옛 서버: 메모는 남는다. */ }
        const word = { created: "설계 메모를 썼습니다", updated: "설계 메모를 고쳤습니다", unchanged: "설계 메모는 그대로입니다" }[written.action];
        memoLines.push(`${word}: ${written.item.title.trim() || "제목 없는 메모"} · 메모 ID: ${design} · 위치: ${written.path.map((part) => part.name).join(" › ") || "최상위"}`);
      } else if (designRef) design = noteId(await tools.memoIndex(config), designRef, "--design");
      for (const item of plan.tasks) if (item.notes?.length) { const index = await tools.memoIndex(config); item.notes = [...new Set(item.notes.map((id) => noteId(index, id, "notes")))]; }

      const bundle: Bundle = { design, blueprint: blueprint?.id ?? null };
      const registered = await withTasks(config, true, async (access) => {
        const all = (await access.tasks()).items;
        const existing = members(all, bundle);
        // 이미 등록된 묶음이면 다시 등록하지 않는다(같은 명령을 다시 불러도 Task가 겹치지 않는다).
        if (existing.length) return { created: [] as Task[], existing: existing.length };
        const planned = planTasks(all, { ...plan, project, design, blueprint: bundle.blueprint }, () => crypto.randomUUID());
        const batch = parseTaskBatch({ upserts: planned.upserts, deletes: [] });
        await access.apply(batch);
        const byId = new Map(batch.upserts.map((item) => [item.id, item]));
        return { created: planned.ids.map((id) => byId.get(id)!), existing: 0 };
      });
      const lines = [...memoLines, ...(registered.existing
        ? [`이 묶음에는 이미 Task ${registered.existing}개가 등록돼 있어 새로 등록하지 않고 이어서 합니다. Task를 더하려면 relay task add "<제목>" ${refOf(bundle)} --board`]
        : [`Task ${registered.created.length}개를 업무 보드 「할 일」 칸에 순서대로 등록했습니다.`, ...registered.created.map((item, at) => `${at + 1}. ${label(item)} · ID: ${item.id.slice(0, 8)}`)])];
      await advance(c, config, bundle, actor, {}, { lines, data: { memo, created: registered.created.map((item) => item.id), changed: registered.created.length > 0 || (memo !== null && memo.action !== "unchanged") } });
    });
}
