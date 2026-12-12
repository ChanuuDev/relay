import { create } from "zustand";
import type { AppId } from "../lib/app-config";
import { useChat } from "../lib/chat";
import { useDesktop } from "../lib/desktop-store";
import { PLACES, readItem, watchItems } from "./bridge/places";

/* 모바일 화면의 이동(설계 3절). 뒤로 가기는 가장 위의 확인창 → 패널 → 앞서 보던 앱의 항목 차례다.
   패널을 열면 임시 히스토리를 하나 두고, 패널에서 무엇을 고르면 그 자리를 목적지로 바꿔 끼운다. 그래서 돌아올 때 닫은 패널이 다시 나타나지 않는다. */
export type Side = "left" | "right";
/** under: 패널을 열 때 그 아래에 있던 항목. 패널을 연 채 바꾼 것이 있는지 닫을 때 견준다. */
type Entry = { relay: 1; root?: true; app: AppId; item: string | null; panel?: Side; under?: string | null };

interface NavState {
  panel: Side | null;
  /** 왼쪽 패널에서 「전체 앱」 목록을 보고 있다. */
  allApps: boolean;
}
export const useMobileNav = create<NavState>(() => ({ panel: null, allApps: false }));

const entryOf = (state: unknown): Entry | null => ((state as Entry | null)?.relay === 1 ? state as Entry : null);
const current = (): AppId => useDesktop.getState().focused ?? "chat";
const here = (): Entry => ({ relay: 1, app: current(), item: readItem(current()) });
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
const sync = () => { const at = entryOf(history.state); if (at && !at.root && !at.panel && at.app === current() && at.item !== readItem(at.app)) history.replaceState(here(), ""); };
/** 패널을 연 채 다른 항목으로 옮겼는가(수신함으로 바꾸기 등). 고를 때마다 자리를 늘리지 않는 앱과 아직 정해지지 않은 항목은 옮긴 것으로 치지 않는다. */
const moved = (under: string | null | undefined) => Boolean(under) && !under!.startsWith("draft:") && under !== readItem(current()) && !PLACES[current()]?.soft;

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
function record(app: AppId) {
  if (returning || app !== current()) return;
  const at = entryOf(history.state), next = here();
  // 고른 것을 놓기만 한 것(목록 걸러 보기 등)은 목적지가 아니므로 패널도 그대로 둔다.
  if (at?.panel && (staying || !pressed() || (next.item === null && at.app === next.app))) { history.replaceState({ ...next, panel: at.panel, under: at.under }, ""); return; }
  if (at?.panel) {
    if (at.app !== next.app) arrived = performance.now();
    history.replaceState(next, "");
    useMobileNav.setState({ panel: null, allApps: false });
    return;
  }
  if (at && at.app === next.app && at.item === next.item) return;
  const sameApp = at?.app === next.app;
  if (!sameApp) arrived = performance.now();
  const settling = sameApp && (PLACES[next.app]?.soft || at.item === null || renamed(at) || performance.now() - arrived < ARRIVING);
  if (at && !at.root && pressed() && !settling) history.pushState(next, "");
  else history.replaceState(next, "");
}

export function openPanel(panel: Side) {
  const { panel: now } = useMobileNav.getState();
  if (now === panel) return;
  useMobileNav.setState({ panel, allApps: false });
  settled(() => {
    const at = entryOf(history.state);
    if (at?.panel) history.replaceState({ ...here(), panel, under: at.under }, "");
    else history.pushState({ ...here(), panel, under: at?.item }, "");
  });
}
export function closePanel() {
  if (!useMobileNav.getState().panel) return;
  useMobileNav.setState({ panel: null, allApps: false });
  settled(() => {
    const at = entryOf(history.state);
    if (!at?.panel) return;
    // 패널에서 바꾼 것이 있으면 패널의 자리가 그 항목의 자리가 되고, 없으면 패널을 열기 전으로 돌아간다.
    if (moved(at.under)) { history.replaceState(here(), ""); return; }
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
  if (useMobileNav.getState().panel && !entry.panel && entry.app === current() && entry.item !== readItem(entry.app)) {
    // 패널을 연 채 항목을 바꿨다. 뒤로 가기는 패널만 닫고 지금 보는 항목에 머문다.
    useMobileNav.setState({ panel: null, allApps: false });
    if (!moved(entry.item)) { history.replaceState(here(), ""); return; }
    travel(() => history.forward(), () => history.replaceState(here(), ""));
    return;
  }
  useMobileNav.setState({ panel: entry.panel ?? null, allApps: false });
  returning = true;
  try {
    if (entry.app !== current()) useDesktop.getState().open(entry.app);
    if (entry.item !== readItem(entry.app)) PLACES[entry.app]?.go(entry.item);
  } finally { returning = false; }
}

/** 모바일 화면이 뜰 때 한 번. 첫 자리 앞에 빈 자리를 하나 두어, 확인창이 떠 있을 때 뒤로 가기가 화면을 떠나지 않고 확인창부터 닫게 한다. */
export function startNav() {
  const first = entryOf(history.state);
  if (!first || first.root) {
    history.replaceState({ ...here(), root: true }, "");
    history.pushState(here(), "");
  } else history.replaceState(here(), "");
  useMobileNav.setState({ panel: null, allApps: false });
  ignored = 0; waiting = [];
  const stopApps = useDesktop.subscribe((state, before) => { if (state.focused !== before.focused) record(current()); });
  const stopItems = watchItems(record);
  window.addEventListener("popstate", goBack);
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, press, true);
  return () => { stopApps(); stopItems(); window.removeEventListener("popstate", goBack); for (const type of ["pointerdown", "keydown"]) window.removeEventListener(type, press, true); };
}

/** 왼쪽 패널에서 앱을 고른다. 그 앱에서 마지막에 하던 일이 보인다. 지금 앱을 다시 고르면 패널만 닫는다. */
export function pickApp(app: AppId) {
  if (app === current()) { closePanel(); return; }
  useDesktop.getState().open(app);
}
