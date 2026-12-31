import { useState } from "react";
import { Archive, Check, CircleCheck, CircleDashed, CircleDot, Ellipsis, Eye, Inbox, Paperclip, type LucideIcon } from "lucide-react";
import { TASK_STATUSES } from "@relay/core";
import { Button } from "../../components/ui/button";
import { AgendaMark } from "../../components/apps/agenda-links";
import { PlannerNotice, PlannerSync, PlannerUndo, ProviderMark, TaskForm, type LabelledBundle } from "../../components/apps/planner-common";
import { agentLabel, lastLog, TASK_LOG_LABELS, TASK_STATUS_LABELS, taskLabel, usePlanner, type BoardScope, type Task, type TaskStatus } from "../../lib/planner";
import { closePanel, openPanel } from "../nav";
import { Heading, PanelSlot } from "../slots";
import { AddBar, BundleRows, FindField, percentOf, ProjectRows } from "./tasks";

/* 모바일 업무 보드. 네 칸과 인벤토리를 한 번에 하나씩 본다. 칸을 나누고 옮기는 일은 데스크톱 보드(components/apps/board-window.tsx)와 같은 코드가 하고,
   끌어 놓기 대신 카드의 상태 고르기와 「더 보기」 메뉴(칸 옮기기·순서·보드에서 내리기)를 쓴다. */

export type BoardPlace = TaskStatus | "inventory";
const ICONS: Record<BoardPlace, LucideIcon> = { todo: CircleDashed, doing: CircleDot, review: Eye, done: CircleCheck, inventory: Inbox };
const nameOf = (place: BoardPlace) => (place === "inventory" ? "인벤토리" : TASK_STATUS_LABELS[place]);
/** 카드의 상태를 바꾼다. 칸에서 칸으로도, 보드와 인벤토리 사이로도 옮긴다. */
export function movePlace(task: Task, place: BoardPlace) {
  if (place === "inventory") usePlanner.getState().unboardTask(task.id);
  else usePlanner.getState().placeTask(task.id, place, null);
}

