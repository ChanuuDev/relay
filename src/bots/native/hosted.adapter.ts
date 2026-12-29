import { randomUUID } from "node:crypto";
import { botDeliveryMessage, MAX_CHAT_TITLE, type BotDelivery, type BotSchedule, type BotScheduleView, type ChatDetailResponse, type ExecutionOpenInput, type ExecutionOpenResponse } from "@relay/core";
import { isTransient, persist, type ChatLink } from "../../chat/chat-link";
import { RelayError } from "../../errors";
import { NativeBotAdapter, nativeBotIdOf, nativeTargetId, type NativeBotAdapterOptions, type ScheduleOccasion, type Started } from "../native.adapter";
import type { BotDeliveryReceipt, BotDeliveryRequest, BotOpenChat } from "../types";
import type { BotRun } from "./store";

/** 접수한 전달이 이만큼 지나도 이 PC에서 시작되지 않으면 채팅의 기록을 본다. */
const UNSEEN_MS = 2 * 60_000;

const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const clip = (value: string, max: number) => { const chars = Array.from(value); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value; };
const messageOf = (error: unknown, fallback: string) => (error instanceof RelayError ? error.message : fallback);

/**
 * 채팅을 PostgreSQL에 두는 PC의 Relay 봇. 전달과 예약을 채팅 저장소에 차례로 접수하고, 실행은 실행기(remote/chat-executor)가 그 차례를 받아 한다.
 * CLI를 직접 띄우는 일(launchHosted)과 봇 설정·명령·파일 찾기는 바탕 어댑터와 같다.
 */
export class HostedBotAdapter extends NativeBotAdapter {
  /** 접수하기 전에 이 PC의 봇 설정이 저장소에 알려져 있게 한다. 실행기가 채운다. */
  sync: () => Promise<void> = async () => {};

  constructor(options: NativeBotAdapterOptions, private readonly link: ChatLink) { super(options); }

  override async setInitialTitle(threadId: string, runId: string, title: string): Promise<boolean> {
    const result = await this.link.call<{ changed: boolean }>(`/api/v1/chats/${encodeURIComponent(threadId)}/initial-title`, { runId, title });
    return result.changed;
  }

  /** 전달 기록은 일반 자료에 저장된다. CLI의 실제 세션 ID는 넣지 않는다. */
  protected override ref(run: BotRun): Record<string, unknown> {
    return { engine: this.runner.settings(run)?.engine ?? "claude", runId: run.id, ...(run.deliveryId ? { deliveryId: run.deliveryId } : {}) };
  }

  private async openTurn(input: Omit<ExecutionOpenInput, "adapterId" | "targetId">): Promise<ExecutionOpenResponse> {
    await this.sync().catch(() => { /* 알리지 못했으면 앞서 알린 설정으로 접수한다 */ });
    return persist(() => this.link.call<ExecutionOpenResponse>("/api/v1/execution/open", { ...input, adapterId: this.id, targetId: nativeTargetId(input.botId) } satisfies ExecutionOpenInput));
  }

  override async deliver(request: BotDeliveryRequest): Promise<BotDeliveryReceipt> {
    const ready = this.ready(request.target.targetId);
    if ("error" in ready) return { state: "failed", error: ready.error };
    const { bot } = ready;
    const issue = await this.withheld(bot.id, request);
    if (issue) return { state: "failed", error: issue };
    const title = clip(`전달: ${(request.subject || request.blueprintTitle || "블루프린트").replace(/\s+/g, " ").trim()}`, MAX_CHAT_TITLE);
    let opened: ExecutionOpenResponse;
    try {
      opened = await this.openTurn({
        requestId: `dlv_${request.deliveryId}`, kind: "delivery", botId: bot.id, title, threadId: null, deliveryId: request.deliveryId, keep: false,
        text: botDeliveryMessage(request.compiled, request.deliveryStyle, request.extraNote, { deliveryId: request.deliveryId, orca: false }),
      });
    } catch (error) { return { state: "failed", error: messageOf(error, "채팅 저장소에 전달을 접수하지 못했습니다.") }; }
    return {
      state: "sent", externalRef: { engine: bot.engine, runId: opened.runId, deliveryId: request.deliveryId, botId: bot.id, threadId: opened.threadId, openedAt: this.now() },
      summary: `${bot.name}에게 전달했습니다. 채팅 「${title}」에서 진행을 볼 수 있습니다.`,
    };
  }

  override async reply(delivery: BotDelivery, body: string): Promise<BotDeliveryReceipt> {
    const ready = this.ready(delivery.targetId);
    if ("error" in ready) throw new RelayError("CONFLICT", ready.error, 2, 409);
    const { bot } = ready, ref = delivery.externalRef ?? {};
    let opened: ExecutionOpenResponse;
    try {
      opened = await this.openTurn({
        requestId: `rpl_${randomUUID()}`, kind: "delivery", botId: bot.id, title: clip(`전달: ${delivery.subject || delivery.blueprintTitle}`, MAX_CHAT_TITLE), text: body.trim(), threadId: textOf(ref.threadId), deliveryId: delivery.id, keep: true,
      });
    } catch (error) {
      if (error instanceof RelayError && error.code === "TURN_BUSY") throw new RelayError("CONFLICT", "봇이 아직 일하는 중입니다. 답이 끝난 뒤에 보내 주세요.", 2, 409);
      throw error;
    }
    return {
      state: "working", error: null, externalRef: { ...ref, engine: bot.engine, runId: opened.runId, deliveryId: delivery.id, botId: bot.id, threadId: opened.threadId, openedAt: this.now() },
      summary: `${bot.name}에게 후속 회신을 전달했습니다.`,
    };
  }

