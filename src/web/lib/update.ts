import { create } from "zustand";
import { BEAT_MS } from "../../update/notice";
import { UPDATE_PATH, type BeatAnswer, type UpdateAction, type UpdateView, type WindowReport } from "../../update/types";
import { openApp } from "./app-intent";
import { browserMode } from "./browser-mode";
import { useDesktop } from "./desktop-store";
import { autoUpdate, listenDeviceInstall } from "./device-install";
import { updateReason } from "./hold";
import { popoutApp } from "./popout";
import { confirmScreen } from "./web-screen";
import { busyReason, installScreen, listenInstalls } from "./web-install";
import { webAction } from "./web-update";

/*
 * 업데이트 확인의 화면 쪽. 이 PC의 서버(브라우저 모드면 이 브라우저)에 창의 상태를 알리고, 알림을 보일 차례인지 답을 받는다.
 * Windows 앱은 자동 업데이트를 켠 경우에만 새 버전과 작업 상태를 함께 확인한다.
 */

interface UpdateStore {
  view: UpdateView | null;
  /** 이 창이 알림을 보일 차례다 */
  notice: boolean;
  /** 화면 읽기 도구에 한 번 읽어 줄 릴리스 */
  announced: string | null;
  /** 서버가 업데이트 확인을 모르는 옛 버전이다(되돌린 경우). */
  unknown: boolean;
}
export const useUpdate = create<UpdateStore>(() => ({ view: null, notice: false, announced: null, unknown: false }));

