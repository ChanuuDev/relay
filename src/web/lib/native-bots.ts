import { create } from "zustand";
import { NATIVE_BOT_EFFORTS, splitSoul } from "@relay/core";
import type {
  AccountLoginSession, AgentAccount, AgentAccountDeleteResponse, AgentAccountLoginResponse, AgentAccountSelectResponse, AgentAccountSnapshotResponse, AgentAccountsResponse,
  AgentUsage, AgentUsageResponse, BotMemoryScope, BotMemoryScopesResponse, BotScheduleInput, BotScheduleListResponse, BotScheduleResponse, BotScheduleView, EngineAccountsView,
  NativeBotAssignedResponse, NativeBotEffort, NativeBotEngine, NativeBotEngineStatus, NativeBotHistoryResponse, NativeBotInput, NativeBotListResponse, NativeBotMemoryFile, NativeBotMemoryResponse,
  NativeBotModels, NativeBotModelsResponse, NativeBotPc, NativeBotRate, NativeBotResponse, NativeBotRevision, NativeBotRevisionResponse, NativeBotSkill, NativeBotSkillResponse, NativeBotSkillsResponse,
  NativeBotSoul, NativeBotSoulResponse, NativeBotTextResponse, NativeBotView, RateLimitResumeResponse,
} from "@relay/core";
import { browserMode } from "./browser-mode";

/* Relay 내장 봇(Relay가 에이전트 CLI를 직접 띄우는 봇)의 설정 화면 상태. `/api/v1/bots/native*`를 읽고 쓴다.
   봇은 이 PC에서 돌므로 원격 모드에서도 이 PC의 Relay가 답한다. 브라우저 모드에서는 봇이 있는 PC가 원격 서버를 거쳐 읽고 쓴다.
   이 경로가 없는 서버(옛 서버)에서는 available이 false다. */

/** 봇을 만들고 설정할 수 있는 화면인지. 브라우저 모드에서도 연결된 PC로 중계해 설정할 수 있다. */
export const canConfigureBots = true;

export type { AccountLoginSession, AgentAccount, AgentUsage, BotMemoryScope, BotScheduleInput, BotScheduleView, EngineAccountsView, NativeBotEffort, NativeBotEngine, NativeBotEngineStatus, NativeBotInput, NativeBotMemoryFile, NativeBotModels, NativeBotPc, NativeBotRevision, NativeBotSkill, NativeBotSoul, NativeBotView };

const API = "/api/v1/bots/native";
export type ProfileDraft = { base: string | null; data: string | null };
export const NATIVE_ADAPTER = "native";
/** 채팅 봇 목록의 대상 ID(`native:<봇 ID>`)에서 봇 ID를 꺼낸다. 내장 봇이 아니면 null. */
export const nativeBotId = (targetId: string | null | undefined) => (targetId?.startsWith(`${NATIVE_ADAPTER}:`) ? targetId.slice(NATIVE_ADAPTER.length + 1) : null);

class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly details?: Record<string, unknown>) { super(message); }
}

/** 읽은 뒤 다른 쪽(봇·다른 창)이 먼저 고쳐 저장하지 못했는지. */
export const isConflict = (error: unknown): boolean => error instanceof ApiError && error.status === 409 && error.code === "CONFLICT";
/** 변경 이력과 스킬이 없는 옛 서버(옛 Relay를 쓰는 PC)인지. */
export const isMissing = (error: unknown): boolean => error instanceof ApiError && (error.status === 404 || error.status === 403);

/** 브라우저 모드에서 마지막으로 봇 목록을 받은 PC. 쓰기 요청이 엉뚱한 PC로 가지 않게 고정한다. */
let activePc: string | null = null;

function pcIdOf(response: Response): string | null {
  const [id] = (response.headers.get("X-Relay-Pc") ?? "").split(" ");
  try { return id ? decodeURIComponent(id) : null; } catch { return null; }
}

/** 봇이 아니라 PC를 짚는 요청의 주소. pc를 비우면 이 화면이 보는 PC다. */
export const onPc = (url: string, pc?: string) => (pc ? `${url}${url.includes("?") ? "&" : "?"}owner=${encodeURIComponent(pc)}` : url);
/** 모델 목록의 열쇠. 같은 에이전트라도 PC마다 로그인한 계정과 버전이 달라 목록이 다르다. */
export const modelsKey = (engine: NativeBotEngine, pc?: string) => (pc ? `${pc}/${engine}` : engine);
/** 그 PC의 에이전트 CLI 상태. 아직 모르거나 연결이 끊긴 PC면 null이다. */
export const enginesOn = (state: Pick<NativeBotsState, "engines" | "pcs">, pc?: string) => (pc ? state.pcs.find((item) => item.id === pc)?.engines ?? null : state.engines);

