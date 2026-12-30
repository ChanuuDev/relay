import { create } from "zustand";
import type { UpdateView } from "../../update/types";
import { pageEnvironment } from "./environment";
import { updateReason } from "./hold";
import { popoutApp } from "./popout";

declare global {
  interface Window { relayCancelUpdate?: () => Promise<void>; relayInstallUpdate?: (release: string, manual?: boolean) => Promise<void> }
}

const installErrors: Record<string, string> = {
  busy: "진행 중인 작업을 마친 뒤 다시 시도하세요.",
  unsaved: "다른 창에 저장하지 않은 내용이 있습니다. 저장 후 다시 시도하세요.",
  pending: "원격 연결과 전송 대기 중인 항목을 확인하세요.",
  server: "이 PC의 Relay 서버 상태를 확인할 수 없습니다.",
  download: "설치 파일을 받거나 검증하지 못했습니다. 연결과 공개 버전을 다시 확인하세요.",
  helper: "Windows 설치 도우미를 시작하지 못했습니다.",
};

/** 직접 누른 업데이트가 기다리는 까닭. 도는 봇은 다시 켜진 뒤 이어지므로 기다리지 않고, 끊기거나 잃는 일만 기다린다. */
const manualWaits: Record<string, string> = {
  busy: "Git 작업이나 보내는 중인 메시지가 끝나면 업데이트합니다.",
  unsaved: "다른 창에 저장하지 않은 내용이 있습니다. 저장하면 업데이트합니다.",
  pending: "연결이 복구되고 전송이 끝나면 업데이트합니다.",
  server: "이 PC의 Relay 서버가 응답하면 업데이트합니다.",
};

// 이 PC의 Windows 앱에서만 사용한다. 별도 설정 창을 닫아도 메인 창이 계속 확인한다.
const ENABLED = "relay-auto-update-v1", PAUSED = "relay-paused-update-v1";
const GRACE_MS = 15_000;
function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
const prefs = () => ({ automatic: read(ENABLED) === "on", paused: read(PAUSED) });
interface State {
  automatic: boolean;
  paused: string | null;
  queued: string | null;
  preferenceError: boolean;
  waiting: string | null;
  installing: boolean;
  cancelling: boolean;
  percent: number;
  failure: { release: string; message: string } | null;
}
export const useDeviceInstall = create<State>(() => ({
  ...prefs(), queued: null, preferenceError: false, waiting: null, installing: false, cancelling: false, percent: 0, failure: null,
}));
const { getState, setState } = useDeviceInstall;
let ready: { release: string; since: number } | null = null;
let checking = false, owner = false;
let channel: BroadcastChannel | undefined;

function report(change: Partial<State>) {
  setState(change);
  channel?.postMessage({ state: change });
}
function reset() { ready = null; }
export function setAutomatic(enabled: boolean) {
  try {
    localStorage.setItem(ENABLED, enabled ? "on" : "off");
    reset();
    report({ ...prefs(), queued: null, waiting: null, preferenceError: false });
  } catch { setState({ preferenceError: true }); }
}

export function listenDeviceInstall() {
  if (!window.relayInstallUpdate || pageEnvironment !== "production") return;
  // 실제 설치를 요청한 창만 Windows의 취소 명령을 호출할 수 있다.
  channel = new BroadcastChannel("relay-device-install");
  channel.onmessage = ({ data }) => {
    if (data.active) reset();
    else if (data.cancel && owner) void cancelDevice();
    else if (data.state && !owner) setState(data.state);
    else if (data.sync && (owner || !popoutApp)) channel?.postMessage({ state: getState() });
  };
  channel.postMessage({ sync: true });
  window.addEventListener("storage", (event) => {
    if (!event.key || event.key === ENABLED || event.key === PAUSED) {
      reset();
      setState({ ...prefs(), waiting: null });
    }
  });
  window.addEventListener("relay:update-progress", (event) => {
    if (owner) report({ percent: (event as CustomEvent<number>).detail });
  });
  // 새 메시지를 쓰거나 조작하는 중에는 재시작을 미룬다.
  const active = () => {
    reset();
    if (popoutApp && (getState().automatic || getState().queued)) channel?.postMessage({ active: true });
  };
  for (const name of ["keydown", "pointerdown", "input"]) window.addEventListener(name, active, true);
}

export function cancelWaiting(release: string) {
  reset();
  if (getState().automatic) pause(release);
  report({ queued: null, waiting: null });
}

export async function cancelDevice() {
  if (!owner) return channel?.postMessage({ cancel: true });
  report({ cancelling: true });
  try { await window.relayCancelUpdate?.(); }
  catch { report({ cancelling: false }); }
}

function pause(release: string | null) {
  try {
    if (release) localStorage.setItem(PAUSED, release);
    else localStorage.removeItem(PAUSED);
  } catch { /* 저장할 수 없으면 이 실행 동안만 기억한다. */ }
  setState({ paused: release });
}

