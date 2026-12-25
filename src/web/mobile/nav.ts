import { create } from "zustand";
import type { AppId } from "../lib/app-config";
import { useChat } from "../lib/chat";
import { useNotes } from "../lib/notes";
import { useNoteGraph } from "../lib/note-graph-prefs";
import { useDesktop } from "../lib/desktop-store";
import { steppingBack } from "../lib/step-back";
import { PLACES, readItem, watchItems } from "./bridge/places";

/* 모바일 화면의 이동(설계 3절). 뒤로 가기는 가장 위의 확인창 → 패널 → 앞서 보던 앱의 항목 차례다.
   패널을 열면 임시 히스토리를 하나 두고, 패널에서 무엇을 고르면 그 자리를 목적지로 바꿔 끼운다. 그래서 돌아올 때 닫은 패널이 다시 나타나지 않는다. */
export type Side = "left" | "right";
/** under: 패널을 열 때 그 아래에 있던 항목. 패널을 연 채 바꾼 것이 있는지 닫을 때 견준다.
 *  before: 같은 앱에서 바로 앞 자리의 항목. 보던 것이 없어졌을 때 그 자리로 돌아가면 되는지 안다. gone: 패널을 연 사이 그 아래에서 보던 것이 없어졌다. */
type Entry = { relay: 1; root?: true; app: AppId | null; page?: HomePage; query?: string; item: string | null; panel?: Side; under?: string | null; before?: string | null; gone?: true };

