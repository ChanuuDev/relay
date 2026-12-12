import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronRight, CircleUser, DraftingCompass, Folder, FolderX, Layers, ListTodo, Plus, Search, SquareCheckBig, Workflow, X } from "lucide-react";
import { Button } from "../../components/ui/button";
import { PlannerNotice, PlannerSync, PlannerUndo, ProviderMark, TaskForm, type LabelledBundle } from "../../components/apps/planner-common";
import { agentLabel, PROVIDER_ORDER, TASK_STATUS_LABELS, taskLabel, usePlanner, type Task } from "../../lib/planner";
import { closePanel, openPanel } from "../nav";
import { Heading, PanelSlot } from "../slots";

/* 모바일 태스크. 거르고 차례를 정하는 일은 데스크톱 Tasks 창(components/apps/tasks-window.tsx)과 같은 코드가 하고, 고치는 칸도 같은 TaskForm이다.
   왼쪽에서 프로젝트·에이전트를 고르고, 가운데에서 체크하고 더하며, 오른쪽에서 고친다. */

export type TaskView = "open" | "done" | "all";
const VIEWS: Array<{ id: TaskView; label: string }> = [{ id: "all", label: "전체" }, { id: "open", label: "진행 중" }, { id: "done", label: "완료" }];
/** 완료율. 다 끝나기 전에는 100%가, 하나라도 끝냈으면 0%가 되지 않는다. */
export const percentOf = (done: number, total: number) => (!total || !done ? 0 : done === total ? 100 : Math.max(1, Math.min(99, Math.round((done / total) * 100))));

export interface TaskFilters {
  view: TaskView; setView(view: TaskView): void; query: string; setQuery(query: string): void; project: string; setProject(project: string): void;
  agent: string; setAgent(agent: string): void; bundle: string; setBundle(bundle: string): void;
}

/** 한 줄 고르기(프로젝트·에이전트·묶음). 고르면 패널이 닫히고 본문이 걸러진다. */
export function PickRow({ icon, title, note, picked, onPick }: { icon: ReactNode; title: string; note?: string; picked: boolean; onPick(): void }) {
  return <li><button type="button" className="m-row" aria-current={picked ? "true" : undefined} onClick={() => { onPick(); closePanel(); }}>{icon}<span>{title}{note && <small>{note}</small>}</span>{picked && <Check className="m-row-go" aria-hidden="true" />}</button></li>;
}
/** 프로젝트마다 끝낸 수. */
export function ProjectRows({ tasks, projects, project, onPick }: { tasks: readonly Task[]; projects: readonly string[]; project: string; onPick(project: string): void }) {
  const note = (items: readonly Task[]) => `${items.filter((task) => task.status === "done").length} / ${items.length} 완료`;
  return <ul className="m-rows" aria-label="프로젝트">
    <PickRow icon={<Layers aria-hidden="true" />} title="모든 프로젝트" note={note(tasks)} picked={!project} onPick={() => onPick("")} />
    {projects.map((name) => <PickRow key={name} icon={<Folder aria-hidden="true" />} title={name} note={note(tasks.filter((task) => task.project.trim() === name))} picked={project === name} onPick={() => onPick(name)} />)}
  </ul>;
}
export function BundleRows({ bundles, bundle, onPick }: { bundles: readonly LabelledBundle[]; bundle: string; onPick(key: string): void }) {
  if (!bundles.length) return null;
  return <><div className="m-info-label"><h3>업무 묶음</h3></div><ul className="m-rows" aria-label="업무 묶음">
    <PickRow icon={<Layers aria-hidden="true" />} title="모든 업무 묶음" picked={!bundle} onPick={() => onPick("")} />
    {bundles.map((item) => <PickRow key={item.key} icon={item.kind === "design" ? <DraftingCompass aria-hidden="true" /> : <Workflow aria-hidden="true" />} title={item.label}
      note={`${item.kind === "design" ? "설계" : "블루프린트"} · ${item.done} / ${item.total} 완료`} picked={bundle === item.key} onPick={() => onPick(item.key)} />)}
  </ul></>;
}
export function FindField({ value, label, onChange }: { value: string; label: string; onChange(value: string): void }) {
  return <label className="m-search"><Search aria-hidden="true" /><input type="search" value={value} placeholder={label} aria-label={label} autoComplete="off" spellCheck={false} onChange={(event) => onChange(event.target.value)} />
    {value && <button type="button" aria-label="검색어 지우기" onClick={() => onChange("")}><X aria-hidden="true" /></button>}</label>;
}

