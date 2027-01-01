import { useLayoutEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronRight, CircleAlert, CircleStop, LoaderCircle, Network, SquareTerminal, Target, X } from "lucide-react";
import { Dialog } from "radix-ui";
import type { ChatGoal, ChatMessage, ChatRoomMessage, ChatSubagent } from "@relay/core";
import { chatProgress } from "../../lib/chat-progress";
import { enter, exit } from "../../lib/motion";
import { usePresence } from "../../lib/presence";
import { sizable } from "../desktop/panel-size";

type Agent = ChatSubagent & { parent?: string };
const labels = { running: "작업 중", done: "완료", failed: "실패", stopped: "종료" };
const icons = { running: LoaderCircle, done: CheckCircle2, failed: CircleAlert, stopped: CircleStop };

function Status({ state }: { state: ChatSubagent["state"] }) {
  const Icon = icons[state];
  return <span className="subagent-state" data-state={state} aria-label={labels[state]}><Icon aria-hidden="true" /></span>;
}

function Conversation({ agent, parent }: { agent: ChatSubagent; parent: string }) {
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const el = log.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [agent]);
  return <div className="subagent-log" ref={log} role="log" aria-label={agent.name + " 작업 기록"} tabIndex={0}
    onScroll={event => { const el = event.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32; }}>
    {agent.truncated && <p className="subagent-info">기록이 길어 일부 내용을 생략했습니다.</p>}
    {agent.steps.map((step, i) => step.kind === "tool"
      ? <div key={i} className="subagent-tool"><SquareTerminal aria-hidden="true" /><strong>{step.name}</strong>
        {step.detail && <code>{step.detail}</code>}{step.state && <Status state={step.state} />}</div>
      : <div key={i} className="subagent-message" data-kind={step.kind}>
        <span>{step.kind === "request" ? parent : step.kind === "error" ? "오류" : agent.name}</span>
        <div className={step.kind === "request" ? "chat-bubble" : undefined}>{step.text}</div>
      </div>)}
    {!agent.steps.some(step => step.kind !== "request") && <p className="subagent-info">
      {agent.state === "running" ? "첫 작업 기록을 기다리고 있습니다." : "에이전트가 별도 작업 기록을 보내지 않았습니다."}</p>}
  </div>;
}

function Inspector({ agents }: { agents: Agent[] }) {
  const [selected, select] = useState(() => (agents.find(a => a.state === "running") ?? agents[0]!).id);
  const chosen = agents.find(a => a.id === selected) ?? agents[0]!;
  const current = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { current.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [chosen.id]);
  return <Dialog.Content {...sizable("subagents")} className="subagent-dialog material-menu" aria-describedby={undefined}>
    <header><Network aria-hidden="true" /><Dialog.Title>서브에이전트 <span>{agents.length}</span></Dialog.Title>
      <Dialog.Close type="button" aria-label="작업 기록 닫기"><X /></Dialog.Close>
    </header>
    <div className="subagent-picker" role="group" aria-label="서브에이전트 선택">
      {agents.map(agent => <button type="button" key={agent.id} ref={agent === chosen ? current : undefined}
        aria-pressed={agent === chosen} onClick={() => select(agent.id)}>
        <Status state={agent.state} /><strong>{agent.name}</strong>
      </button>)}
    </div>
    <div className="subagent-detail" key={chosen.id}>
      <div className="subagent-meta"><strong>{chosen.name}</strong>{chosen.model && <span>{chosen.model}</span>}
        <span role="status"><Status state={chosen.state} />{labels[chosen.state]}</span></div>
      <Conversation agent={chosen} parent={chosen.parent ?? "메인 에이전트"} />
    </div>
  </Dialog.Content>;
}

function AgentLink({ agents, history = false }: { agents: Agent[]; history?: boolean }) {
  if (!agents?.length) return null;
  const running = agents.filter(agent => agent.state === "running");
  const failed = agents.filter(agent => agent.state === "failed").length;
  const state = running.length ? "running" : failed ? "failed" : agents.some(agent => agent.state === "stopped") ? "stopped" : "done";
  return <Dialog.Root>
    <Dialog.Trigger type="button" className={history ? "subagent-history" : "subagent-bar"}>
      <Network aria-hidden="true" /><strong>서브에이전트 {agents.length}</strong>
      {!history && <span className="subagent-names">{(running.length ? running : agents).map(a => a.name).join(" · ")}</span>}
      <span className="subagent-summary"><Status state={state} />
        {running.length ? running.length + "명 작업 중" : failed ? failed + "명 실패" : labels[state]}</span>
      <ChevronRight aria-hidden="true" />
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="confirm-overlay planner-overlay" />
      <Inspector agents={agents} />
    </Dialog.Portal>
  </Dialog.Root>;
}

