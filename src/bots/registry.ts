import type { BotAdapterStatus, BotDelivery, BotListResponse, BotProfile, BotTarget, ChatAnswerInput, ChatAttachment, ChatBot, ChatBotsResponse } from "@relay/core";
import { RelayError } from "../errors";
import type { BotAdapter, BotChatReceipt, BotChatSayRequest, BotChatSendRequest, BotChatSyncRequest, BotChatUpdate, BotDeliveryReceipt, BotDeliveryRequest, BotOpenChat } from "./types";

const CACHE_TTL_MS = 10_000;

/** 플러그형 봇 어댑터 레지스트리. 새 봇 공급자를 register()로 붙이면 UI·CLI·API가 자동으로 목록과 전달을 지원한다. */
export class BotRegistry {
  private readonly adapters = new Map<string, BotAdapter>();
  private readonly adapterCache = new Map<string, { status: BotAdapterStatus; items: BotTarget[]; at: number }>();
  private cache: { at: number; data: BotListResponse } | null = null;
  private inFlight: Promise<BotListResponse> | null = null;
  private readonly settledListeners = new Set<(adapterId: string, threadId: string) => void>();
  private readonly settledSources = new Map<string, () => void>();

  constructor(
    initial: readonly BotAdapter[] = [],
    private readonly loadProfiles: () => readonly BotProfile[] = () => [],
  ) {
    for (const adapter of initial) this.register(adapter);
  }

  register(adapter: BotAdapter): this {
    this.adapters.set(adapter.id, adapter);
    this.adapterCache.delete(adapter.id);
    this.cache = null;
    this.settledSources.get(adapter.id)?.();
    this.settledSources.delete(adapter.id);
    if (adapter.onChatSettled) {
      this.settledSources.set(adapter.id, adapter.onChatSettled((threadId) => {
        for (const listener of this.settledListeners) { try { listener(adapter.id, threadId); } catch { /* 듣는 쪽의 오류가 봇을 막지 않는다 */ } }
      }));
    }
    return this;
  }

  /** 어느 어댑터든 채팅의 답이 끝났다고 알리면 불린다. 돌려주는 함수는 듣기를 그만둔다. */
  onChatSettled(listener: (adapterId: string, threadId: string) => void): () => void {
    this.settledListeners.add(listener);
    return () => { this.settledListeners.delete(listener); };
  }

  get(adapterId: string): BotAdapter | undefined {
    return this.adapters.get(adapterId);
  }

  invalidate() {
    this.cache = null;
  }

  private async probeAdapter(adapter: BotAdapter): Promise<{ status: BotAdapterStatus; items: BotTarget[] }> {
    let health: { ok: boolean; reason?: string; version?: string } = { ok: false, reason: "확인 실패" };
    try { health = await adapter.health(); } catch (error) { health = { ok: false, reason: error instanceof Error ? error.message : "확인 실패" }; }
    let found: BotTarget[] = [];
    if (health.ok) {
      try { found = await adapter.discover(); } catch (error) {
        health = { ...health, ok: false, reason: error instanceof Error ? error.message : "목록 조회 실패" };
      }
    }
    const status: BotAdapterStatus = {
      id: adapter.id,
      label: adapter.label,
      ok: health.ok,
      ...(health.version ? { version: health.version } : {}),
      ...(health.reason ? { reason: health.reason } : {}),
      count: found.length,
    };
    const entry = { status, items: found, at: Date.now() };
    this.adapterCache.set(adapter.id, entry);
    return entry;
  }

  private composeResponse(): BotListResponse {
    const statuses: BotAdapterStatus[] = [];
    const items: BotTarget[] = [];
    for (const adapter of this.adapters.values()) {
      const cached = this.adapterCache.get(adapter.id);
      if (cached) {
        statuses.push(cached.status);
        items.push(...cached.items);
      }
    }
    // Relay가 직접 띄우는 봇을 맨 앞에, 그다음 Orca, 나머지는 이름 순이다.
    const rank = (id: string) => (id === "native" ? 0 : id === "orca" ? 1 : 2);
    const byAdapter = (a: string, b: string) => rank(a) - rank(b) || a.localeCompare(b);
    statuses.sort((a, b) => byAdapter(a.id, b.id));
    items.sort((a, b) => (a.adapterId !== b.adapterId ? byAdapter(a.adapterId, b.adapterId) : a.name.localeCompare(b.name, "ko")));
    return { schemaVersion: 1, adapters: statuses, items, profiles: [...this.loadProfiles()], refreshedAt: Date.now() };
  }