/** 기억의 범위를 요청에 싣는다. 봇 전체의 기억이면 아무것도 싣지 않아 범위를 모르는 옛 PC도 그대로 받는다. */
const scopeQuery = (scope?: string) => (scope ? `&scope=${encodeURIComponent(scope)}` : "");
const inScope = (scope?: string) => (scope ? { scope } : {});

export async function request<T>(url: string, body?: unknown, pinPc = body !== undefined, receivedFrom?: (pc: string) => void): Promise<T> {
  const id = /^\/api\/v1\/bots\/native\/(bot_[a-f0-9]{12})(?:[/?]|$)/.exec(url)?.[1];
  const peer = id && useNativeBots.getState().items.find((item) => item.id === id)?.peer;
  if (peer) url = onPc(url, peer.id);
  let response: Response;
  try {
    response = await fetch(url, {
      method: body === undefined ? "GET" : "POST", cache: "no-store", signal: AbortSignal.timeout(30_000),
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(browserMode && pinPc && activePc ? { "X-Relay-Pc-Only": activePc } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch { throw new ApiError("Relay 서버에 연결할 수 없습니다.", 0); }
  const pc = pcIdOf(response);
  let data: unknown = null;
  try { data = await response.json(); } catch { /* 본문 없는 오류 */ }
  if (!response.ok) {
    const error = (data as { error?: { message?: string; code?: string; details?: Record<string, unknown> } } | null)?.error;
    throw new ApiError(error?.message ?? `요청을 처리하지 못했습니다 (HTTP ${response.status}).`, response.status, error?.code, error?.details);
  }
  if (pc) receivedFrom?.(pc);
  return data as T;
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");

interface NativeBotsState {
  /** null: 아직 모름 · true: 이 서버에서 봇을 만들 수 있음 · false: 이 서버에는 내장 봇이 없음 */
  available: boolean | null;
  /** 같은 봇 ID가 있는 다른 PC의 이미지와 편집 상태를 재사용하지 않는다. */
  generation: number;
  listError?: string;
  skillsError?: string;
  usageErrors?: Partial<Record<NativeBotEngine, boolean>>;
  items: NativeBotView[];
  /** 에이전트 CLI들의 상태. 아직 모르면 null이다. */
  engines: NativeBotEngineStatus[] | null;
  /** 봇을 만들고 설정할 수 있는 다른 PC와, 이 화면이 보는 PC의 이름. 중앙 채팅을 함께 쓰는 PC가 없으면 비어 있다. */
  pcs: NativeBotPc[];
  pcName: string | null;
  /** 에이전트마다 쓸 수 있는 모델과 추론 강도(열쇠는 modelsKey). 아직 모르는 에이전트는 들어 있지 않다(설정 창을 열 때 읽는다). */
  models: Partial<Record<string, NativeBotModels>>;
  rate: NativeBotRate | null;
  apiKeySource: string | null;
  /** Bots에서 관리하는 스킬. 아직 읽지 않았으면 null, 스킬이 없는 옛 서버면 빈 목록이다. */
  skills: NativeBotSkill[] | null;
  /** 이 PC에 로그인한 에이전트의 구독 사용량. 아직 모르는 에이전트는 들어 있지 않다. */
  usage: Partial<Record<NativeBotEngine, AgentUsage>>;
  /** 이 PC에 등록된 에이전트별 다중 계정과 현재 활성 계정. */
  accounts: Partial<Record<NativeBotEngine, EngineAccountsView>>;
  accountsLoaded: boolean;

  refresh(): Promise<void>;
  /** 다른 PC의 봇을 보게 됐다. 앞 PC의 봇·모델·사용량을 걷어 낸다. */
  forget(): void;
  /** pc를 주면 그 PC에서 쓸 수 있는 모델을 읽는다. */
  loadModels(engine: NativeBotEngine, pc?: string): Promise<void>;
  loadUsage(engine: NativeBotEngine, options?: { accountId?: string; fresh?: boolean }): Promise<void>;
  loadAccounts(engine?: NativeBotEngine): Promise<void>;
  selectAccount(engine: NativeBotEngine, account: string, resumeWaiting?: boolean): Promise<AgentAccountSelectResponse>;
  snapshotAccount(engine: NativeBotEngine, label?: string): Promise<AgentAccountSnapshotResponse>;
  startAccountLogin(engine: NativeBotEngine, label?: string, deviceAuth?: boolean): Promise<AgentAccountLoginResponse>;
  cancelAccountLogin(engine: NativeBotEngine): Promise<void>;
  renameAccount(engine: NativeBotEngine, account: string, label: string): Promise<void>;
  deleteAccount(engine: NativeBotEngine, account: string): Promise<void>;
  resumeRateLimit(input: { threadId?: string; runId?: string; engine?: NativeBotEngine }): Promise<number>;
  /** pc를 주면 그 PC에 만든다. */
  create(input: Partial<NativeBotInput> & { name: string; profile?: ProfileDraft }, pc?: string): Promise<NativeBotView & { profileError?: string }>;
  update(id: string, patch: Partial<NativeBotInput> & { profile?: ProfileDraft; expectedUpdatedAt?: number }): Promise<NativeBotView>;
  remove(id: string, purge: boolean): Promise<void>;
  /** 거부된 명령의 규칙을 그 봇의 허락 목록에 더한다. 이미 있으면 그대로 둔다. */
  allow(id: string, rule: string): Promise<NativeBotView>;
  /** SOUL.md의 두 영역과 버전. 저장할 때 버전을 base로 돌려주면 그 사이 봇이 고친 것을 덮어쓰지 않는다(다르면 isConflict인 오류). */
  readSoul(id: string): Promise<NativeBotSoul>;
  writeSoul(id: string, soul: { fixed: string; own: string }, base?: string): Promise<NativeBotSoul>;
  soulHistory(id: string): Promise<NativeBotRevision[]>;
  soulRevision(id: string, rev: number): Promise<{ fixed: string; own: string }>;
  restoreSoul(id: string, rev: number): Promise<NativeBotSoul>;
  /** 기억의 범위(봇 전체·프로젝트·대화방). 범위를 모르는 옛 PC면 null이다. 아래 함수의 scope를 비우면 봇 전체의 기억이다. */
  memoryScopes(id: string): Promise<BotMemoryScope[] | null>;
  /** 한 범위의 기억 파일을 다른 범위로 복사한다. 받는 범위에 같은 이름이 있으면 거절된다. */
  copyMemory(id: string, name: string, scope: string | undefined, to: string): Promise<BotMemoryScope[]>;
  memory(id: string, scope?: string): Promise<NativeBotMemoryFile[]>;
  readMemory(id: string, name: string, scope?: string): Promise<{ text: string; version?: string }>;
  writeMemory(id: string, name: string, text: string, base?: string, scope?: string): Promise<NativeBotMemoryFile[]>;
  removeMemory(id: string, name: string, base?: string, scope?: string): Promise<NativeBotMemoryFile[]>;
  memoryHistory(id: string, name: string, scope?: string): Promise<NativeBotRevision[]>;
  memoryRevision(id: string, name: string, rev: number, scope?: string): Promise<string>;
  restoreMemory(id: string, name: string, rev: number, scope?: string): Promise<NativeBotMemoryFile[]>;
  loadSkills(): Promise<void>;
  readSkill(name: string): Promise<{ text: string; version: string }>;
  saveSkill(name: string, text: string, base?: string): Promise<{ text: string; version: string }>;
  removeSkill(name: string): Promise<void>;
  /** 봇에 배정할 스킬을 통째로 바꾼다. */
  assignSkills(id: string, names: string[]): Promise<string[]>;
  schedules(id: string): Promise<BotScheduleView[]>;
  createSchedule(id: string, input: BotScheduleInput): Promise<BotScheduleView>;
  updateSchedule(id: string, scheduleId: string, patch: Partial<BotScheduleInput>): Promise<BotScheduleView>;
  runSchedule(id: string, scheduleId: string): Promise<BotScheduleView>;
  removeSchedule(id: string, scheduleId: string): Promise<BotScheduleView[]>;
}

export const useNativeBots = create<NativeBotsState>((set, get) => {
  let generation = 0, refreshId = 0;
  const checkGeneration = (started: number) => {
    if (started !== generation) throw new Error("봇이 있는 PC가 바뀌었습니다. 다시 확인해 주세요.");
  };
  const put = (bot: NativeBotView) => set((state) => ({
    items: state.items.some((item) => item.id === bot.id) ? state.items.map((item) => (item.id === bot.id ? bot : item)) : [...state.items, bot],
  }));
  const one = (id: string) => `${API}/${encodeURIComponent(id)}`;

  return {
    generation, available: null, items: [], engines: null, pcs: [], pcName: null, models: {}, rate: null, apiKeySource: null, skills: null, usage: {}, accounts: {}, accountsLoaded: false,

    async refresh() {
      const seq = ++refreshId;
      try {
        const data = await request<NativeBotListResponse>(API, undefined, false, (pc) => {
          // 늦게 온 다른 PC의 목록이나 사용량 조회가 프로필의 읽기·쓰기 위치를 바꾸지 않는다.
          if (seq !== refreshId) return;
          if (activePc && activePc !== pc) generation++;
          activePc = pc;
        });
        if (seq !== refreshId) return;
        set({ generation, listError: undefined, available: true, items: data.items, engines: data.engines, pcs: data.pcs ?? [], pcName: data.pcName ?? null, rate: data.rate, apiKeySource: data.apiKeySource });
      } catch (error) {
        if (seq !== refreshId) return;
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) set({ available: false, items: [], listError: error.status === 401 ? "로그인이 필요합니다." : error.status === 403 ? "이 PC의 봇 목록에 접근할 권한이 없습니다." : undefined });
        else set({ listError: errorText(error) });
      }
    },

    forget() { generation++; refreshId++; activePc = null; set({ generation, listError: undefined, skillsError: undefined, usageErrors: {}, available: null, items: [], engines: null, pcs: [], pcName: null, models: {}, rate: null, apiKeySource: null, skills: null, usage: {}, accounts: {}, accountsLoaded: false }); },

    async loadModels(engine, pc) {
      const key = modelsKey(engine, pc);
      let listed: NativeBotModels | undefined;
      try { listed = (await request<NativeBotModelsResponse>(onPc(`${API}/engines?engine=${engine}`, pc))).engines[0]; } catch (error) {
        // 앞서 읽은 목록이 있으면 그대로 둔다.
        listed = get().models[key] ?? { engine, models: [], base: { efforts: [] }, error: errorText(error) };
      }
      if (listed) set((state) => ({ models: { ...state.models, [key]: listed } }));
    },

    async loadUsage(engine, options) {
      try {
        const params = new URLSearchParams({ engine });
        if (options?.accountId) params.set("account", options.accountId);
        if (options?.fresh) params.set("fresh", "1");
        const { usage } = await request<AgentUsageResponse>(`${API}/usage?${params.toString()}`);
        set((state) => ({ usage: { ...state.usage, [engine]: usage }, usageErrors: { ...state.usageErrors, [engine]: false } }));
      } catch { set((state) => ({ usageErrors: { ...state.usageErrors, [engine]: true } })); }
    },

    async loadAccounts(engine) {
      try {
        const url = engine ? `${API}/accounts?engine=${encodeURIComponent(engine)}` : `${API}/accounts`;
        const { engines } = await request<AgentAccountsResponse>(url);
        set((state) => {
          const next = { ...state.accounts };
          for (const item of engines) next[item.engine] = item;
          return { accounts: next, accountsLoaded: true };
        });
      } catch { /* 옛 서버거나 잠깐 닿지 않는다. */ }
    },

    async selectAccount(engine, account, resumeWaiting) {
      const data = await request<AgentAccountSelectResponse>(`${API}/accounts/select`, { engine, account, ...(resumeWaiting !== undefined ? { resumeWaiting } : {}) });
      set((state) => ({ accounts: { ...state.accounts, [engine]: data.engine } }));
      if (engine !== "grok") void get().loadUsage(engine, { fresh: true });
      return data;
    },

    async snapshotAccount(engine, label) {
      const data = await request<AgentAccountSnapshotResponse>(`${API}/accounts/snapshot`, { engine, ...(label ? { label } : {}) });
      set((state) => ({ accounts: { ...state.accounts, [engine]: data.engine } }));
      if (engine !== "grok") void get().loadUsage(engine, { fresh: true });
      return data;
    },

    async startAccountLogin(engine, label, deviceAuth) {
      const data = await request<AgentAccountLoginResponse>(`${API}/accounts/login`, { engine, ...(label ? { label } : {}), ...(deviceAuth !== undefined ? { deviceAuth } : {}) });
      set((state) => ({ accounts: { ...state.accounts, [engine]: data.engine } }));
      return data;
    },

    async cancelAccountLogin(engine) {
      const data = await request<{ schemaVersion: 1; engine: EngineAccountsView }>(`${API}/accounts/login/cancel`, { engine });
      set((state) => ({ accounts: { ...state.accounts, [engine]: data.engine } }));
    },

    async renameAccount(engine, account, label) {
      const data = await request<{ schemaVersion: 1; engine: EngineAccountsView }>(`${API}/accounts/rename`, { engine, account, label });
      set((state) => ({ accounts: { ...state.accounts, [engine]: data.engine } }));
    },

    async deleteAccount(engine, account) {
      const data = await request<AgentAccountDeleteResponse>(`${API}/accounts/delete`, { engine, account });
      set((state) => ({ accounts: { ...state.accounts, [engine]: data.engine } }));
      if (engine !== "grok") void get().loadUsage(engine, { fresh: true });
    },

    async resumeRateLimit(input) {
      const data = await request<RateLimitResumeResponse>(`${API}/rate-limit/resume`, input);
      return data.resumed;
    },

    async create({ profile, ...input }, pc) {
      const started = generation;
      const { bot } = await request<NativeBotResponse>(onPc(API, pc), input);
      checkGeneration(started);
      refreshId++;
      put(bot);
      if (profile?.data) {
        try { return await get().update(bot.id, { profile }); }
        catch { checkGeneration(started); return { ...bot, profileError: "봇을 만들었지만 이미지를 저장하지 못했어요. 봇 설정에서 다시 시도해 주세요." }; }
      }
      return bot;
    },

    async update(id, { profile, ...patch }) {
      const started = generation;
      try {
        const { bot } = profile
          ? await request<NativeBotResponse>(one(id) + "/profile", { ...profile, patch: Object.keys(patch).length ? patch : undefined })
          : await request<NativeBotResponse>(one(id), patch);
        checkGeneration(started);
        refreshId++;
        put(bot);
        return bot;
      } catch (error) {
        if (started !== generation) throw error;
        if (isConflict(error)) { void get().refresh(); throw error; }
        if (!profile) throw error;
        throw new Error("이미지를 저장하지 못했어요. 다시 시도해 주세요.");
      }
    },

    async remove(id, purge) {
      const started = generation;
      await request(`${one(id)}/delete`, { purge });
      checkGeneration(started);
      refreshId++;
      set((state) => ({ items: state.items.filter((item) => item.id !== id) }));
    },

    async allow(id, rule) {
      // 다른 창에서 고친 것을 덮어쓰지 않게 지금 값을 읽고 더한다.
      const { bot } = await request<NativeBotResponse>(one(id), undefined, true);
      if (bot.allowedTools.includes(rule)) { put(bot); return bot; }
      return get().update(id, { allowedTools: [...bot.allowedTools, rule] });
    },

    async readSoul(id) { return soulOf(await request<SoulAnswer>(`${one(id)}/soul`, undefined, true)); },
    async writeSoul(id, soul, base) {
      // 영역을 모르는 옛 서버는 통째로 받는다.
      try { return soulOf(await request<SoulAnswer>(`${one(id)}/soul`, { fixed: soul.fixed, own: soul.own, ...(base ? { base } : {}) })); } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 400 || base) throw error;
        return soulOf(await request<SoulAnswer>(`${one(id)}/soul`, { text: soul.fixed }));
      }
    },
    async soulHistory(id) { return (await request<NativeBotHistoryResponse>(`${one(id)}/soul/history`, undefined, true)).items; },
    async soulRevision(id, rev) { const data = await request<NativeBotRevisionResponse>(`${one(id)}/soul/history?rev=${rev}`, undefined, true); return { fixed: data.fixed ?? data.text, own: data.own ?? "" }; },
    async restoreSoul(id, rev) { return soulOf(await request<SoulAnswer>(`${one(id)}/soul/restore`, { rev })); },
    async memoryScopes(id) {
      // 범위를 모르는 옛 PC에는 봇 기억만 있다.
      try { return (await request<BotMemoryScopesResponse>(`${one(id)}/memory/scopes`, undefined, true)).scopes; } catch (error) { if (isMissing(error)) return null; throw error; }
    },
    async copyMemory(id, name, scope, to) { return (await request<BotMemoryScopesResponse>(`${one(id)}/memory/copy`, { name, ...inScope(scope), to })).scopes; },
    async memory(id, scope) { return (await request<NativeBotMemoryResponse>(`${one(id)}/memory${scope ? `?scope=${encodeURIComponent(scope)}` : ""}`, undefined, true)).files; },
    async readMemory(id, name, scope) { const data = await request<NativeBotTextResponse>(`${one(id)}/memory?name=${encodeURIComponent(name)}${scopeQuery(scope)}`, undefined, true); return { text: data.text, ...(data.version ? { version: data.version } : {}) }; },
    async writeMemory(id, name, text, base, scope) { return (await request<NativeBotMemoryResponse>(`${one(id)}/memory`, { name, text, ...(base ? { base } : {}), ...inScope(scope) })).files; },
    async removeMemory(id, name, base, scope) { return (await request<NativeBotMemoryResponse>(`${one(id)}/memory/delete`, { name, ...(base ? { base } : {}), ...inScope(scope) })).files; },
    async memoryHistory(id, name, scope) { return (await request<NativeBotHistoryResponse>(`${one(id)}/memory/history?name=${encodeURIComponent(name)}${scopeQuery(scope)}`, undefined, true)).items; },
    async memoryRevision(id, name, rev, scope) { return (await request<NativeBotRevisionResponse>(`${one(id)}/memory/history?name=${encodeURIComponent(name)}&rev=${rev}${scopeQuery(scope)}`, undefined, true)).text; },
    async restoreMemory(id, name, rev, scope) { return (await request<NativeBotMemoryResponse>(`${one(id)}/memory/restore`, { name, rev, ...inScope(scope) })).files; },

    async loadSkills() {
      try { set({ skillsError: undefined, skills: (await request<NativeBotSkillsResponse>(`${API}/skills`)).skills }); } catch (error) {
        set({ skillsError: errorText(error), ...(isMissing(error) ? { skills: [] } : {}) });
      }
    },
    async readSkill(name) { const data = await request<NativeBotSkillResponse & { version: string }>(`${API}/skills?name=${encodeURIComponent(name)}`, undefined, true); return { text: data.text, version: data.version }; },
    async saveSkill(name, text, base) {
      const data = await request<NativeBotSkillResponse & { version: string }>(`${API}/skills`, { name, text, ...(base ? { base } : {}) });
      set((state) => ({ skills: [...(state.skills ?? []).filter((item) => item.name !== name), data.skill].sort((a, b) => a.name.localeCompare(b.name)) }));
      return { text: data.text, version: data.version };
    },
    async removeSkill(name) {
      const { skills } = await request<NativeBotSkillsResponse>(`${API}/skills/delete`, { name });
      set((state) => ({ skills, items: state.items.map((item) => (item.skills?.includes(name) ? { ...item, skills: item.skills.filter((skill) => skill !== name) } : item)) }));
    },
    async assignSkills(id, names) {
      const data = await request<NativeBotAssignedResponse>(`${one(id)}/skills`, { names });
      set((state) => ({ skills: data.skills, items: state.items.map((item) => (item.id === id ? { ...item, skills: data.names } : item)) }));
      return data.names;
    },
    async schedules(id) { return (await request<BotScheduleListResponse>(`${one(id)}/schedules`, undefined, true)).items; },
    async createSchedule(id, input) { return (await request<BotScheduleResponse>(`${one(id)}/schedules`, input)).schedule; },
    async updateSchedule(id, scheduleId, patch) { return (await request<BotScheduleResponse>(`${one(id)}/schedules/${scheduleId}`, patch)).schedule; },
    async runSchedule(id, scheduleId) { return (await request<BotScheduleResponse>(`${one(id)}/schedules/${scheduleId}/run`, {})).schedule; },
    async removeSchedule(id, scheduleId) { return (await request<BotScheduleListResponse>(`${one(id)}/schedules/${scheduleId}/delete`, {})).items; },
  };
});

/** 옛 서버는 글만 준다. 그때는 가르는 줄로 영역을 나눠 읽고, 버전이 없으니 견주지 않고 저장한다. */
type SoulAnswer = NativeBotTextResponse & Partial<NativeBotSoulResponse>;
const soulOf = (data: SoulAnswer): NativeBotSoul => (data.fixed !== undefined && data.version !== undefined
  ? { fixed: data.fixed, own: data.own ?? "", version: data.version, baseSkill: data.baseSkill } : { ...splitSoul(data.text), version: "" });

export const EFFORT_LABELS: Record<NativeBotEffort, string> = { none: "없음", minimal: "최소", low: "낮음", medium: "보통", high: "높음", xhigh: "매우 높음", max: "최대", ultra: "울트라", persistent: "지속 모드" };

/** 그 모델이 받는 추론 강도. 목록에 없는 모델(직접 적은 것)은 무엇을 받는지 몰라, 이 에이전트의 모델들이 받는 것을 모두 돌려준다. 모델을 고르지 않았으면 에이전트 기본값의 것이다. */
export function effortsOf(listed: NativeBotModels | undefined, model: string | null): readonly NativeBotEffort[] {
  const models = listed?.models ?? [];
  if (!listed || (!models.length && !listed.base.efforts.length)) return NATIVE_BOT_EFFORTS.filter((item) => item !== "none" && item !== "minimal" && item !== "ultra" && item !== "persistent");
  if (!model) return listed.base.efforts;
  return models.find((item) => item.id === model)?.efforts ?? NATIVE_BOT_EFFORTS.filter((item) => item !== "persistent" && models.some((entry) => entry.efforts.includes(item)));
}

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

/** 다시 찰 때까지 남은 시간: 「2시간 50분」「4일」. */
const untilText = (seconds: number, now: number): string => {
  const minutes = Math.max(1, Math.floor((seconds * 1_000 - now) / 60_000));
  if (minutes >= 1_440) return `${Math.floor(minutes / 1_440)}일`;
  return minutes < 60 ? `${minutes}분` : `${Math.floor(minutes / 60)}시간${minutes % 60 ? ` ${minutes % 60}분` : ""}`;
};

/** group은 한도를 따로 둔 모델(Fable)이나 모델 묶음(Gemini), resetsAt은 다시 차는 시각, left는 그때까지 남은 시간이다. */
export type UsageRow = { label: string; ratio: number; group: string | null; resetsAt: string | null; left: string | null };
/** 구독 사용량을 보일 모양으로 옮긴다. 그 사이에 다시 찬 구간은 아직 쓰지 않은 것으로 본다. */
export function usageRows(usage: AgentUsage | undefined, now = Date.now()): UsageRow[] {
  return (usage?.windows ?? []).map(({ label, ratio, group, resetsAt }) => {
    const open = resetsAt !== undefined && resetsAt * 1_000 > now;
    return { label, ratio: resetsAt !== undefined && !open ? 0 : ratio, group: group ?? null, resetsAt: open ? clock(resetsAt, now) : null, left: open ? untilText(resetsAt, now) : null };
  });
}

/** 그 가운데 입력창 아래에 바로 보일 것. 한도가 모델마다 따로뿐이면 지금 모델의 것을(모르면 첫 묶음을), 아니면 모델을 가리지 않는 것과 지금 모델에 따로 둔 것을 고른다. */
export function mainRows(rows: readonly UsageRow[], model: string | null): UsageRow[] {
  const groups = [...new Set(rows.map((row) => row.group))];
  const family = /gemini|claude|gpt/i.exec(model ?? "")?.[0].toLowerCase();
  const group = groups.includes(null) ? null : groups.find((item) => family && item?.toLowerCase().includes(family)) ?? groups[0];
  const own = (row: UsageRow) => group === null && row.group !== null && Boolean(model?.toLowerCase().includes(row.group.toLowerCase()));
  return rows.filter((row) => row.group === group || own(row));
}

/** 마지막 실행이 알려 준 한도를 지금 보일 모양으로 옮긴다. 그 사이에 다시 시작한 구간과 풀린 한도는 뺀다. */
export function rateUsage(rate: NativeBotRate | null, now = Date.now()): RateUsage {
  const open = (seconds?: number) => seconds === undefined || seconds * 1_000 > now;
  const windows = ([["5시간", rate?.fiveHour], ["7일", rate?.sevenDay]] as const).flatMap(([label, window]) =>
    (window?.utilization === undefined || !open(window.resetsAt) ? [] : [{ label, ratio: window.utilization, resetsAt: window.resetsAt === undefined ? null : clock(window.resetsAt, now) }]));
  const limited = Boolean(rate?.status && !["allowed", "allowed_warning"].includes(rate.status) && open(rate.resetsAt));
  return { windows, limited, resetsAt: limited && rate?.resetsAt !== undefined ? clock(rate.resetsAt, now) : null };
}
