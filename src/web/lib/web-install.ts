import { create } from "zustand";
import { currentRelease, type ReleaseIndex } from "../../release/offer";
import { heldBy, LEASE_MS } from "../../update/notice";
import { updateReason } from "./hold";
import { reloadFor } from "./build";
import { cancelScreen, failedScreen, keepsScreens, prepareScreen, useScreen } from "./web-screen";
import { freshIndex, knownIndex, windowsNow } from "./web-update";

/*
 * 브라우저 모드에서 「업데이트」를 누른 뒤의 일. 이 브라우저의 화면만 바꾼다: 확인 → 받기 → 다시 확인 → 고르기 → 새로 고침.
 * 어느 단계든 멈추면 쓰던 화면 그대로이고, 다시 누르기 전에는 이어서 하지 않는다. 누른 탭 하나만 일하고 나머지 탭은 끝난 뒤 새로 연다.
 */

interface Install {
  phase: "check" | "download" | "switch" | null;
  /** 누른 릴리스. 멈춘 까닭은 이 릴리스의 것이다. */
  release: string | null;
  done: number; total: number;
  /** 마지막으로 멈춘 까닭. 다시 누르면 지운다. */
  problem: string | null;
  /** 다른 탭에서 새로 고른 화면. 이 탭도 하던 일이 끝나면 새로 연다. */
  switched: string | null;
}
export const useScreenInstall = create<Install>(() => ({ phase: null, release: null, done: 0, total: 0, problem: null, switched: null }));
const set = useScreenInstall.setState;

const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("relay-update");
/** 다른 탭의 부탁을 듣는다. report는 이 탭의 상태(쓰던 글, 보내는 중)를 바로 알리는 일이다. */
export function listenInstalls(report: () => void) {
  channel?.addEventListener("message", ({ data }: MessageEvent<{ type?: string; build?: string } | null>) => {
    if (data?.type === "report") report();
    if (data?.type === "switched" && data.build) set({ switched: data.build });
  });
}

/** 지금 바꾸면 안 되는 까닭. me는 이 탭의 이름이고, 다른 탭은 since 뒤에 알린 것만 본다.
 *  답이 없는 탭(닫혔거나 잠든 탭)은 막지 않는다. 화면을 바꿔도 그 탭은 쓰던 화면 그대로 있고, 깨어난 뒤 하던 일이 없을 때만 스스로 새로 연다. */
export function busyReason(me: string, since = Date.now() - LEASE_MS): string | null {
  const mine = updateReason();
  if (mine) return mine;
  const others = windowsNow();
  for (const [id, item] of Object.entries(others.windows)) if (id === me || item.at < since) delete others.windows[id];
  const [first] = heldBy(others, Date.now()).held;
  return first ? `다른 탭: ${first.reason}` : null;
}

class Stopped extends Error {}
let cancelled = false;
const goOn = () => { if (cancelled) throw new Stopped(); };
const buildOf = (index: ReleaseIndex | null, release: string) => index?.releases.find((item) => item.id === release)?.components.web.build ?? null;

/** 고른 릴리스를 지금 열어도 되는지 본다. 목록을 새로 받아 철회되거나 바뀌지 않았는지, 어느 탭에도 하던 일이 없는지 확인한다. 열 화면의 빌드를 돌려준다. */
async function ready(release: string, me: string): Promise<string> {
  // 다른 탭은 몇 초에 한 번 알리므로 지금 상태를 물어보고 잠깐 기다린다.
  const asked = Date.now();
  channel?.postMessage({ type: "report" });
  const [index] = await Promise.all([freshIndex(), new Promise((resolve) => setTimeout(resolve, 600))]);
  goOn();
  const now = currentRelease(index);
  if (now?.id !== release || now.withdrawn) throw new Error("고른 버전이 더 이상 최신이 아닙니다. 위의 내용을 다시 보고 눌러 주세요.");
  const busy = busyReason(me, asked);
  if (busy) throw new Error(`${busy}. 끝난 뒤 다시 눌러 주세요.`);
  return now.components.web.build;
}
/** 한 브라우저에서 한 번에 하나만 한다. */
const alone = (run: () => Promise<void>): Promise<void> => (navigator.locks
  ? navigator.locks.request("relay-update-install", { ifAvailable: true }, (lock) => { if (!lock) throw new Error("다른 탭에서 업데이트하고 있습니다."); return run(); }) as unknown as Promise<void>
  : run());

export async function installScreen(release: string, me: string) {
  if (useScreenInstall.getState().phase) return;
  cancelled = false;
  set({ phase: "check", release, done: 0, total: 0, problem: null });
  try {
    await alone(async () => {
      const build = await ready(release, me);
      // 화면을 보관하지 못하는 브라우저는 서버의 지금 화면을 그대로 열므로 새로 열기만 하면 된다.
      if (await keepsScreens()) {
        goOn();
        set({ phase: "download" });
        await prepareScreen(build, (done, total) => set({ done, total }));
        goOn();
        set({ phase: "switch" });
        if (await ready(release, me) !== build) throw new Error("고른 버전의 화면이 바뀌었습니다. 다시 눌러 주세요.");
        await useScreen(build);
      }
      channel?.postMessage({ type: "switched", build });
      reloadFor(build, true);
    });
  } catch (error) { set({ phase: null, problem: cancelled ? null : (error as Error).message }); }
}
/** 받는 동안만 멈출 수 있다. 쓰던 화면은 그대로다. */
export function cancelInstall() {
  if (useScreenInstall.getState().phase === "switch") return;
  cancelled = true;
  cancelScreen();
}
/** 앞서 고른 화면이 열리지 않아 되돌렸으면 그 까닭을 보인다. */
export async function recallFailure(release: string) {
  const failed = await failedScreen();
  if (failed && failed === buildOf(await knownIndex(), release)) set((state) => (state.phase || state.release === release ? {} : { release, problem: "새 화면이 열리지 않아 쓰던 화면으로 되돌렸습니다. 다시 눌러 볼 수 있습니다." }));
}