  override async checkDelivery(delivery: BotDelivery): Promise<BotDeliveryReceipt | null> {
    const runId = textOf(delivery.externalRef?.runId);
    // 접수한 차례를 실행기가 아직 받지 않았다. 이 채팅의 앞 차례로 짐작하지 않는다.
    if (runId && ["sent", "working", "waiting"].includes(delivery.state) && !this.store.run(runId)) return this.lostDelivery(delivery);
    return super.checkDelivery(delivery);
  }

  /** 이 PC에 실행 기록이 없는 전달. 아직 차례를 기다리는 중일 수 있으므로, 오래됐을 때만 채팅의 기록으로 정한다. */
  protected override async lostDelivery(delivery: BotDelivery): Promise<BotDeliveryReceipt | null> {
    const ref = delivery.externalRef ?? {}, threadId = textOf(ref.threadId);
    if (!threadId || (typeof ref.openedAt === "number" && this.now() - ref.openedAt < UNSEEN_MS)) return null;
    let detail: ChatDetailResponse;
    try { detail = await this.link.read<ChatDetailResponse>(`/api/v1/chats/${encodeURIComponent(threadId)}`); } catch (error) {
      return error instanceof RelayError && error.code === "NOT_FOUND" ? { state: "failed", error: "이 전달의 채팅이 지워졌습니다." } : null;
    }
    const { pendingTurn } = detail.thread;
    if (pendingTurn && pendingTurn.state !== "uncertain") return null;
    const last = detail.messages.filter((item) => item.role === "assistant").at(-1);
    if (last?.state !== "done") return { state: "failed", externalRef: ref, error: last?.error ?? "봇이 일을 끝내지 못했습니다." };
    const text = last.text.trim();
    return {
      state: "finished", error: null, externalRef: ref, summary: text ? clip(text.replace(/\s+/g, " "), 180) : "작업을 마쳤습니다.",
      ...(text ? { reply: { at: last.updatedAt, from: "bot" as const, text: clip(text, 10_000), messageId: `run:${textOf(ref.runId) ?? last.id}` } } : {}),
    };
  }

  override async openChat(delivery: BotDelivery): Promise<BotOpenChat> {
    const threadId = textOf(delivery.externalRef?.threadId);
    if (!threadId) return { ok: false, error: "이 전달의 채팅을 찾을 수 없습니다. 지워졌을 수 있습니다." };
    try { await this.link.read(`/api/v1/chats/${encodeURIComponent(threadId)}`); return { ok: true, threadId }; } catch (error) {
      return { ok: false, error: error instanceof RelayError && error.code === "NOT_FOUND" ? "이 전달의 채팅을 찾을 수 없습니다. 지워졌을 수 있습니다." : messageOf(error, "채팅 저장소에 연결하지 못했습니다.") };
    }
  }

  override scheduleRunning(schedule: BotSchedule): boolean {
    return schedule.threadId !== null && this.store.runsForThread(schedule.threadId).some((run) => this.store.isLive(run));
  }

  override scheduleView(schedule: BotSchedule): BotScheduleView {
    return { ...schedule, running: this.scheduleRunning(schedule), ...this.scheduleWaits(schedule) };
  }

  override async runSchedule(schedule: BotSchedule, plannedAt: number | null = null, occasion?: ScheduleOccasion): Promise<Started> {
    const ready = this.ready(nativeTargetId(schedule.botId));
    if ("error" in ready) return ready;
    try {
      const opened = await this.openTurn({
        requestId: occasion?.requestId ?? `sch_${randomUUID()}`, kind: "schedule", botId: nativeBotIdOf(ready.bot.id), title: clip(`예약: ${schedule.title}`, MAX_CHAT_TITLE), text: occasion?.text ?? schedule.text, threadId: schedule.threadId, deliveryId: null, keep: schedule.keep,
        // 제때 스스로 돈 회차만 예약 ID와 원래 예정 시각을 싣는다. 저장소가 이 값으로 회차를 가려 시작과 끝을 한 번씩 알린다.
        schedule: plannedAt === null ? null : { id: schedule.id, plannedAt }, scheduleId: schedule.id,
        // 대화방 예약은 방의 차례로 돈다. 저장할 때의 스페이스·작업 디렉토리를 함께 보내, 그사이 바뀌었으면 저장소가 돌리지 않는다.
        ...(schedule.room ? { room: { id: schedule.room.id, target: schedule.room.target, spaceId: schedule.room.spaceId, workDir: schedule.room.workDir } } : {}),
      });
      return { threadId: opened.threadId, runId: opened.runId, turnId: opened.turnId, ...(opened.agenda ? { agenda: opened.agenda } : {}) };
    } catch (error) {
      if (error instanceof RelayError && error.code === "TURN_BUSY") return { error: "앞서 시작한 답이 아직 끝나지 않았습니다.", busy: true };
      return { error: messageOf(error, "채팅 저장소에 예약을 접수하지 못했습니다."), retry: isTransient(error) };
    }
  }
}
