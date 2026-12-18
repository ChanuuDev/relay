import { create } from "zustand";
import { nativeDesktop, pageEnvironment } from "./environment";

/* 설치형 앱(PWA)의 세 가지 사실을 따로 본다: 지금 설치를 제안할 수 있는지, 이 화면이 어떤 창에서 열렸는지, 잠깐 전체화면을 켰는지.
   탭에서 전체화면을 켠 것은 설치한 것이 아니고, 설치했는지 모르는 탭은 그냥 브라우저다(설계 6.1절).
   설치 안내 페이지(web/install.ts)도 쓰므로 화면의 다른 모듈을 불러오지 않는다. */

/** Chromium의 설치 제안 이벤트. 표준 DOM 타입에는 아직 없다. */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** 휴대폰에서 설치를 시작하는 곳. 모바일 매니페스트는 이 페이지의 HTML에만 있다. */
export const INSTALL_PAGE = "/mobile/install";
/** 설치 안내에서 돌아오는 길이라는 표시. 서버가 referrer를 보내지 않아 탭에 남기고, 화면이 뜰 때 한 번 읽고 지운다. */
const RETURN_KEY = "relay-mobile-return";
export function markReturn() { try { sessionStorage.setItem(RETURN_KEY, "1"); } catch { /* 남기지 못하면 홈에서 시작한다. */ } }
export function takeReturn(): boolean {
  try { const marked = sessionStorage.getItem(RETURN_KEY) !== null; sessionStorage.removeItem(RETURN_KEY); return marked; } catch { return false; }
}

/** 이 화면이 열린 창. fullscreen은 홈 화면에서 전체화면으로 시작한 앱이다. */
export type DisplayMode = "browser" | "standalone" | "fullscreen";
const STANDALONE = ["(display-mode: standalone)", "(display-mode: window-controls-overlay)"];
const FULLSCREEN = "(display-mode: fullscreen)";
const matches = (query: string) => typeof window !== "undefined" && window.matchMedia(query).matches;
const byHand = () => matches("(pointer: coarse)");

function readMode(): DisplayMode {
  if (STANDALONE.some(matches) || (navigator as Navigator & { standalone?: boolean }).standalone === true) return "standalone";
  // 탭에서 F11이나 전체화면 API를 쓴 때도 같은 조건이 맞는다. 요소가 채운 것이 아니고 손가락으로 쓰는 기기일 때만 앱이다.
  return matches(FULLSCREEN) && !document.fullscreenElement && byHand() ? "fullscreen" : "browser";
}

interface InstallState {
  /** 브라우저가 지금 설치를 제안할 수 있으면 그 이벤트. 한 번 쓰면 비운다. */
  prompt: InstallPromptEvent | null;
  mode: DisplayMode;
  /** 이 화면이 설치된 앱 창 안에서 열려 있다. */
  standalone: boolean;
  /** 이 탭에서 방금 설치를 마쳤다. */
  installed: boolean;
  /** 설치 확인창을 닫았다. 쓰던 것은 그대로 이어 쓴다. */
  dismissed: boolean;
  install: () => Promise<void>;
}

export const useInstall = create<InstallState>((set, get) => ({
  prompt: null, mode: readMode(), standalone: readMode() !== "browser", installed: false, dismissed: false,
  install: async () => {
    const event = get().prompt;
    if (!event) return;
    set({ prompt: null, dismissed: false });
    await event.prompt();
    const { outcome } = await event.userChoice;
    set(outcome === "accepted" ? { installed: true } : { dismissed: true });
  },
}));

/** 전체화면 보기. 설치 여부와는 다른 일이라 따로 둔다. available은 이 기기에서 지금 누를 수 있는가이다. */
export const useFullscreen = create<{ available: boolean; active: boolean }>(() => ({ available: false, active: false }));
const readFullscreen = () => ({
  // 홈 화면에서 전체화면으로 시작한 앱은 화면이 끌 수 없으므로 단추를 두지 않는다.
  available: Boolean(document.fullscreenEnabled && document.documentElement.requestFullscreen) && useInstall.getState().mode !== "fullscreen",
  active: document.fullscreenElement !== null && document.fullscreenElement !== undefined,
});
/** 켜거나 끈다. 사용자가 누른 그 자리에서 부른다. 패널과 확인창까지 함께 보이도록 문서 전체를 키운다. 하지 못했으면 false. */
export async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen({ navigationUI: "hide" });
    return true;
  } catch { return false; }
}

/** 설치 제안·설치 완료·앱 창 여부·전체화면을 따라간다. */
export function followInstall() {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    if (nativeDesktop()) return;
    useInstall.setState({ prompt: event as InstallPromptEvent });
  });
  window.addEventListener("appinstalled", () => useInstall.setState({ prompt: null, installed: true, dismissed: false }));
  const update = () => {
    // 앱 창에서 전체화면을 켜면 display-mode가 fullscreen으로 바뀐다. 그동안은 앞서 안 창을 그대로 둔다.
    if (!document.fullscreenElement) { const mode = readMode(); useInstall.setState({ mode, standalone: mode !== "browser" }); }
    useFullscreen.setState(readFullscreen());
  };
  for (const query of [...STANDALONE, FULLSCREEN]) window.matchMedia(query).addEventListener("change", update);
  document.addEventListener("fullscreenchange", update);
  update();
}

/** 설치 안내를 고르는 기기 구분. */
export type InstallPlace = "ios" | "android" | "inapp" | "insecure" | "desktop";
export function installPlace({ ua, platform, touches, secure }: { ua: string; platform: string; touches: number; secure: boolean }): InstallPlace {
  // iPadOS는 Mac이라고 알린다. 손가락이 여럿 닿는 Mac은 iPad다.
  const ios = /iPhone|iPad|iPod/.test(ua) || (platform === "MacIntel" && touches > 1), android = /Android/.test(ua);
  if (!ios && !android) return "desktop";
  // 앱 안에서 뜬 브라우저는 홈 화면에 앱을 넣지 못한다. Android의 웹뷰는 주소에 wv를, iOS의 웹뷰는 Safari라는 말을 빼고 알린다.
  if (/KAKAOTALK|NAVER\(|Instagram|FBAN|FBAV|\bLine\/|DaumApps|; wv\)/i.test(ua) || (ios && !/Safari\//.test(ua))) return "inapp";
  if (!secure) return "insecure";
  return ios ? "ios" : "android";
}
export const currentPlace = () => installPlace({ ua: navigator.userAgent, platform: navigator.platform, touches: navigator.maxTouchPoints, secure: window.isSecureContext });

/** 지금 실행 상태를 한 줄로. */
export const modeLabel = (mode: DisplayMode) => (mode === "fullscreen" ? "전체화면으로 실행 중" : mode === "standalone" ? "독립 창에서 실행 중" : "브라우저에서 실행 중");

/** WebView2의 display-mode도 browser일 수 있으므로 Windows 앱을 먼저 구분한다. */
export function runningIn(mode: DisplayMode) {
  if (nativeDesktop()) return pageEnvironment === "staging" ? "Windows 데스크톱 앱 · 스테이징" : "Windows 데스크톱 앱";
  return mode === "browser" ? "브라우저 탭에서 보는 중" : "설치형 웹앱(PWA)";
}
