import type { BotAdapterStatus, BotDelivery, BotListResponse, BotProfile, BotTarget } from "@relay/core";
import { RelayError } from "../errors";
import type { BotAdapter, BotDeliveryReceipt, BotDeliveryRequest } from "./types";

const CACHE_TTL_MS = 10_000;

/** 플러그형 봇 어댑터 레지스트리. 새 봇 공급자를 register()로 붙이면 UI·CLI·API가 자동으로 목록과 전달을 지원한다. */
export class BotRegistry {
  private readonly adapters = new Map<string, BotAdapter>();
  private readonly adapterCache = new Map<string, { status: BotAdapterStatus; items: BotTarget[] }>();
  private cache: { at: number; data: BotListResponse } | null = null;
  private inFlight: Promise<BotListResponse> | null = null;

  constructor(
    initial: readonly BotAdapter[] = [],
    private readonly loadProfiles: () => BotProfile[] = () => [],
  ) {
    for (const adapter of initial) this.register(adapter);
  }

  register(adapter: BotAdapter): this {
    this.adapters.set(adapter.id, adapter);
    this.adapterCache.delete(adapter.id);
    this.cache = null;
    return this;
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
    const entry = { status, items: found };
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
    statuses.sort((a, b) => (a.id === "orca" ? -1 : b.id === "orca" ? 1 : a.id.localeCompare(b.id)));
    items.sort((a, b) => (a.adapterId !== b.adapterId ? (a.adapterId === "orca" ? -1 : b.adapterId === "orca" ? 1 : a.adapterId.localeCompare(b.adapterId)) : a.name.localeCompare(b.name, "ko")));
    return { schemaVersion: 1, adapters: statuses, items, profiles: this.loadProfiles(), refreshedAt: Date.now() };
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

  async openChat(delivery: BotDelivery): Promise<{ ok: boolean; error?: string }> {
    const adapter = this.adapters.get(delivery.adapterId);
    if (!adapter?.openChat) return { ok: false, error: `${delivery.adapterId} 어댑터는 앱에서 바로 열기를 지원하지 않습니다.` };
    return adapter.openChat(delivery);
  }
}