type HomePage = "home" | "apps" | "edit";
export type Visit = { app: "chat" | "notes" | "tasks"; id: string; at: number };
const visitKey = "relay-mobile-visits";
function loadVisits(): Visit[] {
  try {
    const rows = JSON.parse(localStorage.getItem(visitKey) ?? "[]");
    const seen = new Set<string>();
    return rows.filter((row: Visit) => row && ["chat", "notes", "tasks"].includes(row.app) && typeof row.id === "string" && row.id &&
      !(row.app === "chat" && /^(draft|space):/.test(row.id)) && Number.isFinite(row.at))
      .sort((a: Visit, b: Visit) => b.at - a.at)
      .filter(({ app, id }: Visit) => {
        const key = app + ":" + id;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 12);
  } catch { return []; }
}
interface NavState {
  visits: Visit[];
  page: HomePage;
  query: string;
  panel: Side | null;
}
export const useMobileNav = create<NavState>(() => ({ visits: loadVisits(), page: "home", query: "", panel: null }));

/** 기기에는 열어 본 항목의 참조만 남기고 제목·경로는 현재 목록에서 읽는다. */
function remember({ app, item }: Entry) {
  if (!item || (app !== "chat" && app !== "notes" && app !== "tasks") || (app === "chat" && /^(draft|space):/.test(item)) ||
    (app === "notes" && useNotes.getState().items[item]?.kind !== "note")) return;
  const visits: Visit[] = [{ app, id: item, at: Date.now() }, ...useMobileNav.getState().visits.filter((row) => row.app !== app || row.id !== item).slice(0, 11)];
  useMobileNav.setState({ visits });
  try { localStorage.setItem(visitKey, JSON.stringify(visits)); } catch { /* 이번 화면에서만 유지한다. */ }
}

const entryOf = (state: unknown): Entry | null => ((state as Entry | null)?.relay === 1 ? state as Entry : null);
const current = () => useDesktop.getState().focused;
const here = (): Entry => {
  const app = current(), { page, query } = useMobileNav.getState();
  return { relay: 1, app, item: app ? readItem(app) : null, page: app ? undefined : page, query: app === "notes" ? query : undefined };
};

export function showHome(page: HomePage = "home") {
  useMobileNav.setState({ page, panel: null });
  if (current()) useDesktop.setState({ focused: null });
  else record(null);
  if (page === "apps") {
    useMobileNav.setState({ panel: "left" });
    history.replaceState({ ...here(), panel: "left" }, "");
  }
}

export function setNoteQuery(query: string) {
  useMobileNav.setState({ query });
  if (current() === "notes" && !useMobileNav.getState().panel) history.replaceState(here(), "");
}
/** 사용자가 막 누른 일인지. 자료를 받아 저절로 바뀐 것은 뒤로 갈 자리로 남기지 않는다. */
const pressed = () => navigator.userActivation?.isActive ?? true;

/** 뒤로 가기로 되돌리는 중. 그동안 바뀐 자리는 새로 남기지 않는다. */
let returning = false;
/** 스스로 부른 뒤로·앞으로 가기라 되돌릴 것이 없다. */
let ignored = 0;
/** 스스로 부른 이동이 끝난 뒤 차례로 할 일. 브라우저의 뒤로 가기는 나중에 끝나므로, 그 사이에 패널을 다시 열거나 닫아도 자리가 엇갈리지 않게 줄을 세운다. */
let waiting: Array<() => void> = [];
const settled = (run: () => void) => { if (ignored > 0) waiting.push(run); else run(); };
/** 되돌릴 것이 없는 이동. 끝나면 then을 먼저 한다. */
function travel(go: () => void, then?: () => void) { ignored += 1; if (then) waiting.unshift(then); go(); }
const sync = () => { const at = entryOf(history.state); if (at?.app && !at.root && !at.panel && at.app === current() && at.item !== readItem(at.app)) history.replaceState({ ...here(), before: at.before }, ""); };
/** 보던 것이 없어져 저절로 물러난 뒤. 바로 앞이 지금 보이는 자리면 그리로 돌아가고, 아니면 없어진 자리를 지금 자리로 바꿔 적는다. */
const retreat = () => settled(() => {
  const at = entryOf(history.state), next = here();
  if (!at || at.root || at.app !== next.app || at.item === next.item) return;
  if (at.panel) history.replaceState({ ...next, panel: at.panel, under: at.under, gone: true }, "");
  else if (at.before === next.item) travel(() => history.back(), sync);
  else history.replaceState({ ...next, before: at.before }, "");
});
/** 패널을 연 채 다른 항목으로 옮겼는가(수신함으로 바꾸기 등). 고를 때마다 자리를 늘리지 않는 앱과 아직 정해지지 않은 항목은 옮긴 것으로 치지 않는다. */
const moved = (under: string | null | undefined) => {
  const app = current();
  return app && under && !under.startsWith("draft:") && under !== readItem(app) && !PLACES[app]?.soft;
};

/** 방금 앱을 옮겨 온 때. 바로 이어서 정해지는 항목(다른 앱이 열라고 한 것·첫 선택)은 같은 한 걸음이다. 그 사이에 새로 누른 것은 다음 걸음이다. */
let arrived = -Infinity;
const ARRIVING = 320;
const press = () => { arrived = -Infinity; };
/** 새 대화에 첫 말을 보내면 그 자리가 저장된 대화로 바뀐다. 옮겨 간 것이 아니다. */
const renamed = (at: Entry) => at.app === "chat" && Boolean(at.item?.startsWith("draft:")) && useChat.getState().posting;

/** 패널 안에서 하는 일(목록에서 지우기·새 폴더)이라 고른 항목이 바뀌어도 패널을 닫지 않는다. */
let staying = false;
export function stay(run: () => void) { staying = true; try { run(); } finally { staying = false; } }

/** 지금 보고 있는 앱과 항목을 히스토리에 남긴다. */
function record(app: AppId | null) {
  if (returning || app !== current()) return;
  if (steppingBack()) { retreat(); return; }
  const at = entryOf(history.state);
  if (app === "notes" && (at?.app !== app || at.item !== readItem(app))) useMobileNav.setState({ query: "" });
  const next = here();
  if (!staying && (at?.app !== app || at.item !== next.item)) remember(next);
  // 고른 것을 놓기만 한 것(목록 걸러 보기 등)은 목적지가 아니므로 패널도 그대로 둔다.
  if (at?.panel && (staying || !pressed() || (next.item === null && at.app === next.app))) { history.replaceState({ ...next, panel: at.panel, under: at.under }, ""); return; }
  if (at?.panel) {
    if (at.app !== next.app) arrived = performance.now();
    history.replaceState(at.app === next.app ? { ...next, before: at.under } : next, "");
    useMobileNav.setState({ panel: null });
    return;
  }
  if (at && at.app === next.app && at.item === next.item && at.page === next.page) return;
  const sameApp = at?.app === next.app;
  if (!sameApp) arrived = performance.now();
  const settling = sameApp && app && app !== "notes" && (PLACES[app]?.soft || at.item === null || (next.item !== null && PLACES[app]?.sameStep?.(at.item, next.item)) || renamed(at) || performance.now() - arrived < ARRIVING);
  if (at && !at.root && pressed() && !settling) history.pushState(sameApp ? { ...next, before: at.item } : next, "");
  else history.replaceState(sameApp ? { ...next, before: at.before } : next, "");
}

export function openPanel(panel: Side) {
  const { panel: now } = useMobileNav.getState();
  if (now === panel) return;
  useMobileNav.setState({ panel });
  settled(() => {
    const at = entryOf(history.state);
    if (at?.panel) history.replaceState({ ...here(), panel, under: at.under }, "");
    else history.pushState({ ...here(), panel, under: at?.item }, "");
  });
}
export function closePanel() {
  if (!useMobileNav.getState().panel) return;
  if (!current() && useMobileNav.getState().page === "apps") { history.back(); return; }
  useMobileNav.setState({ panel: null });
  settled(() => {
    const at = entryOf(history.state);
    if (!at?.panel) return;
    if (at.gone) { travel(() => history.back(), retreat); return; }
    // 패널에서 바꾼 것이 있으면 패널의 자리가 그 항목의 자리가 되고, 없으면 패널을 열기 전으로 돌아간다.
    if (moved(at.under)) { history.replaceState({ ...here(), before: at.under }, ""); return; }
    travel(() => history.back(), sync);
  });
}

/** 화면 위에 떠 있는 확인창·메뉴·목록. 패널은 아니다. */
export const topOverlay = () => Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]:not(.m-panel), [role="alertdialog"], [role="menu"], [role="listbox"][data-state="open"]'))
  .filter((element) => element.dataset.state !== "closed" && element.getClientRects().length > 0).at(-1) ?? null;