function childrenOf(message: ChatMessage | ChatRoomMessage): Agent[] {
  return message.activity?.subagents?.map(agent => ({
    ...agent, id: message.id + "/" + agent.id, parent: message.botName ?? undefined,
    state: message.state !== "working" && agent.state === "running" ? "stopped" as const : agent.state,
  })) ?? [];
}

export function SubagentLink({ message }: { message: ChatMessage }) {
  return <AgentLink agents={childrenOf(message)} history />;
}

/** 입력창 윗변에서 솟고 그 뒤로 들어간다. 입력창을 넘지 않게 자르는 일은 .subagent-slot이 맡는다. */
const rise = (slot: HTMLElement | null) => enter(slot?.firstElementChild, { y: slot?.offsetHeight });
const sink = (slot: HTMLElement | null) => exit(slot?.firstElementChild, { y: slot?.offsetHeight });

export function GoalBar({ goal, stopping, onStop }: { goal: ChatGoal | null; stopping: boolean; onStop: () => void }) {
  const { box, value, leaving } = usePresence(goal, rise, sink);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => { if (!value) setExpanded(false); }, [value]);
  if (!value) return null;
  const label = value.status === "starting" ? "목표 준비 중" : "목표";
  return <div ref={box} className="subagent-slot goal-slot" inert={leaving}>
    <div className="chat-goal" role="group" aria-label="현재 목표" data-expanded={expanded}>
      <div className="chat-goal-row">
        <button type="button" className="chat-goal-title" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Target aria-hidden="true" /><strong>{label}:</strong>
          <span className="subagent-names">{value.objective}</span><ChevronRight aria-hidden="true" />
        </button>
        <button type="button" className="chat-goal-stop" disabled={stopping || leaving} aria-label="목표 중단" onClick={onStop}>
          {stopping ? <LoaderCircle aria-hidden="true" /> : <CircleStop aria-hidden="true" />}{stopping ? "중단 중" : "중단"}
        </button>
      </div>
      <div className="chat-goal-body" inert={!expanded}><div><p tabIndex={0}>{value.objective}</p></div></div>
    </div>
  </div>;
}

export function RoomAgentBar({ agents }: { agents: Agent[] }) {
  const { box, value, leaving } = usePresence(agents.length ? agents : null, rise, sink);
  return value && <div ref={box} className="subagent-slot" inert={leaving}><AgentLink agents={value} /></div>;
}

export function SubagentBar({ messages }: { messages: ChatMessage[] }) {
  const last = messages.findLast(message => message.role === "assistant");
  return <RoomAgentBar agents={last ? childrenOf(last) : []} />;
}

/** 방의 같은 주제 안에서도 같은 봇을 여러 번 부를 수 있다. 지시 순서나 이름으로 답을 짐작하지 않는다. */
export function roomAgents(messages: ChatRoomMessage[]) {
  const replies = new Map(messages.filter(m => m.role === "bot" && m.turnId).map(m => [m.turnId, m]));
  const agents = new Map<string, Agent>();
  for (const message of messages) {
    const call = message.call;
    if (message.role !== "call" || !call || (call.kind !== "assign" && call.kind !== "ask")) continue;
    const reply = call.turnId ? replies.get(call.turnId) : undefined;
    const steps: Agent["steps"] = [{ kind: "request", text: message.text }, ...chatProgress(reply?.activity).steps];
    const answer = reply?.text.slice(reply.activity?.shownReplyChars ?? 0);
    if (answer) steps.push({ kind: "note", text: answer });
    const error = call.error || reply?.error;
    if (error) steps.push({ kind: "error", text: error });
    if (call.state === "waiting") steps.push({ kind: "note", text: "차례를 기다리고 있습니다." });
    agents.set(message.id, {
      id: message.id, parent: message.from?.name, name: message.to?.[0]?.name ?? "봇", model: reply?.observedModel ?? undefined, steps,
      state: call.state === "cancelled" ? "stopped" : call.state === "waiting" ? "running" : call.state,
    });
  }
  const start = messages.findLastIndex(m => m.role === "user" && !m.steered);
  const current = messages.flatMap((message, index) => {
    const agent = agents.get(message.id);
    if (agent) return index >= start || agent.state === "running" ? [agent] : [];
    return message.role === "bot" && (index >= start || message.state === "working") ? childrenOf(message) : [];
  });
  return { agents, current };
}

export function RoomAgentLink({ agent }: { agent: Agent }) {
  return <AgentLink agents={[agent]} history />;
}
