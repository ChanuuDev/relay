import { browserMode } from "./browser-mode";
import { pageBuild } from "./build";

/* 브라우저 모드의 화면 바꾸기. 화면 파일은 서비스 워커(sw-web.ts)가 빌드별로 보관하고, 여기서는 받기·고르기·떴다는 소식을 시킨다. */

interface Answer { ok?: true; error?: string; done?: number; total?: number; pin?: { build: string; confirmed: boolean; failed?: string } | null }
const worker = () => navigator.serviceWorker?.controller ?? null;
/** 강제로 새로 고친 탭은 워커가 맡지 않지만, 다음에 열 화면은 워커가 정한다. 그래서 설치된 워커를 찾아 시킨다. */
const anyWorker = async () => worker() ?? (await navigator.serviceWorker?.getRegistration())?.active ?? null;

/** 워커에 일을 시키고 답을 기다린다. 소식(progress)이 이어지는 동안은 계속 기다리고, 30초 동안 아무 말이 없으면 그만둔다. */
async function ask(message: { type: string; build?: string }, progress?: (done: number, total: number) => void): Promise<Answer> {
  const target = await anyWorker();
  if (!target) throw new Error("이 브라우저가 화면을 보관하지 못합니다.");
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => { clearTimeout(timer); timer = setTimeout(() => { port1.close(); reject(new Error("새 화면을 받다가 멈췄습니다. 다시 눌러 주세요.")); }, 30_000); };
    wait();
    port1.onmessage = (event: MessageEvent<Answer>) => {
      const answer = event.data;
      if (answer.total !== undefined) { wait(); progress?.(answer.done ?? 0, answer.total); return; }
      clearTimeout(timer); port1.close();
      if (answer.error) reject(new Error(answer.error)); else resolve(answer);
    };
    target.postMessage(message, [port2]);
  });
}

/** 앞서 고른 화면이 열리지 않아 되돌렸으면 그 빌드. 설정에 까닭을 보일 때 쓴다. */
export const failedScreen = async () => { try { return (await ask({ type: "relay-web-screen" })).pin?.failed ?? null; } catch { return null; } };
/** 새 화면을 받아 둔다. 지금 화면은 그대로다. */
export const prepareScreen = (build: string, progress: (done: number, total: number) => void) => ask({ type: "relay-web-prepare", build }, progress);
/** 다음에 열 화면으로 고른다. 기다리던 새 워커가 있으면 이때 자리를 넘긴다. */
export async function useScreen(build: string) {
  await ask({ type: "relay-web-use", build });
  (await navigator.serviceWorker.getRegistration())?.waiting?.postMessage({ type: "relay-web-takeover" });
}
/** 받던 화면을 그만 받는다. */
export const cancelScreen = () => void anyWorker().then((target) => target?.postMessage({ type: "relay-web-cancel" }));
/** 이 브라우저가 고른 화면을 보관하고 여는가. 아니면 늘 서버의 지금 화면을 연다. */
export const keepsScreens = async () => await anyWorker() !== null;

/** 화면이 뜬 뒤 한 번: 새로 고른 화면이 제대로 열렸다고 알린다. 이 소식이 없으면 워커가 앞 화면으로 되돌린다. */
export function confirmScreen() {
  if (!browserMode) return;
  const tell = () => { clearTimeout(timer); window.removeEventListener("pagehide", tell); worker()?.postMessage({ type: "relay-web-ok", build: pageBuild }); };
  const timer = setTimeout(tell, 3000);
  // 잠깐 보고 닫은 것은 실패가 아니다.
  window.addEventListener("pagehide", tell);
}