  /** 특정 어댑터(예: webhook 프로필 저장 직후)만 즉시 갱신해 외부 CLI 탐지에 묶이지 않게 한다. */
  async refreshAdapter(adapterId: string): Promise<BotListResponse> {
    const adapter = this.adapters.get(adapterId);
    if (adapter) await this.probeAdapter(adapter);
    const data = this.composeResponse();
    this.cache = this.adapterCache.size >= this.adapters.size ? { at: data.refreshedAt, data } : null;
    return data;
  }

  async list(force = false): Promise<BotListResponse> {
    if (!force && this.cache && Date.now() - this.cache.at < CACHE_TTL_MS) return this.cache.data;
    if (!force && this.inFlight) return this.inFlight;
    const run = (async () => {
      await Promise.all([...this.adapters.values()].map((adapter) => this.probeAdapter(adapter)));
      const data = this.composeResponse();
      this.cache = { at: data.refreshedAt, data };
      return data;
    })();
    if (!force) this.inFlight = run;
    try {
      return await run;
    } finally {
      if (this.inFlight === run) this.inFlight = null;
    }
  }

  async deliver(request: BotDeliveryRequest): Promise<BotDeliveryReceipt> {
    const adapter = this.adapters.get(request.target.adapterId);
    if (!adapter) throw new RelayError("INVALID_ARGUMENT", `지원하지 않는 봇 어댑터입니다: ${request.target.adapterId}`);
    return adapter.deliver(request);
  }

  async reply(delivery: BotDelivery, body: string): Promise<BotDeliveryReceipt> {
    const adapter = this.adapters.get(delivery.adapterId);
    if (!adapter?.reply) throw new RelayError("INVALID_ARGUMENT", `${delivery.adapterId} 어댑터는 회신을 지원하지 않습니다.`);
    return adapter.reply(delivery, body);
  }

  async checkDelivery(delivery: BotDelivery): Promise<BotDeliveryReceipt | null> {
    const adapter = this.adapters.get(delivery.adapterId);
    if (!adapter?.checkDelivery) return null;
    try { return await adapter.checkDelivery(delivery); } catch { return null; }
  }

  async openChat(delivery: BotDelivery): Promise<BotOpenChat> {
    const adapter = this.adapters.get(delivery.adapterId);
    if (!adapter?.openChat) return { ok: false, error: `${delivery.adapterId} 어댑터는 앱에서 바로 열기를 지원하지 않습니다.` };
    return adapter.openChat(delivery);
  }

  /**
   * 채팅할 봇 하나를 찾는다. 그 봇의 어댑터에만 물어, 다른 앱(Orca)을 찾느라 첫 말이 늦어지지 않게 한다.
   */
  async chatBot(adapterId: string, targetId: string): Promise<BotTarget | null> {
    const adapter = this.adapters.get(adapterId);
    if (!adapter?.chatSend) return null;
    const cached = this.adapterCache.get(adapterId);
    const known = cached && Date.now() - cached.at < CACHE_TTL_MS ? cached.items.find((bot) => bot.id === targetId) : undefined;
    return known ?? (await this.probeAdapter(adapter)).items.find((bot) => bot.id === targetId) ?? null;
  }

