import type { WindowReport } from "./types";

/*
 * 떠 있는 Relay 창 가운데 어느 창에 업데이트 알림을 보일지 정한다. 로컬 화면은 서버가, 브라우저 모드는 localStorage에 담은 같은 상태로 정한다.
 * 통합 창(휴대폰 화면 포함)이 보이면 그 창, 아니면 가장 최근에 쓴 앱 창 하나다. 앞 창이 알림을 내린 것을 확인한 뒤에만 다음 창에 준다.
 */

/** 보이는 창은 5초마다 알린다. 이보다 오래 소식이 없으면 멈췄거나 닫힌 창이다. */
export const BEAT_MS = 5000;
export const LEASE_MS = 12_000;
/** 가려진 창은 브라우저가 시계를 늦추므로(길게는 1분에 한 번) 오래 기다린다. */
export const HIDDEN_MS = 10 * 60_000;
export const FOLD_MS = 12 * 60 * 60_000;

export interface Windows {
  windows: Record<string, WindowReport & { at: number }>;
  shown: { id: string; release: string } | null;
  /** 화면 읽기 도구에 알린 릴리스 */
  announced: string | null;
  /** 「설정 열기」로 접은 릴리스. ×와 달리 하루의 절반이 지나면 다시 보인다. */
  folded: { release: string; at: number } | null;
}
export const noWindows = (): Windows => ({ windows: {}, shown: null, announced: null, folded: null });

type Seen = WindowReport & { at: number };
const fresh = (item: Seen, now: number) => now - item.at < (item.visible ? LEASE_MS : HIDDEN_MS);

/** 닫히기 직전의 숨김 보고가 leave보다 늦게 닿을 수 있다. 다운로드 전에는 보이는 창과 같은 시간만 기다린다.
 *  실제 종료는 Windows 설치기가 열려 있는 모든 창에서 다시 허락을 받아야 한다. */
export const windowsReady = (state: Windows, now: number) =>
  !Object.values(state.windows).some((item) => item.held && now - item.at < LEASE_MS);

/** 알림을 보일 창. 보이는 창이 없으면 null이다(트레이에만 있으면 창을 띄우지 않고 기다린다). */
export function ownerOf(state: Windows, now: number): string | null {
  const seen = Object.values(state.windows).filter((item) => item.visible && fresh(item, now));
  const whole = seen.filter((item) => item.shell !== "popout");
  return (whole.length ? whole : seen).sort((a, b) => b.focusedAt - a.focusedAt || a.id.localeCompare(b.id))[0]?.id ?? null;
}

/** 창의 소식을 받아 적고, 이 창이 알림(release)을 보일 차례인지 답한다. release가 null이면 보일 알림이 없다. */
export function beat(state: Windows, report: WindowReport, release: string | null, now: number): { notice: boolean; announce: boolean; wait: boolean } {
  for (const [id, item] of Object.entries(state.windows)) if (now - item.at > HIDDEN_MS) delete state.windows[id];
  state.windows[report.id] = { ...report, at: now };
  const folded = state.folded !== null && state.folded.release === release && now - state.folded.at < FOLD_MS;
  const mine = release !== null && !folded && ownerOf(state, now) === report.id;
  if (!mine) {
    // 이 답을 받은 창은 알림을 내린다. 그때부터 다음 창이 보일 수 있다.
    if (state.shown?.id === report.id) state.shown = null;
    return { notice: false, announce: false, wait: false };
  }
  const holder = state.shown && state.shown.id !== report.id ? state.windows[state.shown.id] : undefined;
  if (holder && holder.visible && now - holder.at < LEASE_MS) return { notice: false, announce: false, wait: true };
  const announce = state.announced !== release;
  state.announced = release;
  state.shown = { id: report.id, release };
  return { notice: true, announce, wait: false };
}

export function leave(state: Windows, id: string) {
  delete state.windows[id];
  if (state.shown?.id === id) state.shown = null;
}

/** 지금 바꾸면 안 되는 창의 까닭. unsure는 보이던 창인데 소식이 끊겨 확인할 수 없는 창이다. */
export function heldBy(state: Windows, now: number): { held: { app: string | null; reason: string }[]; unsure: { app: string | null }[] } {
  const held: { app: string | null; reason: string }[] = [], unsure: { app: string | null }[] = [];
  for (const item of Object.values(state.windows)) {
    if (now - item.at > HIDDEN_MS) continue;
    if (item.held) held.push({ app: item.app, reason: item.held });
    else if (!fresh(item, now)) unsure.push({ app: item.app });
  }
  return { held, unsure };
}