/** 화면 아래에 떠 있는 새로 적기 칸. 글자판의 완료로도, + 단추로도 더하고 이어서 적을 수 있다. */
export function AddBar({ id, label, onAdd }: { id: string; label: string; onAdd(title: string): void }) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  return <div className="m-cta"><form className="m-add-bar" onSubmit={(event) => {
    event.preventDefault();
    const title = value.trim();
    if (title) { onAdd(title); setValue(""); }
    input.current?.focus();
  }}>
    <SquareCheckBig aria-hidden="true" />
    <input id={id} ref={input} value={value} maxLength={200} placeholder={label} aria-label={label} autoComplete="off" enterKeyHint="done" onChange={(event) => setValue(event.target.value)} />
    <button type="submit" className="m-add" aria-label={`${label} 추가`}><Plus aria-hidden="true" /></button>
  </form></div>;
}

/** 끝낸 만큼 채운 고리. */
function Progress({ name, done, total }: { name: string; done: number; total: number }) {
  const percent = percentOf(done, total);
  return <header className="m-progress">
    <span className="m-ring" role="img" aria-label={`완료율 ${percent}%`}><svg viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="46" /><circle cx="50" cy="50" r="46" pathLength={100} strokeDasharray={`${percent} 100`} data-fill="" /></svg><b aria-hidden="true">{percent}%</b></span>
    <div><p>{name}</p><h2>{done} / {total} 완료</h2></div>
  </header>;
}

