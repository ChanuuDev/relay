import { create } from "zustand";
import type {
  BotScheduleInput, BotScheduleListResponse, BotScheduleResponse, BotScheduleView, NativeBotEngine, NativeBotEngineStatus, NativeBotInput, NativeBotListResponse, NativeBotMemoryFile, NativeBotMemoryResponse, NativeBotModels, NativeBotModelsResponse, NativeBotRate, NativeBotResponse, NativeBotTextResponse, NativeBotView,
} from "@relay/core";

/* Relay 내장 봇(Relay가 에이전트 CLI를 직접 띄우는 봇)의 설정 화면 상태. `/api/v1/bots/native*`를 읽고 쓴다.
   봇은 이 PC에서 돌므로 원격 모드에서도 이 PC의 Relay가 답한다. 이 경로가 없는 서버(브라우저 모드, 옛 서버)에서는 available이 false다. */

export type { BotScheduleInput, BotScheduleView, NativeBotEngine, NativeBotEngineStatus, NativeBotInput, NativeBotMemoryFile, NativeBotModels, NativeBotView };

const API = "/api/v1/bots/native";
export const NATIVE_ADAPTER = "native";
/** 채팅 봇 목록의 대상 ID(`native:<봇 ID>`)에서 봇 ID를 꺼낸다. 내장 봇이 아니면 null. */
export const nativeBotId = (targetId: string | null | undefined) => (targetId?.startsWith(`${NATIVE_ADAPTER}:`) ? targetId.slice(NATIVE_ADAPTER.length + 1) : null);

class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request<T>(url: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: body === undefined ? "GET" : "POST", cache: "no-store", signal: AbortSignal.timeout(30_000),
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch { throw new ApiError("Relay 서버에 연결할 수 없습니다.", 0); }
  let data: unknown = null;
  try { data = await response.json(); } catch { /* 본문 없는 오류 */ }
  if (!response.ok) throw new ApiError((data as { error?: { message?: string } } | null)?.error?.message ?? `요청을 처리하지 못했습니다 (HTTP ${response.status}).`, response.status);
  return data as T;
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");

interface NativeBotsState {
  /** null: 아직 모름 · true: 이 서버에서 봇을 만들 수 있음 · false: 이 서버에는 내장 봇이 없음 */
  available: boolean | null;
  items: NativeBotView[];
  /** 에이전트 CLI들의 상태. 아직 모르면 null이다. */
  engines: NativeBotEngineStatus[] | null;
  /** 에이전트마다 쓸 수 있는 모델과 추론 강도. 아직 모르는 에이전트는 들어 있지 않다(설정 창을 열 때 읽는다). */
  models: Partial<Record<NativeBotEngine, NativeBotModels>>;
  rate: NativeBotRate | null;
  apiKeySource: string | null;

  refresh(): Promise<void>;
  loadModels(engine: NativeBotEngine): Promise<void>;
  create(input: Partial<NativeBotInput> & { name: string }): Promise<NativeBotView>;
  update(id: string, patch: Partial<NativeBotInput>): Promise<NativeBotView>;
  remove(id: string, purge: boolean): Promise<void>;
  /** 거부된 명령의 규칙을 그 봇의 허락 목록에 더한다. 이미 있으면 그대로 둔다. */
  allow(id: string, rule: string): Promise<NativeBotView>;
  readSoul(id: string): Promise<string>;
  writeSoul(id: string, text: string): Promise<string>;
  memory(id: string): Promise<NativeBotMemoryFile[]>;
  readMemory(id: string, name: string): Promise<string>;
  writeMemory(id: string, name: string, text: string): Promise<NativeBotMemoryFile[]>;
  removeMemory(id: string, name: string): Promise<NativeBotMemoryFile[]>;
  schedules(id: string): Promise<BotScheduleView[]>;
  createSchedule(id: string, input: BotScheduleInput): Promise<BotScheduleView>;
  updateSchedule(id: string, scheduleId: string, patch: Partial<BotScheduleInput>): Promise<BotScheduleView>;
  runSchedule(id: string, scheduleId: string): Promise<BotScheduleView>;
  removeSchedule(id: string, scheduleId: string): Promise<BotScheduleView[]>;
}

export const useNativeBots = create<NativeBotsState>((set, get) => {
  const put = (bot: NativeBotView) => set((state) => ({
    items: state.items.some((item) => item.id === bot.id) ? state.items.map((item) => (item.id === bot.id ? bot : item)) : [...state.items, bot],
  }));
  const one = (id: string) => `${API}/${encodeURIComponent(id)}`;

  return {
    available: null, items: [], engines: null, models: {}, rate: null, apiKeySource: null,

    async refresh() {
      try {
        const data = await request<NativeBotListResponse>(API);
        set({ available: true, items: data.items, engines: data.engines, rate: data.rate, apiKeySource: data.apiKeySource });
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) set({ available: false, items: [] });
      }
    },

    async loadModels(engine) {
      let listed: NativeBotModels | undefined;
      try { listed = (await request<NativeBotModelsResponse>(`${API}/engines?engine=${engine}`)).engines[0]; } catch (error) {
        // 앞서 읽은 목록이 있으면 그대로 둔다.
        listed = get().models[engine] ?? { engine, models: [], base: { efforts: [] }, error: errorText(error) };
      }
      if (listed) set((state) => ({ models: { ...state.models, [engine]: listed } }));
    },

    async create(input) {
      const { bot } = await request<NativeBotResponse>(API, input);
      put(bot);
      return bot;
    },

    async update(id, patch) {
      const { bot } = await request<NativeBotResponse>(one(id), patch);
      put(bot);
      return bot;
    },

    async remove(id, purge) {
      await request(`${one(id)}/delete`, { purge });
      set((state) => ({ items: state.items.filter((item) => item.id !== id) }));
    },

    async allow(id, rule) {
      // 다른 창에서 고친 것을 덮어쓰지 않게 지금 값을 읽고 더한다.
      const { bot } = await request<NativeBotResponse>(one(id));
      if (bot.allowedTools.includes(rule)) { put(bot); return bot; }
      return get().update(id, { allowedTools: [...bot.allowedTools, rule] });
    },

    async readSoul(id) { return (await request<NativeBotTextResponse>(`${one(id)}/soul`)).text; },
    async writeSoul(id, text) { return (await request<NativeBotTextResponse>(`${one(id)}/soul`, { text })).text; },
    async memory(id) { return (await request<NativeBotMemoryResponse>(`${one(id)}/memory`)).files; },
    async readMemory(id, name) { return (await request<NativeBotTextResponse>(`${one(id)}/memory?name=${encodeURIComponent(name)}`)).text; },
    async writeMemory(id, name, text) { return (await request<NativeBotMemoryResponse>(`${one(id)}/memory`, { name, text })).files; },
    async removeMemory(id, name) { return (await request<NativeBotMemoryResponse>(`${one(id)}/memory/delete`, { name })).files; },
    async schedules(id) { return (await request<BotScheduleListResponse>(`${one(id)}/schedules`)).items; },
    async createSchedule(id, input) { return (await request<BotScheduleResponse>(`${one(id)}/schedules`, input)).schedule; },
    async updateSchedule(id, scheduleId, patch) { return (await request<BotScheduleResponse>(`${one(id)}/schedules/${scheduleId}`, patch)).schedule; },
    async runSchedule(id, scheduleId) { return (await request<BotScheduleResponse>(`${one(id)}/schedules/${scheduleId}/run`, {})).schedule; },
    async removeSchedule(id, scheduleId) { return (await request<BotScheduleListResponse>(`${one(id)}/schedules/${scheduleId}/delete`, {})).items; },
  };
});

