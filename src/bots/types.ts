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
  /** 전달 이후 봇의 진행 상태·응답을 조회한다(변화가 없으면 null). */
  checkDelivery?(delivery: BotDelivery): Promise<BotDeliveryReceipt | null>;
  /** 봇의 해당 채팅 창/탭을 로컬 앱에서 직접 연다(예: Orca 채팅 탭 포커스). */
  openChat?(delivery: BotDelivery): Promise<{ ok: boolean; error?: string }>;
}
