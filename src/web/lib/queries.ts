import { focusManager, queryOptions } from "@tanstack/react-query";
import type { ChainNode, Page, Session, SessionUpdate } from "../../session/session.types";
import { browserMode } from "./browser-mode";

export type QueryResult<T> = { data: T | undefined; error: Error | null; isPending: boolean };

export type BriefSession = Pick<Session, "id" | "provider" | "agent" | "providerSessionId" | "sessionName" | "summary" | "status">;
export type ListData<T = Session> = { schemaVersion: number; items: T[]; page: Page };
export type DetailData = { schemaVersion: number; session: Session; parentSession: BriefSession | null; childrenPage: Page };
export type ChainData = { schemaVersion: number; sessionId: string; items: ChainNode[]; truncated: boolean };
/** mode가 browser면 원격 서버가 내려준 화면을 브라우저로 직접 연 것이다(lib/browser-mode.ts). */
export type HealthData = { stage?: { candidate: string; generation?: string; takenAt?: string | null; checks: import("../../stage/status").Checks }; schemaVersion: number; dataDirectory: string; databasePath: string; appVersion: string; build?: string; mode?: "local" | "remote" | "browser"; storage?: { general: string; chat: string } | null; remote?: { url: string; deviceName?: string; deviceId?: string; reachable: boolean; latencyMs?: number; outbox: { pending: number; failed: number } } };
export type HistoryData = ListData<SessionUpdate>;

focusManager.setEventListener((handleFocus) => {
  const update = () => handleFocus(!document.hidden);
  document.addEventListener("visibilitychange", update);
  window.addEventListener("pageshow", update);
  update();
  return () => { document.removeEventListener("visibilitychange", update); window.removeEventListener("pageshow", update); };
});

/** 서버가 꺼져 있을 때 다시 켜는 명령. 기본 포트가 아니면 포트를 함께 적는다. */
export const startCommand = () => `relay web --headless${location.port && location.port !== "7474" ? ` --port ${location.port}` : ""}`;

/** 서버에 아예 닿지 못한 오류(꺼져 있거나 포트가 다르다). Windows에서는 화면이 relay:// 링크로 서버를 스스로 켠다. */
export class ConnectionError extends Error {
  constructor(cause: unknown) {
    const auto = /Win/i.test(navigator.platform);
    super(browserMode ? "원격 Relay에 연결할 수 없습니다. 네트워크를 확인하세요. 연결되면 저절로 다시 불러옵니다."
      : auto ?`Relay 서버에 연결할 수 없습니다. 설치한 Relay를 자동으로 켜는 중입니다. 처음이면 아래 서버 켜기를 누르고 브라우저 확인 창에서 항상 허용에 표시한 뒤 열기를 누르세요. 그래도 켜지지 않으면 터미널에서 ${startCommand()}로 서버를 켜세요`
      : `Relay 서버에 연결할 수 없습니다. 터미널에서 ${startCommand()}로 서버를 켜세요`, { cause });
    this.name = "ConnectionError";
  }
}

export function resource<T>(url: string, enabled = true) {
  return queryOptions({
    queryKey: ["relay", url], enabled, retry: false, networkMode: "always",
    refetchInterval: 3000, refetchIntervalInBackground: false, refetchOnWindowFocus: "always",
    queryFn: async ({ signal }): Promise<T> => {
      let response: Response;
      try { response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), cache: "no-store" }); }
      catch (error) {
        // 설치한 앱을 서버 없이 열었을 때처럼 서버에 닿지 못하면, 브라우저 오류문 대신 서버를 켜는 방법을 알린다.
        if (error instanceof TypeError) throw new ConnectionError(error);
        if (error instanceof DOMException && error.name === "TimeoutError") throw new Error("Relay 서버가 응답하지 않습니다", { cause: error });
        throw error;
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message ?? `HTTP ${response.status}`, { cause: response.status });
      if (data.schemaVersion !== 1) throw new Error("지원하지 않는 API 버전입니다.");
      return data;
    },
  });
}
