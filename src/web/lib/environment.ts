import { environmentConflict, type RelayEnvironment } from "@relay/core";

/** 이 화면을 내려준 쪽의 환경. 로컬 서버(assets.ts의 pageFor)나 호스팅 nginx가 HTML에 적어 둔다. 비어 있으면 운영이다. */
export const pageEnvironment: RelayEnvironment = typeof document !== "undefined" && document.querySelector<HTMLMetaElement>('meta[name="relay-environment"]')?.content === "staging" ? "staging" : "production";

// 페이지가 열린 시점의 세대만 쓴다. 서버 재연결 시 새 세대를 따라가면 이전 탭의 저장이 섞인다.
const generation = pageEnvironment === "staging" && document.querySelector<HTMLMetaElement>('meta[name="relay-environment"]')?.dataset.generation;
if (generation) {
  const send = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : undefined;
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    if (method === "GET" || method === "HEAD") return send(input, init);
    const target = new URL(request?.url ?? String(input), document.baseURI);
    if (target.origin !== location.origin || !target.pathname.startsWith("/api/v1/")) return send(input, init);
    const headers = new Headers(init?.headers ?? request?.headers);
    headers.set("Relay-Generation", generation);
    return send(input, { ...init, headers });
  }) as typeof fetch;
}

export const relayIcon = pageEnvironment === "staging" ? "/icons/stage/app-192.png" : "/icons/mobile/app-192.png";

/** 통합 창과 독바의 앱 창에 Windows 앱이 주입하는 브리지. */
export const nativeDesktop = () => typeof window !== "undefined" && "relayPreview" in window;

/** 창 제목. 시험 화면은 작업 표시줄과 탭에서도 바로 가려진다. */
export const titled = (title: string) => (pageEnvironment === "staging" ? `시험 · ${title}` : title);

/** 이 화면이 그 서버에 로그인 정보를 보내면 안 되는 까닭. 보내도 되면 null. */
export const serverConflict = (health: unknown) => environmentConflict(pageEnvironment, health);
