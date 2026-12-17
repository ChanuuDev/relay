import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatDetailResponse } from "@relay/core";
import { chatRequest, useChat } from "../lib/chat";
import { labelOf, useNotes } from "../lib/notes";
import { eventLabel, taskLabel, TASK_STATUS_LABELS, usePlanner } from "../lib/planner";
import { memoLinkOf } from "../lib/chat-markdown";
import { noteLinksFor } from "./bridge/note-links";
import { useMobileNav, type Visit } from "./nav";

export type Target = { app: Visit["app"] | "calendar"; id: string; title: string; source: string };
export type Recent = Target & { key: string; at: number; preview: string; links: Target[] };

export function ago(now: Date, at: number) {
  const minutes = Math.floor((now.getTime() - at) / 60000);
  return minutes < 1 ? "방금" : minutes < 60 ? minutes + "분 전" : minutes < 1440 ? Math.floor(minutes / 60) + "시간 전" : Math.floor(minutes / 1440) + "일 전";
}

function excerpt(body: string) {
  return body.slice(0, 4096).replace(/<!--[\s\S]*?(?:-->|$)/g, "").replace(/```[\s\S]*?(?:```|$)/g, "")
    .split(/\n\s*\n/).map((p) => p.replace(/^\s*(?:#.*|!\[.*|>.*)$/gm, "").trim()).find(Boolean)?.slice(0, 250) ?? "";
}

function summarize(detail: ChatDetailResponse, pc?: string) {
  let preview = "";
  const notes = new Set<string>(), chats = new Set<string>();
  for (const message of detail.messages) {
    if ((message.role !== "assistant" && message.role !== "user") || message.state !== "done" || message.delivered === false) continue;
    preview = excerpt(message.text);
    for (const ref of message.attachments) {
      if (ref.id && ref.kind === "note") notes.add(ref.id);
      if (ref.id && ref.kind === "chat") chats.add(ref.id);
    }
    const prose = message.text.replace(/```[\s\S]*?(?:```|$)|`[^`]*`/g, "");
    for (const match of prose.matchAll(/\]\((relay\/memo\/[^)]+)\)/g)) {
      const link = memoLinkOf(match[1]!);
      if (link) notes.add(link.id);
    }
  }
  return { pc, preview, notes, chats, at: detail.thread.updatedAt };
}

export function useRecent() {
  const visits = useMobileNav((state) => state.visits);
  const items = useNotes((state) => state.items);
  const tasks = usePlanner((state) => state.tasks);
  const events = usePlanner((state) => state.events);
  const threads = useChat((state) => state.threads);
  const pc = useChat((state) => state.pc?.id);
  const [details, setDetails] = useState<Record<string, ReturnType<typeof summarize>>>({});
  const known = useRef(details);
  known.current = details;
  const notes = useNotes((state) => state.status);
  const planner = usePlanner((state) => state.status);
  const chat = useChat((state) => state.status);
  const needChat = visits.some((visit) => visit.app === "chat");
  useEffect(() => {
    if (!needChat) return;
    const refresh = () => { if (!document.hidden) void useChat.getState().refresh(true); };
    refresh();
    const timer = setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [needChat]);
  // 대화 선택이나 동기화 요청 없이, 방문했던 대화의 첨부 참조만 조회한다.
  useEffect(() => {
    if (chat !== "ready") { setDetails({}); return; }
    let stale = false;
    const state = useChat.getState();
    for (const { app, id } of visits) {
      if (app !== "chat") continue;
      const thread = threads.find((t) => t.id === id);
      if (!thread) continue;
      const existing = known.current[id];
      if (existing && existing.pc === pc && existing.at === thread.updatedAt) continue;
      const cached = state.details[id];
      if (cached?.thread.updatedAt === thread.updatedAt) {
        setDetails((old) => ({ ...old, [id]: summarize(cached, pc) }));
        continue;
      }
      void chatRequest<ChatDetailResponse>("/api/v1/chats/" + encodeURIComponent(id), { pc }).then(({ data, pc: from }) => {
        if (!stale && data?.thread.id === id && (!from || from.id === pc)) setDetails((old) => ({ ...old, [id]: summarize(data, pc) }));
      }).catch(() => { /* 상세를 읽을 수 없으면 목록의 제목만 쓴다. */ });
    }
    return () => { stale = true; };
  }, [chat, pc, threads, visits]);
  const noteLinks = useMemo(() => noteLinksFor(items, visits.filter((v) => v.app === "notes").map((v) => v.id)), [items, visits]);
  const rows = useMemo(() => {
    const result: Recent[] = [];
    const target = (app: Target["app"], id: string): Target | null => {
      if (app === "notes" && notes === "ready") {
        const note = items[id];
        if (note?.kind !== "note") return null;
        const parent = note.parentId && items[note.parentId];
        return { app, id, title: labelOf(note), source: parent ? "메모 · " + labelOf(parent) : "메모" };
      }
      if (app === "tasks" && planner === "ready" && tasks[id]) {
        const task = tasks[id]!;
        return { app, id, title: taskLabel(task), source: ["태스크", task.project].filter(Boolean).join(" · ") };
      }
      if (app === "calendar" && planner === "ready" && events[id]) return { app, id, title: eventLabel(events[id]!), source: "일정 · " + events[id]!.start.replace("T", " ") };
      if (app === "chat" && chat === "ready") {
        const thread = threads.find((t) => t.id === id);
        if (thread) return { app, id, title: thread.title, source: thread.targetName || "채팅" };
      }
      return null;
    };
    for (const { app, id, at } of visits) {
      const row = target(app, id);
      if (!row) continue;
      const links = new Map<string, Target>();
      const add = (kind: Target["app"], ref: string) => {
        if (kind === app && ref === id) return;
        const found = target(kind, ref);
        if (found) links.set(kind + ":" + ref, found);
      };
      let preview = "";
      if (app === "notes") {
        const note = items[id];
        if (note?.kind === "note" && !note.file) preview = excerpt(note.body);
        const related = noteLinks.get(id);
        if (related) for (const ref of [...related.to, ...related.from]) add("notes", ref.id);
        for (const task of Object.values(tasks)) if (task.design === id || task.notes.includes(id)) add("tasks", task.id);
      } else if (app === "tasks") {
        const task = tasks[id]!;
        preview = excerpt(task.memo) || TASK_STATUS_LABELS[task.status];
        if (task.design) add("notes", task.design);
        for (const ref of task.notes) add("notes", ref);
      } else {
        const thread = threads.find((t) => t.id === id)!;
        const detail = details[id];
        if (detail && detail.pc === pc && detail.at === thread.updatedAt) {
          preview = detail.preview;
          for (const ref of detail.notes) add("notes", ref);
          for (const ref of detail.chats) add("chat", ref);
        }
      }
      if (app !== "chat") for (const event of Object.values(events)) {
        if (event.attachments.some((ref) => ref.id === id && ref.kind === (app === "notes" ? "note" : "task"))) add("calendar", event.id);
      }
      result.push({ ...row, key: app + ":" + id, at, preview, links: [...links.values()] });
    }
    return result;
  }, [visits, items, tasks, events, threads, pc, details, notes, planner, chat, noteLinks]);
  const loading = notes === "loading" || planner === "loading" || (needChat && chat === "loading");
  const failed = notes === "error" || planner === "error" || (needChat && chat !== "loading" && chat !== "ready");
  return { rows, loading, failed };
}