function goBack(event: PopStateEvent) {
  if (ignored > 0) { ignored -= 1; while (!ignored && waiting.length) waiting.shift()!(); return; }
  const overlay = topOverlay();
  if (overlay) {
    // 떠 있던 것만 닫고 보던 자리에 머문다.
    travel(() => history.forward());
    const target = overlay.contains(document.activeElement) ? document.activeElement! : overlay;
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return;
  }
  const entry = entryOf(event.state);
  if (entry?.root) { useMobileNav.setState({ panel: null }); history.back(); return; }
  if (!entry) return;
  if (entry.app && useMobileNav.getState().panel && !entry.panel && entry.app === current() && entry.item !== readItem(entry.app)) {
    // 패널을 연 채 항목을 바꿨다. 뒤로 가기는 패널만 닫고 지금 보는 항목에 머문다.
    useMobileNav.setState({ panel: null });
    if (!moved(entry.item)) { history.replaceState({ ...here(), before: entry.before }, ""); return; }
    travel(() => history.forward(), () => history.replaceState({ ...here(), before: entry.item }, ""));
    return;
  }
  useMobileNav.setState({ panel: entry.panel ?? null, page: entry.page ?? "home", query: entry.query ?? "" });
  returning = true;
  try {
    if (!entry.app) { useDesktop.setState({ focused: null }); return; }
    if (entry.app !== current()) useDesktop.getState().open(entry.app);
    if (entry.item !== readItem(entry.app)) PLACES[entry.app]?.go(entry.item);
    remember(entry);
  } finally { returning = false; }
}

/** 모바일 화면이 뜰 때 한 번. 첫 자리 앞에 빈 자리를 하나 두어, 확인창이 떠 있을 때 뒤로 가기가 화면을 떠나지 않고 확인창부터 닫게 한다. */
export function startNav() {
  const first = entryOf(history.state);
  if (!first || first.root) {
    history.replaceState({ ...here(), root: true }, "");
    history.pushState(here(), "");
  } else history.replaceState(here(), "");
  useMobileNav.setState({ panel: null });
  remember(here());
  ignored = 0; waiting = [];
  const stopApps = useDesktop.subscribe((state, before) => { if (state.focused !== before.focused) record(current()); });
  const stopItems = watchItems(record);
  window.addEventListener("popstate", goBack);
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, press, true);
  return () => { stopApps(); stopItems(); window.removeEventListener("popstate", goBack); for (const type of ["pointerdown", "keydown"]) window.removeEventListener(type, press, true); };
}

/** 홈에서 앱을 고른다. 메모는 메모 홈에서 시작한다. */
export function pickApp(app: AppId) {
  if (app === current()) { closePanel(); return; }
  if (app === "notes" && (!current() || !useDesktop.getState().windows.notes.open)) {
    useNoteGraph.getState().setOpen(false);
    useNotes.getState().select(null);
    useMobileNav.setState({ query: "" });
  }
  useDesktop.getState().open(app);
}
