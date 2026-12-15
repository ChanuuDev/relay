import { useMemo } from "react";
import { create } from "zustand";
import { NATIVE_BOT_ENGINE_PROVIDERS, NATIVE_BOT_ENGINES, type ChatPreviewResponse, type HandoffScope, type NativeBotEngine } from "@relay/core";
import { agentProvider, ChatError, useChat, type ChatAttachment, type ChatMessage, type ChatTargetChoice, type ChatThread, type ChatTurnRequest } from "./chat";
import { nativeBotId, useNativeBots, type NativeBotView } from "./native-bots";

/* 채팅 하나에서 다음 말을 받을 에이전트와 넘길 범위. 고르기만 한 것은 이 화면의 메모리에만 있고(채팅도 세션도 그대로다),
   보내서 그 에이전트가 받아들여야 채팅이 바뀐다. 앞 대화를 새 회사나 계정에 넘겨야 하면 무엇이 넘어가는지 먼저 보여 주고 확인받는다. */

export const AUTO: HandoffScope = { mode: "auto" };
/** 다른 봇에게 넘길 때 먼저 권하는 범위. 그 봇은 앞 대화를 보지 못했으므로 최근 대화만 넘기자고 권하고, 사용자가 바꿀 수 있다. */
export const RECENT: HandoffScope = { mode: "recent" };
/** sent는 이 선택으로 보낸 차례다. 에이전트가 받아들이면 선택을 치우고, 받아들이기 전에 실패하면 그대로 남겨 다시 보낼 때 쓴다. */
export type RouteDraft = { target: ChatTargetChoice; scope: HandoffScope; sent?: string };
/** 넘길 내용을 확인받는 중. preview가 null이면 만드는 중이다. */
export type RouteReview = { threadId: string; request: ChatTurnRequest; preview: ChatPreviewResponse | null; busy: "preview" | "send" | null; error: string | null; settle(sent: boolean): void };

/** 에이전트를 바꿔 이어 쓸 수 있는 채팅인지(PostgreSQL에 둔, 사람이 연 Relay 봇 채팅). */
export const canSwitch = (thread: ChatThread | undefined): thread is ChatThread => thread?.routingVersion !== undefined;

const engineOfAgent = (agent: string | null | undefined): NativeBotEngine | null => { const provider = agentProvider(agent); return NATIVE_BOT_ENGINES.find((engine) => NATIVE_BOT_ENGINE_PROVIDERS[engine] === provider) ?? null; };
const botOf = (thread: ChatThread) => useNativeBots.getState().items.find((bot) => bot.id === nativeBotId(thread.targetId));
/** 채팅이 지금 이어 쓰고 있는 에이전트. 아직 아무도 받아들이지 않았으면 봇의 원래 에이전트다. */
export const activeEngineOf = (thread: ChatThread, bot: Pick<NativeBotView, "engine"> | undefined): NativeBotEngine => thread.activeEngine ?? bot?.engine ?? engineOfAgent(thread.agent) ?? "claude";
/** 스페이스의 채팅이 마지막으로 말을 맡긴 봇. 스페이스 밖의 채팅은 봇을 고르지 않는다(null). */
export const spaceBotOf = (thread: Pick<ChatThread, "spaceId" | "targetId">): string | null => (thread.spaceId ? nativeBotId(thread.targetId) : null);
/** 채팅의 지금 상태 그대로 보낼 때의 대상. 다른 에이전트를 고르면 모델과 강도는 물려받지 않는다. */
const currentTarget = (thread: ChatThread, bot: Pick<NativeBotView, "engine"> | undefined): ChatTargetChoice => {
  const botId = spaceBotOf(thread);
  return { engine: activeEngineOf(thread, bot), model: thread.model ?? null, effort: thread.effort ?? null, ...(botId ? { botId } : {}) };
};
const botIn = (target: ChatTargetChoice) => target.botId ?? null;
const sameTarget = (a: ChatTargetChoice, b: ChatTargetChoice) => a.engine === b.engine && a.model === b.model && a.effort === b.effort && botIn(a) === botIn(b);