export function MobileBoard({ tasks, columns, inventory, inventoryTotal, scope, setScope, projects, bundles, bundleOf, query, setQuery, ready, onAdd, onMenu, onClearDone, copy }: {
  tasks: { all: readonly Task[]; scoped: readonly Task[] }; columns: Array<{ status: TaskStatus; items: Task[] }>; inventory: readonly Task[]; inventoryTotal: number;
  scope: BoardScope; setScope(scope: Partial<BoardScope>): void; projects: readonly string[]; bundles: readonly LabelledBundle[]; bundleOf(task: Task): { kind: "design" | "blueprint"; label: string } | undefined;
  query: string; setQuery(query: string): void; ready: boolean; onAdd(title: string, place: BoardPlace): void; onMenu(task: Task): void; onClearDone(): void; copy(value: string): void;
}) {
  // 처음에는 지금 하는 일이 보인다. 진행 중인 것이 없으면 할 일이다.
  const [place, setPlace] = useState<BoardPlace>(() => (columns.find((column) => column.status === "doing")?.items.length ? "doing" : "todo"));
  const [picked, setPicked] = useState<string | null>(null);
  const current = usePlanner((state) => (picked ? state.tasks[picked] : undefined));
  const items = place === "inventory" ? inventory : columns.find((column) => column.status === place)!.items;
  const onBoard = tasks.scoped.filter((task) => task.board), done = onBoard.filter((task) => task.status === "done").length;
  const count = (key: BoardPlace) => (key === "inventory" ? inventoryTotal : columns.find((column) => column.status === key)!.items.length);
  const places: BoardPlace[] = [...TASK_STATUSES, "inventory"];
  const bundle = bundles.find((item) => item.key === scope.bundle);

  return <div className="m-doc">
    <Heading title="업무" subtitle={scope.project || bundle?.label || "모든 프로젝트"} />
    <div className="m-page">
      <PlannerNotice />
      <header className="m-board-head"><h2>{nameOf(place)}<small>{items.length}</small></h2>
        {onBoard.length > 0 && <p><span className="m-track" role="img" aria-label={`보드 완료율 ${percentOf(done, onBoard.length)}%`}><svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="4" /><rect width={percentOf(done, onBoard.length)} height="4" data-fill="" /></svg></span>{done} / {onBoard.length} 완료</p>}</header>
      <div className="m-places" role="tablist" aria-label="칸">{places.map((key) => <button key={key} type="button" role="tab" aria-selected={place === key} onClick={(event) => { setPlace(key); event.currentTarget.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" }); }}>{nameOf(key)}<b>{count(key)}</b></button>)}</div>
      {place === "inventory" && <div className="m-board-find"><FindField value={query} label="인벤토리 검색" onChange={setQuery} /></div>}
      {items.length ? <ol className="m-cards" aria-label={`${nameOf(place)} 태스크`}>{items.map((task) => {
        const log = lastLog(task), tag = bundleOf(task), line = log?.text ? `${TASK_LOG_LABELS[log.kind]} · ${log.text.split("\n")[0]}` : task.memo.trim().split("\n")[0];
        const meta = [task.project.trim() !== scope.project && task.project.trim(), tag?.label].filter(Boolean).join(" · ");
        return <li key={task.id} className="m-card m-board-card" data-id={task.id} data-status={task.status} aria-current={task.id === picked ? "true" : undefined}>
          <button type="button" className="m-board-open" onClick={() => { setPicked(task.id); openPanel("right"); }}><strong>{taskLabel(task)}</strong>{line && <span>{line}</span>}{meta && <small>{meta}</small>}</button>
          <div className="m-board-foot">
            <label className="m-state" data-status={task.board ? task.status : "inventory"}><select value={task.board ? task.status : "inventory"} aria-label={`‘${taskLabel(task)}’ 상태`} onChange={(event) => movePlace(task, event.target.value as BoardPlace)}>
              {places.map((key) => <option key={key} value={key}>{nameOf(key)}</option>)}</select></label>
            {task.notes.length > 0 && <span className="m-board-flag" aria-label={`첨부 메모 ${task.notes.length}개`}><Paperclip aria-hidden="true" />{task.notes.length}</span>}
            <AgendaMark kind="task" id={task.id} />
            <span className="m-gap" />
            {task.provider && <span data-tooltip={agentLabel(task.provider)}><ProviderMark provider={task.provider} size={22} /></span>}
            <button type="button" className="m-icon" aria-label={`‘${taskLabel(task)}’ 더 보기`} data-tooltip="더 보기" aria-haspopup="menu" onClick={() => onMenu(task)}><Ellipsis aria-hidden="true" /></button>
          </div></li>;
      })}</ol> : <div className="m-blank" data-small=""><p>{!ready ? "불러오는 중입니다." : place === "inventory" ? query.trim() ? "찾는 태스크가 없습니다." : "보드에 올리지 않은 태스크가 없습니다." : `${nameOf(place)} 칸이 비어 있습니다.`}</p>
        {ready && place !== "inventory" && inventoryTotal > 0 && <Button type="button" variant="outline" onClick={() => setPlace("inventory")}><Inbox aria-hidden="true" />인벤토리에서 고르기</Button>}</div>}
      {place === "done" && items.length > 0 && <div className="m-blank" data-small=""><Button type="button" variant="outline" onClick={onClearDone}><Archive aria-hidden="true" />완료 비우기</Button><p>보드에서만 내리고 태스크에는 남깁니다.</p></div>}
    </div>
    <AddBar key={place} id="m-board-new" label={place === "inventory" ? "새 태스크" : `${nameOf(place)}에 새 태스크`} onAdd={(title) => onAdd(title, place)} />

    <PanelSlot side="left" title="업무"><div className="m-list">
      <div className="m-list-scroll">
        <div className="m-info-label"><h3>칸</h3></div>
        <ul className="m-rows" aria-label="칸">{places.map((key) => { const Icon = ICONS[key]; return <li key={key}><button type="button" className="m-row" aria-current={place === key ? "true" : undefined} onClick={() => { setPlace(key); closePanel(); }}>
          <Icon aria-hidden="true" /><span>{nameOf(key)}<small>태스크 {count(key)}개</small></span>{place === key && <Check className="m-row-go" aria-hidden="true" />}</button></li>; })}</ul>
        <div className="m-info-label"><h3>프로젝트</h3></div>
        <ProjectRows tasks={tasks.all} projects={projects} project={scope.project} onPick={(project) => setScope({ project })} />
        <BundleRows bundles={bundles} bundle={scope.bundle} onPick={(key) => setScope({ bundle: key })} />
      </div>
      <p className="m-panel-status"><span>보드 {onBoard.length}개 · 인벤토리 {inventoryTotal}개</span><PlannerSync /></p>
    </div></PanelSlot>
    <PanelSlot side="right" title={current ? "업무 정보" : undefined}>{current && <><TaskForm key={current.id} task={current} copy={copy} onDeleted={closePanel} /><p className="m-panel-status"><PlannerSync /></p></>}</PanelSlot>
    <PlannerUndo kind="task" />
  </div>;
}