  /** 채팅할 수 있는 봇: 말을 주고받는 통로(chatSend)가 있는 어댑터의 봇이다. */
  async chatBots(force = false): Promise<ChatBotsResponse> {
    const list = await this.list(force);
    const capable = (adapterId: string) => Boolean(this.adapters.get(adapterId)?.chatSend);
    const items = list.items.filter((bot) => capable(bot.adapterId)).map((bot): ChatBot => ({
      id: bot.id,
      adapterId: bot.adapterId,
      name: bot.name,
      ...(bot.agent ? { agent: bot.agent } : {}),
      ...(bot.description ? { description: bot.description } : {}),
      status: bot.status,
    }));
    return { schemaVersion: 1, adapters: list.adapters.filter((adapter) => capable(adapter.id)), items, refreshedAt: list.refreshedAt };
  }

  /** 사용자가 붙인 자료에서 그 봇에게서 제외한 것을 뺀다. */
  async visible(adapterId: string, targetId: string, attachments: readonly ChatAttachment[]): Promise<{ attachments: ChatAttachment[]; note: string }> {
    const adapter = this.adapters.get(adapterId);
    return attachments.length && adapter?.visible ? adapter.visible(targetId, attachments) : { attachments: [...attachments], note: "" };
  }

  async chatSend(adapterId: string, request: BotChatSendRequest): Promise<BotChatReceipt> {
    const adapter = this.adapters.get(adapterId);
    if (!adapter?.chatSend) return { state: "failed", error: `${adapterId} 어댑터는 채팅을 지원하지 않습니다.` };
    try { return await adapter.chatSend(request); }
    catch (error) { return { state: "failed", error: error instanceof Error ? error.message : "봇에게 보내지 못했습니다." }; }
  }

  /** 기다리는 답을 한 번 확인한다. 확인하지 못했으면 null이다(다음에 다시 묻는다). */
  async chatSync(adapterId: string, request: BotChatSyncRequest): Promise<BotChatUpdate | null> {
    const adapter = this.adapters.get(adapterId);
    if (!adapter?.chatSync) return null;
    try { return await adapter.chatSync(request); } catch { return null; }
  }

  /** 쓰고 있는 답을 멈춘다. 멈추는 통로가 없는 어댑터면 supported가 false다. */
  async chatStop(adapterId: string, request: BotChatSyncRequest): Promise<{ supported: boolean; stopped: boolean }> {
    const adapter = this.adapters.get(adapterId);
    if (!adapter?.chatStop) return { supported: false, stopped: false };
    try { return { supported: true, ...(await adapter.chatStop(request)) }; } catch { return { supported: true, stopped: false }; }
  }

  /** 답하는 중인 봇에게 말을 더한다. */
  async chatSay(adapterId: string, request: BotChatSayRequest): Promise<{ ok: boolean; error?: string }> {
    const adapter = this.adapters.get(adapterId);
    if (!adapter?.chatSay) return { ok: false, error: "봇이 답하는 중입니다. 답이 끝난 뒤에 보내 주세요." };
    try { return await adapter.chatSay(request); } catch { return { ok: false, error: "봇에게 말을 더하지 못했습니다. 답이 끝난 뒤에 보내 주세요." }; }
  }

  async chatAnswer(adapterId: string, request: BotChatSyncRequest, input: ChatAnswerInput): Promise<{ ok: boolean; error?: string; uncertain?: boolean }> {
    const adapter = this.adapters.get(adapterId);
    if (!adapter?.chatAnswer) return { ok: false, error: "이 봇은 화면에서 허락받지 않습니다." };
    try { return await adapter.chatAnswer(request, input); } catch { return { ok: false, error: "봇에게 답을 전하지 못했습니다." }; }
  }

  chatRemoved(adapterId: string, request: BotChatSyncRequest): void {
    try { this.adapters.get(adapterId)?.chatRemoved?.(request); } catch { /* 치우지 못한 것은 해롭지 않다 */ }
  }

  async chatOpen(adapterId: string, request: BotChatSyncRequest): Promise<{ ok: boolean; error?: string }> {
    const adapter = this.adapters.get(adapterId);
    if (!adapter?.chatOpen) return { ok: false, error: "이 봇은 앱에서 바로 열기를 지원하지 않습니다." };
    try { return await adapter.chatOpen(request); }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : "채팅을 열지 못했습니다." }; }
  }
}