const threadOf = (id: string) => useChat.getState().details[id]?.thread ?? useChat.getState().threads.find((thread) => thread.id === id);
/** 다른 PC의 같은 채팅과 섞이지 않게 PC까지 넣어 찾는다. */
const keyOf = (threadId: string, pc = useChat.getState().pc?.id) => `${pc ?? ""}\n${threadId}`;

interface RouteState {
  drafts: Record<string, RouteDraft>;
  /** 보내는 중이거나 넘길 내용을 확인하는 채팅. */
  pending: string | null;
  review: RouteReview | null;
  /** 다음 말을 받을 에이전트·모델·강도나 넘길 범위를 고른다. 채팅의 지금 상태와 같아지면 고르지 않은 것이 된다. */
  choose(threadId: string, patch: { target?: ChatTargetChoice; scope?: HandoffScope }): void;
  /** 고른 것을 물리고 쓰던 에이전트로 돌아간다. */
  reset(threadId: string): void;
  /** 보낸다. 확인이 필요하면 확인 창을 띄우고, 보냈으면 true로 끝난다. 실패한 까닭은 채팅 알림에 남긴다. */
  start(threadId: string, body: { text: string; attachments: ChatAttachment[]; retryOf?: string }): Promise<boolean>;
  /** 실패한 마지막 말을 다시 보낸다. 다른 에이전트로 넘기던 말이면 그 에이전트로 다시 넘긴다. */
  retry(threadId: string, failed: ChatMessage): Promise<boolean>;
  setScope(scope: HandoffScope): Promise<void>;
  confirm(): Promise<void>;
  cancel(): void;
}

