import type { ChatAttachment } from "@relay/core";
import { useDesktop } from "./desktop-store";
import { say } from "./feedback";
import type { FileEntry } from "./files";
import { intentBox, type LetterChannel } from "./intent-box";
import { openPopout, popoutApp, popoutNotice, type PopoutApp } from "./popout";

/* 앱에서 다른 앱을 여는 일. 바탕화면에서는 그 앱의 창을 안에서 열고, 앱 창(운영체제 창)에서는 그 앱도 제 창으로 연다.
   무엇을 열지는 쪽지로 건넨다(intent-box.ts). 받는 일은 저마다의 저장소가 onIntent로 맡는다. */

/** Git 창의 보기: 커밋하지 않은 변경, 지난 커밋, 봇이 차례 하나를 도는 동안 바뀐 파일 */
export type GitView = "changes" | "log" | "turn";

/** 앱마다 시킬 수 있는 일. */
export type Intents = {
  notes: { id: string };
  sessions: { id: string };
  tasks: { id: string };
  board: { project: string; bundle: string };
  calendar: { id: string };
  blueprint: { act: "select"; id: string } | { act: "inbox"; id: string } | { act: "add"; item: { kind: "note" | "folder"; id: string; label?: string } };
  /** thread: 그 채팅을 연다. bot: 그 Relay 봇과 새 채팅을 연다. attach: 보고 있는 채팅에 붙인다. text: 보고 있는 채팅의 입력창에 글을 넣는다. */
  chat: { thread: string } | { bot: string; name: string; agent: string; request?: string } | { attach: ChatAttachment[] } | { text: string };
  /** room: 그 대화방을 연다. */
  messenger: { room: string };
  bots: { act: "bot"; id: string; tab?: "settings" | "soul" | "memory" | "skills" | "materials" | "connectors" | "schedules" } | { act: "skills"; name?: string };
  files: { path: string; select?: string };
  /** path는 저장소나 그 안의 폴더·파일, file은 고를 파일의 절대 경로다. 이력(log)이면 file은 그 파일의 이력, commit은 보일 커밋이다. turn이 있으면 그 실행의 「봇의 차례」를 연다. */
  git: { path: string; file?: string; view?: Exclude<GitView, "turn">; commit?: string; turn?: string };
  sketch: { channel: string };
  viewer: { entry: FileEntry; around: FileEntry[] };
  settings: { anchor: string };
};
/** 떠 있는 모든 창에 알리는 말. */
export type Shouts = { forget: { paths: string[] } };

function storage() { try { return localStorage; } catch { return null; } }
const box = intentBox({
  me: popoutApp, storage: storage(),
  channel: typeof BroadcastChannel === "function" ? new BroadcastChannel("relay-intent") as unknown as LetterChannel : null,
});

const runs = new Map<string, (intent: never) => void>();
const hears = new Map<string, (what: never) => void>();
/** app이 시킨 일을 받아 하는 법을 정한다. */
export function onIntent<A extends keyof Intents>(app: A, run: (intent: Intents[A]) => void) { runs.set(app, run); }
export function onShout<S extends keyof Shouts>(kind: S, hear: (what: Shouts[S]) => void) { hears.set(kind, hear); }

/** app을 열고, 열어서 할 일(intent)을 시킨다. 팝업이 막히지 않게 되도록 클릭을 처리하는 자리에서 바로 부른다. */
export async function openApp<A extends PopoutApp>(app: A, intent?: A extends keyof Intents ? Intents[A] : never) {
  if (popoutApp === null || popoutApp === app) {
    if (intent) runs.get(app)?.(intent as never);
    useDesktop.getState().open(app);
    return;
  }
  await openAppWindow(app, intent);
}

export async function openAppWindow<A extends PopoutApp>(app: A, intent?: A extends keyof Intents ? Intents[A] : never) {
  const id = intent && box.send(app, intent);
  const notice = popoutNotice(await openPopout(app));
  if (notice) {
    if (id) box.cancel(app, id);
    say(notice);
  }
  return !notice;
}

/** 다른 창들에 알린다(이 창은 부르는 쪽이 한다). */
export const shout = <S extends keyof Shouts>(kind: S, what: Shouts[S]) => box.shout({ kind, ...what });

/** 다른 창이 시킨 일을 받기 시작한다. 저장소들이 다 불린 뒤 한 번 부른다. */
export function listenIntents() {
  box.listen((what, everyone) => {
    if (!what || typeof what !== "object") return;
    if (everyone) hears.get((what as { kind?: string }).kind ?? "")?.(what as never);
    else if (popoutApp) runs.get(popoutApp)?.(what as never);
  });
}

/** 막 열린 창은 목록을 아직 받지 못했다. store가 갖출 때까지(길어야 10초) 기다렸다가 go를 하고, 끝내 갖추지 못하면 missing을 한다. */
export function whenReady<S>(store: { getState: () => S; subscribe: (listener: (state: S) => void) => () => void }, ready: (state: S) => boolean, go: () => void, missing?: () => void) {
  if (ready(store.getState())) { go(); return; }
  const stop = store.subscribe((state) => {
    if (!ready(state)) return;
    clearTimeout(timer); stop(); go();
  });
  const timer = setTimeout(() => { stop(); missing?.(); }, 10_000);
}