export function MobileTasks({ all, visible, filters, projects, bundles, ready, onAdd, copy }: {
  all: readonly Task[]; visible: readonly Task[]; filters: TaskFilters; projects: readonly string[]; bundles: readonly LabelledBundle[]; ready: boolean; onAdd(title: string): void; copy(value: string): void;
}) {
  const { view, setView, query, setQuery, project, setProject, agent, setAgent, bundle, setBundle } = filters;
  const tasks = usePlanner((state) => state.tasks);
  const selected = usePlanner((state) => state.selectedTask);
  const current = selected ? tasks[selected] : undefined;
  const list = useRef<HTMLUListElement>(null);
  /** 여기서 고른 태스크. 다른 앱이 고르게 한 것과 구별한다. */
  const mine = useRef<string | null>(null);
  const [arrived, setArrived] = useState<string | null>(null);

  // 완료율의 분모는 고른 프로젝트 전체다. 보기나 검색으로 걸러도 수치가 튀지 않는다.
  const scope = useMemo(() => (project ? all.filter((task) => task.project.trim() === project) : all), [all, project]);
  const done = scope.filter((task) => task.status === "done").length;
  const filtered = Boolean(query.trim() || project || agent || bundle || view !== "all");
  const clear = () => { setQuery(""); setProject(""); setAgent(""); setBundle(""); setView("all"); };

  // 일정 첨부 등에서 온 태스크가 지금 거른 목록에 없으면 그 줄만 잠시 드러낸다. 거르는 조건은 그대로라 돌아오면 원래 목록이다.
  useEffect(() => {
    setArrived(selected && selected !== mine.current ? selected : null);
    mine.current = null;
    if (selected) requestAnimationFrame(() => list.current?.querySelector(`[data-id="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "nearest" }));
  }, [selected]);
  const hidden = arrived ? tasks[arrived] : undefined;
  const outside = hidden && !visible.some((task) => task.id === hidden.id) ? hidden : undefined;

  function open(task: Task) {
    if (task.id !== selected) { mine.current = task.id; usePlanner.getState().selectTask(task.id); }
    openPanel("right");
  }
  const row = (task: Task) => <li key={task.id} className="m-task" data-id={task.id} data-status={task.status} aria-current={task.id === selected ? "true" : undefined}>
    <button type="button" className="m-check" role="checkbox" aria-checked={task.status === "done"} aria-label={`‘${taskLabel(task)}’ ${task.status === "done" ? "완료 취소" : "완료로 표시"}`}
      onClick={() => usePlanner.getState().setTaskStatus(task.id, task.status === "done" ? "todo" : "done")}><i aria-hidden="true">{task.status === "done" && <Check />}</i></button>
    <button type="button" className="m-task-open" onClick={() => open(task)}><span><b>{taskLabel(task)}</b><TaskNote task={task} project={!project} /></span>{task.provider && <ProviderMark provider={task.provider} size={20} />}<ChevronRight className="m-row-go" aria-hidden="true" /></button>
  </li>;
  const found = query.trim() ? visible.slice(0, 30) : [];

  return <div className="m-doc">
    <Heading title="태스크" subtitle={project || "모든 프로젝트"} />
    <div className="m-page">
      <PlannerNotice />
      {!scope.length ? <div className="m-blank"><span className="m-start-mark" aria-hidden="true"><ListTodo /></span><h2>{ready ? "첫 태스크 추가" : "불러오는 중입니다"}</h2>
        {ready && <><p>{project ? `‘${project}’에 할 일이 없습니다.` : "할 일을 적으면 여기에 모입니다."} 아래 칸에 적어 보세요.</p><Button type="button" onClick={() => document.getElementById("m-task-new")?.focus()}><Plus aria-hidden="true" />새 태스크</Button></>}</div>
        : <>
          <Progress name={project || "모든 프로젝트"} done={done} total={scope.length} />
          <div className="m-switch" role="tablist" aria-label="보기">{VIEWS.map((item) => <button key={item.id} type="button" role="tab" aria-selected={view === item.id} onClick={() => setView(item.id)}>{item.label}</button>)}</div>
          {(query.trim() || agent || bundle) && <p className="m-filtering" role="status"><span>{[query.trim() && `‘${query.trim()}’`, agent && (agent === "none" ? "에이전트 지정 안 함" : agentLabel(agent as Task["provider"])), bundle && bundles.find((item) => item.key === bundle)?.label].filter(Boolean).join(" · ")}</span>
            <button type="button" className="m-text" onClick={() => { setQuery(""); setAgent(""); setBundle(""); }}>풀기</button></p>}
          {(visible.length > 0 || outside) && <ul ref={list} className="m-card m-tasks" aria-label="태스크">{outside && row(outside)}{visible.map(row)}</ul>}
          {!visible.length && !outside && <div className="m-blank" data-small=""><p>{filtered ? "조건에 맞는 태스크가 없습니다." : "태스크가 없습니다."}</p>{filtered && <Button type="button" variant="outline" onClick={clear}>필터 모두 풀기</Button>}</div>}
        </>}
    </div>
    <AddBar id="m-task-new" label="새 태스크" onAdd={(title) => { onAdd(title); mine.current = usePlanner.getState().selectedTask; }} />

    <PanelSlot side="left" title="태스크"><div className="m-list">
      <div className="m-find"><FindField value={query} label="태스크 검색" onChange={setQuery} /></div>
      <div className="m-list-scroll">
        {query.trim() ? found.length ? <ul className="m-rows" aria-label="찾은 태스크">{found.map((task) => <li key={task.id}><button type="button" className="m-row" aria-current={task.id === selected ? "true" : undefined}
          onClick={() => { if (task.id === selected) { closePanel(); return; } mine.current = task.id; usePlanner.getState().selectTask(task.id); }}><ListTodo aria-hidden="true" /><span>{taskLabel(task)}<TaskNote task={task} project /></span></button></li>)}</ul>
          : <p className="m-info-empty">찾는 태스크가 없습니다. {filtered && "프로젝트나 에이전트로 거르는 중이면 풀어 보세요."}</p> : null}
        <div className="m-info-label"><h3>프로젝트</h3></div>
        <ProjectRows tasks={all} projects={projects} project={project} onPick={setProject} />
        <div className="m-info-label"><h3>에이전트</h3></div>
        <ul className="m-rows" aria-label="에이전트">
          <PickRow icon={<CircleUser aria-hidden="true" />} title="모든 에이전트" picked={!agent} onPick={() => setAgent("")} />
          {PROVIDER_ORDER.map((provider) => <PickRow key={provider} icon={<ProviderMark provider={provider} size={21} />} title={agentLabel(provider)} picked={agent === provider} onPick={() => setAgent(provider)} />)}
          <PickRow icon={<FolderX aria-hidden="true" />} title="지정 안 함" picked={agent === "none"} onPick={() => setAgent("none")} />
        </ul>
        <BundleRows bundles={bundles} bundle={bundle} onPick={setBundle} />
      </div>
      <p className="m-panel-status"><span>태스크 {all.length}개</span><PlannerSync /></p>
    </div></PanelSlot>
    <PanelSlot side="right" title={current ? "태스크 정보" : undefined}>{current && <><TaskForm key={current.id} task={current} copy={copy} onDeleted={closePanel} /><p className="m-panel-status"><PlannerSync /></p></>}</PanelSlot>
    <PlannerUndo kind="task" />
  </div>;
}

/** 제목 아래의 짧은 설명: 시작했거나 검토 중인 것, 프로젝트. */
function TaskNote({ task, project }: { task: Task; project: boolean }) {
  const text = [task.status === "doing" || task.status === "review" ? TASK_STATUS_LABELS[task.status] : "", project ? task.project.trim() : ""].filter(Boolean).join(" · ");
  return text ? <small>{text}</small> : null;
}