/** 한도 사용률(0–1)을 백분율 글자로. */
export const percent = (value: number | undefined) => (value === undefined ? null : `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`);

/** 추정 비용을 달러로. 아주 작은 값은 「$0.01 미만」으로 적는다. */
export function costText(usd: number | undefined): string | null {
  if (usd === undefined || !Number.isFinite(usd) || usd <= 0) return null;
  return usd < 0.01 ? "$0.01 미만" : `$${usd.toFixed(2)}`;
}

/** 걸린 시간을 「42초」「3분 5초」로. */
export function durationText(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return null;
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}초` : `${Math.floor(seconds / 60)}분${seconds % 60 ? ` ${seconds % 60}초` : ""}`;
}

export type RateUsage = { windows: Array<{ label: string; ratio: number; resetsAt: string | null }>; limited: boolean; resetsAt: string | null };

const clock = (seconds: number, now: number): string => {
  const at = new Date(seconds * 1_000);
  const time = new Intl.DateTimeFormat("ko-KR", { hour: "numeric", minute: "2-digit" }).format(at);
  return new Date(now).toDateString() === at.toDateString() ? time : `${at.getMonth() + 1}월 ${at.getDate()}일 ${time}`;
};

/** 마지막 실행이 알려 준 한도를 지금 보일 모양으로 옮긴다. 그 사이에 다시 시작한 구간과 풀린 한도는 뺀다. */
export function rateUsage(rate: NativeBotRate | null, now = Date.now()): RateUsage {
  const open = (seconds?: number) => seconds === undefined || seconds * 1_000 > now;
  const windows = ([["5시간", rate?.fiveHour], ["7일", rate?.sevenDay]] as const).flatMap(([label, window]) =>
    (window?.utilization === undefined || !open(window.resetsAt) ? [] : [{ label, ratio: window.utilization, resetsAt: window.resetsAt === undefined ? null : clock(window.resetsAt, now) }]));
  const limited = Boolean(rate?.status && !["allowed", "allowed_warning"].includes(rate.status) && open(rate.resetsAt));
  return { windows, limited, resetsAt: limited && rate?.resetsAt !== undefined ? clock(rate.resetsAt, now) : null };
}