/** auto: 화면이 스스로 다시 시도한다 · manual: 사용자가 이 릴리스를 직접 눌렀다(기다리다 다시 시도하는 것도 같다). */
export async function installDevice(release: string, auto: boolean, check: () => Promise<void>, manual = !auto) {
  if (getState().installing || !window.relayInstallUpdate) return;
  reset();
  const held = updateReason();
  if (held) return report({ queued: manual ? release : null, waiting: held, failure: null });
  owner = true;
  report({ installing: true, queued: null, percent: 0, cancelling: false, failure: null, waiting: null });
  // Setup 실행 뒤 이전 버전으로 다시 켜지는 경우에도 같은 설치를 반복하지 않는다.
  if (auto) pause(release);
  try {
    await window.relayInstallUpdate(release, manual);
  } catch (error) {
    owner = false;
    const code = error instanceof Error ? error.message : String(error);
    // 수동으로 누른 경우도 선택한 릴리스 하나만 기다린다. 이후 버전의 자동 설치 설정은 바꾸지 않는다.
    // 자동으로 시도한 것은 줄에 넣지 않는다. 줄에 있으면 직접 누른 것으로 보고 봇 작업을 기다리지 않는다.
    const retry = ["busy", "pending", "unsaved", "server"].includes(code);
    if (retry && auto) pause(null);
    if (!retry && (code === "cancelled" || getState().automatic)) pause(release);
    report({ installing: false, cancelling: false, queued: retry && manual ? release : null,
      waiting: !retry ? null : manual ? manualWaits[code]! : "진행 중인 작업이 끝나면 업데이트를 다시 시도합니다.",
      failure: retry || code === "cancelled" ? null
      : { release, message: installErrors[code] ?? "업데이트를 시작하지 못했습니다." } });
    if (code === "download") await check();
  }
}

async function blocked(manual: boolean) {
  const response = await fetch("/api/v1/health", { cache: "no-store", signal: AbortSignal.timeout(4000) });
  if (!response.ok) return installErrors.server;
  type Link = { reachable: boolean; outbox?: { pending: number } };
  const health = await response.json() as { status: string; stage?: unknown; mode?: string; remote?: Link; dataService?: Link };
  if (health.status !== "ok" || health.stage) return installErrors.server;
  if (response.headers.get("Relay-Activity") !== "idle") {
    if (!manual) return "봇이 작업을 마칠 때까지 자동 업데이트를 기다립니다. 설정에서 ‘업데이트’를 누르면 바로 설치합니다.";
    if (response.headers.get("Relay-Restart") !== "safe") return manualWaits.busy!;
  }
  const link = health.remote ?? health.dataService;
  if ((link || health.mode === "remote") && (link?.reachable !== true || link.outbox?.pending !== 0))
    return "연결이 복구되고 전송이 끝나면 자동으로 업데이트합니다.";
  return updateReason();
}

function eligible(view: UpdateView | null) {
  const { automatic, paused, queued, installing } = getState();
  const offer = view?.offer;
  if (installing || view?.scope !== "device" || !view.installed.app || view.checking || view.problem || !view.checkedAt || !offer || offer.blocked) return null;
  const enabled = automatic && read(ENABLED) === "on" && offer.release !== paused;
  return queued === offer.release || enabled ? offer.release : null;
}

/** 정상 응답을 받은 메인 창 하나만 설치를 시작한다. 설치기는 다운로드 전과 재시작 직전에 다시 검사한다. */
export async function autoUpdate(windowsReady: boolean, current: () => UpdateView | null, check: () => Promise<void>) {
  if (popoutApp || !window.relayInstallUpdate || pageEnvironment !== "production" || checking) return;
  const view = current();
  if (getState().queued && view && !view.checking && !view.problem && view.offer?.release !== getState().queued) {
    report({ queued: null, waiting: null });
  }
  const release = eligible(view), manual = release !== null && getState().queued === release;
  if (!release) {
    reset();
    if (getState().waiting && !getState().queued) report({ waiting: null });
    return;
  }
  checking = true;
  try {
    const reason = windowsReady ? await blocked(manual).catch(() => installErrors.server)
      : "열린 창의 작업과 저장 상태를 확인한 뒤 자동으로 업데이트합니다.";
    if (eligible(current()) !== release) return reset();
    if (reason) {
      reset();
      if (getState().waiting !== reason) report({ waiting: reason });
      return;
    }
    if (ready?.release !== release) {
      ready = { release, since: performance.now() };
      report({ waiting: "15초 동안 작업이 없으면 업데이트하고 Relay를 다시 시작합니다." });
    } else if (performance.now() - ready.since >= GRACE_MS) {
      void installDevice(release, true, check, manual);
    }
  } finally { checking = false; }
}
