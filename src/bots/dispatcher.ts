import { compileBlueprint, deliveryWorkflow, type Blueprint, type BotDelivery, type CompileSources, type NoteItem, type NoteList, type Session } from "@relay/core";
import type { Config } from "../config";
import { RemoteClient } from "../remote/client";
import { RemoteSessions } from "../remote/sessions";
import type { BotRegistry } from "./registry";

const REPORT_INTERVAL_MS = 60_000;
const STALE_REQUEST_MS = 5 * 60_000;
const ACTIVE_SYNC_WINDOW_MS = 24 * 60 * 60_000;

/**
 * 원격 모드에서 이 PC의 로컬 봇 목록을 원격 서버에 주기적으로 보고하고,
 * `bots.orca.acceptRemote`가 명시적으로 꺼져 있지 않으면(`!== false`) 다른 기기가 요청한 전달 건을 선점(claim)해 로컬 봇으로 전달하며,
 * 진행 중인 전달 건의 봇 응답·상태를 Orca에서 주기적으로 동기화해 서버에 보고한다.
 */
export function startBotDispatcher(config: Config, registry: BotRegistry) {
  const remote = config.remote;
  if (config.mode !== "remote" || !remote?.deviceId) return { stop() {} };
  const deviceId = remote.deviceId;
  const deviceName = remote.deviceName;
  const client = new RemoteClient(config, 15_000);
  const acceptRemote = config.bots?.orca?.acceptRemote !== false;
  const pollMs = Math.max(2000, (config.bots?.orca?.pollSeconds ?? 5) * 1000);
  let stopped = false;
  let polling = false;
  let reporting = false;

  async function reportBots() {
    if (stopped || reporting) return;
    reporting = true;
    try {
      const list = await registry.list(true);
      const byAdapter = new Map<string, typeof list.items>();
      for (const adapter of list.adapters) byAdapter.set(adapter.id, []);
      for (const item of list.items) {
        if (item.adapterId === "webhook") continue; // Webhook 프로필은 서버 DB에 직접 있다.
        const bucket = byAdapter.get(item.adapterId) ?? [];
        bucket.push({ ...item, deviceId, ...(deviceName ? { deviceName } : {}) });
        byAdapter.set(item.adapterId, bucket);
      }
      for (const [adapterId, targets] of byAdapter) {
        if (adapterId === "webhook") continue;
        await client.json("/api/v1/bots/report", { deviceId, ...(deviceName ? { deviceName } : {}), adapterId, targets });
      }
    } catch { /* 서버가 일시적으로 닿지 않으면 다음 주기에 다시 보고한다. */ }
    finally { reporting = false; }
  }

  async function loadRemoteSources(): Promise<CompileSources> {
    const notes = await client.json<NoteList>("/api/v1/notes");
    const sessions: Session[] = [];
    try {
      const page = await new RemoteSessions(client).list({ limit: 100, offset: 0 });
      sessions.push(...page.items);
    } catch { /* 세션 없이도 메모 컴파일은 진행한다. */ }
    return { notes: notes.items as NoteItem[], sessions };
  }

  async function pollDeliveries() {
    if (stopped || polling) return;
    polling = true;
    try {
      if (acceptRemote) {
        const pending = await client.json<{ items: BotDelivery[] }>(`/api/v1/deliveries?device=${encodeURIComponent(deviceId)}&state=requested`);
        const now = Date.now();
        for (const delivery of pending.items ?? []) {
          if (stopped) break;
          // 5분 이상 방치된 오래된 대기 건은 자동 재전송하지 않아 중복 발송을 막는다.
          if (now - delivery.createdAt > STALE_REQUEST_MS) continue;
          try {
            await client.json(`/api/v1/deliveries/${encodeURIComponent(delivery.id)}/claim`, { deviceId });
          } catch { continue; /* 이미 다른 워커가 선점 */ }
          try {
            if (!delivery.blueprintId) throw new Error("블루프린트 ID가 없습니다.");
            const bp = await client.json<Blueprint>(`/api/v1/blueprints/${encodeURIComponent(delivery.blueprintId)}`);
            const sources = await loadRemoteSources();
            const workflow = deliveryWorkflow(delivery.options);
            const compiled = compileBlueprint(bp, sources, {
              ...(delivery.deliveryStyle === "inline" ? { contentMode: "full" as const } : {}),
              ...(workflow ? { workflow } : {}),
            });
            const receipt = await registry.deliver({
              deliveryId: delivery.id, blueprintId: bp.id, blueprintTitle: delivery.blueprintTitle || bp.title,
              target: { adapterId: delivery.adapterId, targetId: delivery.targetId, deviceId, label: delivery.targetName, options: delivery.options },
              subject: delivery.subject, extraNote: delivery.extraNote, deliveryStyle: delivery.deliveryStyle, compiled, options: delivery.options,
            });
            await client.json(`/api/v1/deliveries/${encodeURIComponent(delivery.id)}/report`, { deviceId, ...receipt });
          } catch (error) {
            await client.json(`/api/v1/deliveries/${encodeURIComponent(delivery.id)}/report`, {
              deviceId, state: "failed", error: error instanceof Error ? error.message : "원격 전달 처리 실패",
            }).catch(() => {});
          }
        }
      }

      // 진행 중(sent/working/waiting)인 이 PC의 로컬 봇 전달 건 상태를 Orca에서 동기화한다.
      const active = await client.json<{ items: BotDelivery[] }>(`/api/v1/deliveries?device=${encodeURIComponent(deviceId)}&state=sent,working,waiting&limit=10`);
      const cutoff = Date.now() - ACTIVE_SYNC_WINDOW_MS;
      for (const delivery of active.items ?? []) {
        if (stopped) break;
        if (delivery.adapterId === "webhook" || delivery.createdAt < cutoff) continue;
        const update = await registry.checkDelivery(delivery);
        if (!update) continue;
        await client.json(`/api/v1/deliveries/${encodeURIComponent(delivery.id)}/report`, { deviceId, ...update }).catch(() => {});
      }
    } catch { /* 다음 주기에 재시도 */ }
    finally { polling = false; }
  }

  void reportBots();
  const reportTimer = setInterval(() => void reportBots(), REPORT_INTERVAL_MS);
  reportTimer.unref?.();
  const pollTimer = setInterval(() => void pollDeliveries(), pollMs);
  pollTimer.unref?.();
  void pollDeliveries();

  return {
    stop() {
      stopped = true;
      clearInterval(reportTimer);
      clearInterval(pollTimer);
    },
  };
}
