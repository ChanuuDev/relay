import { compileBlueprint, deliveryWorkflow, type Blueprint, type BotDelivery, type CompileSources, type NoteItem, type NoteList, type Session } from "@relay/core";
import type { Config } from "../config";
import { RemoteClient } from "../remote/client";
import { RemoteSessions } from "../remote/sessions";
import { trialAllows } from "../staging";
import type { BotRegistry } from "./registry";

const REPORT_INTERVAL_MS = 60_000;
const STALE_REQUEST_MS = 5 * 60_000;
const ACTIVE_SYNC_WINDOW_MS = 24 * 60 * 60_000;
/** 받지 않는 봇에게 온 요청을 거절하기까지 기다리는 시간. 이 PC의 화면과 CLI가 남긴 요청은 그쪽이 곧바로 가져가므로 그 틈을 준다. */
const REFUSE_AFTER_MS = 30_000;
export const REMOTE_REFUSED = "이 PC의 Relay 봇은 다른 기기에서 온 전달을 받지 않습니다. 받으려면 그 PC의 config.json에서 bots.native.acceptRemote를 true로 바꾸세요.";

/**
 * 다른 기기가 보낸 전달을 받을지. Orca 봇은 끄지 않으면 받고, Relay 봇은 켜야만 받는다(다른 기기가 이 PC에서 에이전트를 돌리게 되기 때문이다).
 * 그 밖의 어댑터는 Orca와 같다.
 */
function acceptsRemote(config: Config, adapterId: string): boolean {
  if (!trialAllows("deliveries")) return false;
  return adapterId === "native" ? config.bots?.native?.acceptRemote === true : config.bots?.orca?.acceptRemote !== false;
}

/**
 * 원격 모드에서 이 PC의 로컬 봇 목록을 원격 서버에 주기적으로 보고하고,
 * 받기로 한 봇(`acceptsRemote`)이면 다른 기기가 요청한 전달 건을 선점(claim)해 로컬 봇으로 전달하며,
 * 진행 중인 전달 건의 봇 응답·상태를 봇에서 주기적으로 동기화해 서버에 보고한다.
 */
export function startBotDispatcher(config: Config, registry: Pick<BotRegistry, "list" | "deliver" | "checkDelivery">, timing: { requestMs?: number; pollMs?: number; refuseMs?: number } = {}) {
  const remote = config.remote;
  if (config.mode !== "remote" || !remote?.deviceId) return { report() {}, stop() {} };
  const deviceId = remote.deviceId;
  const deviceName = remote.deviceName;
  // RemoteClient의 시간 제한은 만든 때부터 잰다. 서버가 떠 있는 내내 도는 디스패처가 하나를 계속 쓰면 그 시간이 지난 뒤의 요청이 모두 끊기므로,
  // 요청마다 새로 만든다(하나를 오래 쓰던 때에는 서버를 띄우고 15초 뒤부터 봇 보고와 전달 선점이 조용히 멈췄다).
  const client = { json: <T = unknown>(route: string, body?: unknown) => new RemoteClient(config, timing.requestMs ?? 15_000).json<T>(route, body) };
  const refuseMs = timing.refuseMs ?? REFUSE_AFTER_MS;
  const pollMs = timing.pollMs ?? Math.max(2000, (config.bots?.orca?.pollSeconds ?? 5) * 1000);
  let stopped = false;
  let polling = false;
  let reporting = false;
  let reportAgain = false;
  // 받지 않는 요청을 처음 본 때. 서버와 이 PC의 시계가 달라도 같은 만큼 기다리게 이 PC의 시각으로 잰다.
  const waiting = new Map<string, number>();

  async function reportBots() {
    if (stopped) return;
    // 보고하는 사이에 봇이 바뀌었으면 끝나고 한 번 더 보고한다.
    if (reporting) { reportAgain = true; return; }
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
    if (reportAgain) { reportAgain = false; await reportBots(); }
  }

  /** 받지 않는 봇에게 온 요청을 가져와 까닭을 적어 끝낸다. 두면 보낸 쪽에서 「대기」로만 보인다. */
  async function refuse(delivery: BotDelivery) {
    waiting.delete(delivery.id);
    const route = `/api/v1/deliveries/${encodeURIComponent(delivery.id)}`;
    try { await client.json(`${route}/claim`, { deviceId }); } catch { return; /* 그 사이에 이 PC의 화면이나 CLI가 가져갔다. */ }
    await client.json(`${route}/report`, { deviceId, state: "failed", error: REMOTE_REFUSED }).catch(() => {});
  }

  async function loadRemoteSources(): Promise<CompileSources> {
    const notes = await client.json<NoteList>("/api/v1/notes");
    const sessions: Session[] = [];
    try {
      const page = await new RemoteSessions(new RemoteClient(config, timing.requestMs ?? 15_000)).list({ limit: 100, offset: 0 });
      sessions.push(...page.items);
    } catch { /* 세션 없이도 메모 컴파일은 진행한다. */ }
    return { notes: notes.items as NoteItem[], sessions };
  }

  async function pollDeliveries() {
    if (stopped || polling) return;
    polling = true;
    try {
      const pending = await client.json<{ items: BotDelivery[] }>(`/api/v1/deliveries?device=${encodeURIComponent(deviceId)}&state=requested`);
      const now = Date.now();
      for (const delivery of pending.items ?? []) {
        if (stopped) break;
        // 5분 이상 방치된 오래된 대기 건은 자동 재전송하지 않아 중복 발송을 막는다.
        if (now - delivery.createdAt > STALE_REQUEST_MS) continue;
        if (!acceptsRemote(config, delivery.adapterId)) {
          const seen = waiting.get(delivery.id) ?? now;
          waiting.set(delivery.id, seen);
          // Relay 봇이면 까닭을 적어 끝낸다. Orca 봇은 지금처럼 다른 기기가 처리하게 둔다.
          if (delivery.adapterId === "native" && now - seen >= refuseMs) await refuse(delivery);
          continue;
        }
        try {
          await client.json(`/api/v1/deliveries/${encodeURIComponent(delivery.id)}/claim`, { deviceId });
        } catch { continue; /* 이미 다른 워커가 선점 */ }
        try {
          if (!delivery.blueprintId) throw new Error("블루프린트 ID가 없습니다.");
          // 서버는 설계도를 { item, shortId }에 담아 준다.
          const fetched = await client.json<{ item: Blueprint; shortId?: string }>(`/api/v1/blueprints/${encodeURIComponent(delivery.blueprintId)}`);
          const bp = fetched.item;
          if (!bp?.graph) throw new Error("블루프린트를 읽지 못했습니다.");
          const sources = await loadRemoteSources();
          const workflow = deliveryWorkflow(delivery.options);
          const compiled = compileBlueprint(bp, sources, {
            ...(fetched.shortId ? { shortId: fetched.shortId } : {}),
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

      // 진행 중(sent/working/waiting)인 이 PC의 로컬 봇 전달 건 상태를 봇에서 동기화한다.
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
    /** 봇을 만들거나 고쳤을 때 다음 주기를 기다리지 않고 바로 보고한다. */
    report() { void reportBots(); },
    stop() {
      stopped = true;
      clearInterval(reportTimer);
      clearInterval(pollTimer);
    },
  };
}