const codeOf = (error: unknown) => (error instanceof ChatError ? error.code : undefined);
const textOf = (error: unknown) => (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");
const MOVED = "다른 곳에서 이 채팅이 먼저 바뀌어 새로 읽었습니다. 확인한 뒤 다시 보내세요.";
const REMADE: Record<string, string> = {
  STALE_ROUTE: "그 사이 이 채팅이 바뀌어 넘길 내용을 새로 만들었습니다. 다시 확인해 주세요.",
  PREVIEW_EXPIRED: "확인한 지 오래됐거나 내용이 바뀌어 새로 만들었습니다. 다시 확인해 주세요.",
  REVIEW_REQUIRED: "넘길 내용을 다시 확인해 주세요.",
};

export const useRoute = create<RouteState>((set, get) => {
  /** 확인 창의 요청마다 붙는 번호. 범위를 바꾼 뒤에 늦게 온 앞 범위의 미리보기는 버린다. */
  let turn = 0;
  const patchReview = (patch: Partial<RouteReview>) => set((state) => (state.review ? { review: { ...state.review, ...patch } } : {}));
  const drop = (key: string) => set((state) => { const { [key]: _removed, ...drafts } = state.drafts; return { drafts }; });
  const put = (key: string, draft: RouteDraft) => set((state) => ({ drafts: { ...state.drafts, [key]: draft } }));

  /** 보냈다. 받아들여질 때까지는 고른 것을 남겨 둔다. */
  const sent = (threadId: string, request: ChatTurnRequest, turnId: string) => {
    const key = keyOf(threadId), thread = threadOf(threadId);
    if (!thread) return;
    if (request.scope.mode === "auto" && sameTarget(request.target, currentTarget(thread, botOf(thread)))) { drop(key); return; }
    put(key, { target: request.target, scope: request.scope, sent: turnId });
  };
  const submit = async (threadId: string, request: ChatTurnRequest, previewId?: string) => { sent(threadId, request, (await useChat.getState().submit(threadId, request, previewId)).turnId); };

  /** 확인 창의 내용을 새로 만든다. */
  const remake = async (error: string | null) => {
    const review = get().review;
    if (!review) return;
    const at = turn += 1;
    patchReview({ preview: null, busy: "preview", error });
    try {
      const preview = await useChat.getState().preview(review.threadId, review.request);
      if (at === turn) patchReview({ preview, busy: null });
    } catch (reason) {
      if (at !== turn) return;
      if (codeOf(reason) === "STALE_ROUTE") {
        await useChat.getState().load(review.threadId);
        if (at === turn) { patchReview({ busy: null, error: MOVED }); }
        return;
      }
      patchReview({ busy: null, error: textOf(reason) });
    }
  };

  return {
    drafts: {}, pending: null, review: null,

    choose(threadId, patch) {
      const thread = threadOf(threadId);
      if (!thread) return;
      const key = keyOf(threadId), held = get().drafts[key], now = currentTarget(thread, botOf(thread));
      const target = patch.target ?? held?.target ?? now;
      // 다른 봇을 처음 고르면 최근 대화만 넘기자고 권하고, 쓰던 봇으로 돌아오면 그 권유도 물린다.
      const moving = botIn(target) !== botIn(now), moved = botIn(held?.target ?? now) !== botIn(now);
      const scope = patch.scope ?? (moving && !moved ? RECENT : !moving && moved ? AUTO : held?.scope ?? AUTO);
      if (scope.mode === "auto" && sameTarget(target, now)) drop(key); else put(key, { target, scope });
    },
    reset(threadId) { drop(keyOf(threadId)); },

    async start(threadId, body) {
      const thread = threadOf(threadId);
      if (!thread || get().pending) return false;
      const held = get().drafts[keyOf(threadId)], now = currentTarget(thread, botOf(thread));
      const request: ChatTurnRequest = { ...body, target: held?.target ?? now, scope: held?.scope ?? AUTO };
      set({ pending: threadId });
      useChat.getState().say(null);
      try {
        // 에이전트도 범위도 그대로면 바로 보낸다. 로그인한 계정이 바뀐 것처럼 서버만 아는 까닭이 있으면 확인하라는 답이 온다.
        if (request.target.engine === now.engine && botIn(request.target) === botIn(now) && request.scope.mode === "auto") {
          try { await submit(threadId, request); return true; } catch (error) { if (codeOf(error) !== "REVIEW_REQUIRED") throw error; }
        }
        const preview = await useChat.getState().preview(threadId, request);
        if (!preview.requiresConsent) { await submit(threadId, request, preview.previewId); return true; }
        turn += 1;
        return await new Promise<boolean>((settle) => set({ review: { threadId, request, preview, busy: null, error: null, settle } }));
      } catch (error) {
        const code = codeOf(error);
        if (code === "STALE_ROUTE" || code === "TURN_BUSY" || code === "PREVIEW_EXPIRED") await useChat.getState().load(threadId);
        if (code === "TARGET_UNSUPPORTED" || code === "BOT_REQUIRED") void useChat.getState().loadTargets(threadId, true);
        if (code === "STALE_ROUTE") useChat.getState().say(MOVED); else useChat.getState().failed(error);
        return false;
      } finally { set({ pending: null }); }
    },

    async retry(threadId, failed) {
      const thread = threadOf(threadId);
      if (!thread || !failed.turnId) return false;
      const key = keyOf(threadId);
      // 새로 고친 화면에는 고른 것이 남아 있지 않다. 실패한 답이 어느 에이전트의 것이었는지로 되살린다.
      const now = currentTarget(thread, botOf(thread)), bot = thread.spaceId ? failed.botId ?? botIn(now) : null;
      if (!get().drafts[key] && ((failed.engine && failed.engine !== now.engine) || bot !== botIn(now))) put(key, { target: { engine: failed.engine ?? now.engine, model: null, effort: null, ...(bot ? { botId: bot } : {}) }, scope: bot !== botIn(now) ? RECENT : AUTO });
      return get().start(threadId, { text: "", attachments: [], retryOf: failed.turnId });
    },

    async setScope(scope) {
      const review = get().review;
      if (!review || review.busy === "send") return;
      patchReview({ request: { ...review.request, scope } });
      get().choose(review.threadId, { target: review.request.target, scope });
      await remake(null);
    },

    async confirm() {
      const review = get().review;
      if (!review?.preview || review.busy) return;
      patchReview({ busy: "send", error: null });
      try {
        await submit(review.threadId, review.request, review.preview.previewId);
        set({ review: null });
        review.settle(true);
      } catch (error) {
        const again = REMADE[codeOf(error) ?? ""];
        if (!again) { patchReview({ busy: null, error: textOf(error) }); return; }
        if (codeOf(error) === "STALE_ROUTE") await useChat.getState().load(review.threadId);
        await remake(again);
      }
    },

    cancel() {
      const review = get().review;
      if (!review || review.busy === "send") return;
      turn += 1;
      set({ review: null });
      review.settle(false);
    },
  };
});

/* 보낸 차례가 어떻게 됐는지 보고 고른 것을 정리한다. */
useChat.subscribe((state, before) => {
  if (state.details === before.details) return;
  const { drafts } = useRoute.getState();
  for (const [key, draft] of Object.entries(drafts)) {
    if (!draft.sent) continue;
    const [pc, threadId] = key.split("\n") as [string, string];
    const detail = state.details[threadId];
    if (!detail || detail === before.details[threadId] || pc !== (state.pc?.id ?? "")) continue;
    const pending = detail.thread.pendingTurn, reply = detail.messages.find((message) => message.role === "assistant" && message.turnId === draft.sent);
    if (!reply || (pending?.turnId === draft.sent && pending.state !== "accepted")) continue;
    // 끝났는데 채팅의 에이전트도 범위도 그대로면 받아들여지지 않은 것이다. 다시 보낼 때 쓰게 고른 것을 남긴다.
    const taken = reply.state === "done" || pending?.turnId === draft.sent || Boolean(reply.handoff)
      || (draft.scope.mode === "auto" && detail.thread.activeEngine === draft.target.engine && (!draft.target.botId || spaceBotOf(detail.thread) === draft.target.botId));
    useRoute.setState((current) => {
      if (current.drafts[key] !== draft) return {};
      const { [key]: _removed, ...rest } = current.drafts;
      return { drafts: taken ? rest : { ...rest, [key]: { target: draft.target, scope: draft.scope } } };
    });
  }
});

/** botId는 다음 말을 받을 봇, activeBot은 마지막으로 말을 맡긴 봇이다(스페이스의 채팅에만 있다). changing이면 봇이 바뀐다. */
export type RouteView = { active: NativeBotEngine; target: ChatTargetChoice; scope: HandoffScope; switching: boolean; chosen: boolean; botId: string | null; activeBot: string | null; changing: boolean };
/** 채팅의 지금 상태 그대로 보낼 때의 대상. 쓰던 봇으로 돌아올 때 쓴다. */
export const routeNow = (threadId: string): ChatTargetChoice | null => { const thread = threadOf(threadId); return thread ? currentTarget(thread, botOf(thread)) : null; };
/** 이 채팅의 다음 말이 어디로 가는지. 전환할 수 없는 채팅이면 null이다. */
export function useRouteOf(thread: ChatThread | undefined, bot: NativeBotView | undefined): RouteView | null {
  const draft = useRoute((state) => (thread ? state.drafts[keyOf(thread.id)] : undefined));
  return useMemo(() => {
    if (!canSwitch(thread)) return null;
    const now = currentTarget(thread, bot), target = draft?.target ?? now, scope = draft?.scope ?? AUTO;
    const changing = botIn(target) !== botIn(now);
    return { active: now.engine, target, scope, switching: changing || target.engine !== now.engine, chosen: Boolean(draft && !draft.sent), botId: botIn(target), activeBot: botIn(now), changing };
  }, [thread, bot, draft]);
}
