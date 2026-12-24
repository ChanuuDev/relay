import type { AppId } from "../../lib/app-config";
import { useBlueprints } from "../../lib/blueprint";
import { botsPlace, showBotsPlace, useBotsApp } from "../../lib/bots-app";
import { useCalendarView } from "../../lib/calendar-view";
import { useChat } from "../../lib/chat";
import { useFiles } from "../../lib/files";
import { gitPlace, sameGitStep, showGitPlace, useGit } from "../../lib/git";
import { messengerPlace, showMessengerPlace, useMessenger } from "../../lib/messenger";
import { useNotes } from "../../lib/notes";
import { usePlanner } from "../../lib/planner";
import { listLocation, navigate, sessionUrl, useUI } from "../../lib/store";
import { useViewer } from "../../lib/viewer";
import { isSettingsPart, useSettingsPart } from "../screens/settings";

/* 앱마다 「지금 보고 있는 항목」을 읽고 되돌리는 법. 뒤로 가기가 앞서 보던 앱의 그 항목으로 돌아가게 한다.
   고르고 여는 일은 모두 앱의 원래 스토어가 하고, 여기에는 사본을 두지 않는다. 지워졌거나 권한이 사라진 항목은 그 앱의 목록으로 돌아간다. */
type Place = {
  read(): string | null; go(item: string | null): void; watch?(changed: () => void): () => void;
  /** 목록은 그대로 두고 고른 것만 바꾸는 앱. 고를 때마다 뒤로 갈 자리를 늘리지 않는다. */
  soft?: boolean;
  /** 두 자리 사이를 옮긴 것이 한 걸음이면 참. 뒤로 갈 자리를 늘리지 않고 지금 자리만 바꾼다. */
  sameStep?(from: string, to: string): boolean;
};

const sessionId = () => /^\/sessions\/([^/]+)$/.exec(location.pathname)?.[1] ?? null;