const id = `w_${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;
let focusedAt = 0;
/** 창이 실제로 보이는가. 옛 Windows 앱(3.32.1까지)은 트레이로 숨긴 창도 보이는 것으로 알려 주므로 앱에 따로 묻는다(`bridge.js`). 답이 없으면 화면이 아는 대로 본다. */
const shown = () => new Promise<boolean>((resolve) => {
  if (document.hidden) return resolve(false);
  const alone = window.dispatchEvent(new CustomEvent("relay:ask-shown", { cancelable: true, detail: resolve }));
  if (alone) resolve(true); else setTimeout(() => resolve(true), 1000);
});
const report = (visible: boolean): WindowReport => ({
  id, shell: popoutApp ? "popout" : useDesktop.getState().shell === "mobile" ? "mobile" : "desktop", app: popoutApp,
  visible, focusedAt, held: updateReason(),
});

class Unknown extends Error {}
async function post(action: UpdateAction): Promise<UpdateView> {
  const response = await fetch(UPDATE_PATH, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action), cache: "no-store", keepalive: action.action === "leave" });
  if (response.status === 404) throw new Unknown();
  const data = await response.json() as UpdateView & { error?: { message?: string } };
  if (!response.ok) throw new Error(data.error?.message ?? `HTTP ${response.status}`);
  return data;
}
const send = (action: UpdateAction): Promise<UpdateView> => (browserMode ? webAction(action) : post(action));

let beating = false, again: ReturnType<typeof setTimeout> | undefined;
/** 창의 상태를 알리고 답대로 알림을 켜거나 내린다. 실패하면 다음 차례에 다시 한다. */
async function beat() {
  if (beating) return;
  beating = true;
  try {
    const { notice, announce, wait, windowsReady, ...view } = await send({ action: "beat", window: report(await shown()) }) as BeatAnswer;
    useUpdate.setState((state) => ({ view, notice, unknown: false, announced: announce && view.offer ? view.offer.release : state.announced }));
    if (!browserMode) void autoUpdate(windowsReady === true, () => useUpdate.getState().view, checkNow);
    // 앞 창이 알림을 내릴 때까지 잠깐 기다린다. 두 창에 함께 보이지 않게 한다.
    if (wait) soon(700);
  } catch (error) { if (error instanceof Unknown) useUpdate.setState({ unknown: true, notice: false }); }
  finally { beating = false; }
}
/** 서버가 막 바뀐 것 같으면 다음 차례를 기다리지 않고 묻는다. */
export const refreshUpdate = () => soon(0);
function soon(delay: number) { clearTimeout(again); again = setTimeout(() => void beat(), delay); }

let started = false;
/** 창이 뜰 때 한 번 부른다. */
export function startUpdates() {
  if (started) return;
  started = true;
  if (!browserMode) listenDeviceInstall();
  focusedAt = document.hasFocus() ? Date.now() : 0;
  const focus = () => { focusedAt = Date.now(); soon(150); };
  window.addEventListener("focus", focus);
  // 초점을 넘긴 창은 바로 한 번, 새 창이 소식을 전한 뒤 한 번 더 알려 알림을 넘긴다.
  window.addEventListener("blur", () => { void beat(); soon(500); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && document.hasFocus()) focusedAt = Date.now(); void beat(); });
  window.addEventListener("online", () => void send({ action: "online" }).catch(() => { /* 다음 확인 때 본다. */ }));
  window.addEventListener("pagehide", () => void send({ action: "leave", id }).catch(() => { /* 소식이 끊긴 창은 잊힌다. */ }));
  window.addEventListener("pageshow", (event) => { if (event.persisted) void beat(); });
  setInterval(() => void beat(), BEAT_MS);
  void beat();
  if (browserMode) { listenInstalls(() => void beat()); confirmScreen(); }
}

async function act(action: UpdateAction) { const view = await send(action); useUpdate.setState({ view }); return view; }
/** 목록을 지금 다시 본다(설정의 「다시 확인」). */
export async function checkNow() {
  useUpdate.setState((state) => ({ view: state.view && { ...state.view, checking: true } }));
  try { await act({ action: "check" }); } catch { useUpdate.setState((state) => ({ view: state.view && { ...state.view, checking: false, problem: "Relay 서버에 물어볼 수 없습니다." } })); }
}
/** 정기 확인 간격(분)을 바꾼다. 고른 값을 바로 보이고, 저장하지 못했으면 되돌린 뒤 false를 답한다. */
export async function setEvery(minutes: number): Promise<boolean> {
  const before = useUpdate.getState().view?.every;
  const show = (every: number | undefined) => useUpdate.setState((state) => ({ view: state.view && { ...state.view, every } }));
  show(minutes);
  try { await act({ action: "every", minutes }); return true; } catch { show(before); return false; }
}
/** ×: 이 기기에서 이 릴리스의 알림을 다시 띄우지 않는다. 설정의 표시는 남는다. */
export function closeNotice(release: string) {
  useUpdate.setState({ notice: false });
  void act({ action: "close", release }).catch(() => { /* 저장하지 못했으면 다음에 다시 보인다. */ });
}
/** 설정의 「업데이트」. 화면에 보인 그 릴리스만 설치하고, 끝날 때까지의 일은 useScreenInstall이 보인다. 지금은 브라우저 모드의 화면만 바꾼다. */
export async function installUpdate(release: string) {
  await installScreen(release, id);
  // 멈췄으면 그사이 새로 받은 목록으로 다시 보인다.
  void beat();
}
/** 지금 업데이트하면 안 되는 까닭. 일이 끝나면 null이 된다. */
export const installBlocked = () => busyReason(id);
export const UPDATE_ANCHOR = "update-settings";
/** 「설정 열기」: 알림을 접고 설정의 버전 항목으로 간다. 설치는 시작하지 않는다. */
export function openUpdateSettings(release: string) {
  useUpdate.setState({ notice: false });
  void act({ action: "fold", release }).catch(() => { /* 다음 소식 때 접힌다. */ });
  void openApp("settings", { anchor: UPDATE_ANCHOR });
}

/** 서버가 이 빌드로 바뀐 것이 사용자가 이 기기에서 설치한 결과인가. 아니면 열린 화면을 스스로 새로 고치지 않는다. */
export const approvedBuild = (state: UpdateStore, build: string | undefined) => state.unknown || (state.view?.server.approved === true && state.view.server.build === build);
