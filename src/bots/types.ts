import type { BotDelivery, BotDeliveryReply, BotTarget, BotTargetRef, CompiledBlueprint, DeliveryState, DeliveryStyle } from "@relay/core";

export interface BotAdapterHealth {
  ok: boolean;
  version?: string;
  reason?: string;
}

export interface BotDeliveryRequest {
  deliveryId: string;
  blueprintId: string;
  blueprintTitle: string;
  target: BotTargetRef;
  subject: string;
  extraNote: string;
  deliveryStyle: DeliveryStyle;
  compiled: CompiledBlueprint;
  options: Record<string, unknown>;
}

export interface BotDeliveryReceipt {
  state: DeliveryState;
  externalRef?: Record<string, unknown> | null;
  summary?: string | null;
  error?: string | null;
  reply?: BotDeliveryReply;
}

/** 모든 봇 공급자가 구현하는 공통 계약. UI·저장소·CLI는 이 인터페이스만 본다. */
export interface BotAdapter {
  readonly id: string;
  readonly label: string;
  health(): Promise<BotAdapterHealth>;
  discover(): Promise<BotTarget[]>;
  deliver(request: BotDeliveryRequest): Promise<BotDeliveryReceipt>;
  reply?(delivery: BotDelivery, body: string): Promise<BotDeliveryReceipt>;
}