export const PLACES: Partial<Record<AppId, Place>> = {
  chat: {
    read: () => { const { view } = useChat.getState(); return view.kind === "thread" ? view.id : view.kind === "draft" ? `draft:${view.bot.id}` : view.kind === "space" ? `space:${view.id}` : null; },
    go: (item) => {
      const chat = useChat.getState();
      if (!item) return;
      // 스페이스의 새 채팅은 봇을 다시 고른다(스페이스가 지워졌으면 채팅 화면이 빈 화면으로 돌린다).
      if (item.startsWith("space:")) { chat.openSpace(item.slice("space:".length)); return; }
      if (item.startsWith("draft:")) { const bot = chat.bots.find((entry) => `draft:${entry.id}` === item); if (bot) chat.draft(bot); return; }
      if (chat.threads.some((thread) => thread.id === item)) chat.select(item);
      else if (chat.listRevision !== null) chat.say("보던 채팅을 찾지 못했습니다. 지워졌을 수 있습니다.");
    },
    watch: (changed) => useChat.subscribe((state, before) => { if (state.view !== before.view) changed(); }),
  },
  // 대화방의 ID. 지워진 방이면 Messenger가 목록으로 돌린다.
  messenger: {
    read: messengerPlace,
    go: showMessengerPlace,
    watch: (changed) => useMessenger.subscribe((state, before) => { if (state.selected !== before.selected) changed(); }),
  },
  // 봇은 `bot:ID`, 스킬 보관함은 `skills`. 지워진 봇이면 Bots가 목록으로 돌린다.
  bots: {
    read: () => botsPlace(useBotsApp.getState().view),
    go: showBotsPlace,
    watch: (changed) => useBotsApp.subscribe((state, before) => { if (botsPlace(state.view) !== botsPlace(before.view)) changed(); }),
  },
  notes: {
    read: () => useNotes.getState().selected,
    go: (item) => { const notes = useNotes.getState(); notes.select(item && notes.items[item] ? item : null); },
    watch: (changed) => useNotes.subscribe((state, before) => { if (state.selected !== before.selected) changed(); }),
  },
  blueprint: {
    // 캔버스는 설계도의 ID, 수신함은 `inbox:메시지`, 봇 목록은 `bots`.
    read: () => { const { view, selectedId, selectedInboxId } = useBlueprints.getState(); return view === "canvas" ? selectedId : view === "inbox" ? `inbox:${selectedInboxId ?? ""}` : "bots"; },
    go: (item) => {
      const state = useBlueprints.getState();
      if (item === "bots") { state.setView("bots"); return; }
      if (item?.startsWith("inbox:")) { const id = item.slice(6); state.setView("inbox"); if (state.inbox.some((message) => message.id === id)) state.selectInboxMessage(id); return; }
      state.setView("canvas");
      if (item && state.blueprints[item]) state.selectBlueprint(item);
    },
    watch: (changed) => useBlueprints.subscribe((state, before) => { if (state.selectedId !== before.selectedId || state.view !== before.view || (state.view === "inbox" && state.selectedInboxId !== before.selectedInboxId)) changed(); }),
  },
  tasks: {
    soft: true,
    read: () => usePlanner.getState().selectedTask,
    go: (item) => { const planner = usePlanner.getState(); planner.selectTask(item && planner.tasks[item] ? item : null); },
    watch: (changed) => usePlanner.subscribe((state, before) => { if (state.selectedTask !== before.selectedTask) changed(); }),
  },
  calendar: {
    soft: true,
    read: () => useCalendarView.getState().selected,
    go: (item) => { if (item) useCalendarView.getState().go(item); },
    watch: (changed) => useCalendarView.subscribe((state, before) => { if (state.selected !== before.selected) changed(); }),
  },
  // 세션은 주소(/sessions/…)가 곧 보고 있는 자리다.
  sessions: {
    read: sessionId,
    go: (item) => { if (item !== sessionId()) navigate(item ? sessionUrl(decodeURIComponent(item)) : listLocation()); },
    watch: (changed) => useUI.subscribe((state, before) => { if (state.location !== before.location) changed(); }),
  },
  // 명령도 같은 주소의 세션을 본다.
  command: {
    read: sessionId,
    go: (item) => { if (item !== sessionId()) navigate(item ? sessionUrl(decodeURIComponent(item)) : listLocation()); },
    watch: (changed) => useUI.subscribe((state, before) => { if (state.location !== before.location) changed(); }),
  },
  files: {
    read: () => useFiles.getState().location || null,
    go: (item) => { if (item && item !== useFiles.getState().location) useFiles.getState().go(item); },
    // 서버가 경로를 정리해 바꿔 끼운 것(settle)은 옮겨 간 것이 아니다.
    watch: (changed) => useFiles.subscribe((state, before) => { if (state.index !== before.index || state.history.length !== before.history.length) changed(); }),
  },
  // 저장소의 목록과 그 안의 파일 비교. 비교에서 뒤로 가면 목록이다.
  git: {
    read: () => gitPlace(useGit.getState()),
    go: showGitPlace,
    sameStep: sameGitStep,
    watch: (changed) => useGit.subscribe((state, before) => { if (gitPlace(state) !== gitPlace(before)) changed(); }),
  },
  settings: {
    soft: true,
    read: () => useSettingsPart.getState().part,
    go: (item) => { if (isSettingsPart(item)) useSettingsPart.setState({ part: item }); },
    watch: (changed) => useSettingsPart.subscribe((state, before) => { if (state.part !== before.part) changed(); }),
  },
  viewer: {
    read: () => useViewer.getState().doc?.path ?? null,
    go: () => { /* 뷰어는 마지막에 열어 둔 문서를 그대로 보인다. */ },
  },
};

export const readItem = (app: AppId) => PLACES[app]?.read() ?? null;
export function watchItems(changed: (app: AppId) => void) {
  const stops = Object.entries(PLACES).map(([app, place]) => place.watch?.(() => changed(app as AppId)));
  return () => { for (const stop of stops) stop?.(); };
}
