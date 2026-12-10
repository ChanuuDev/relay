import type { BotDelivery, BotDeliveryReply, BotTarget, BotTargetRef, ChatActivity, ChatRole, CompiledBlueprint, DeliveryState, DeliveryStyle } from "@relay/core";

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

/** 채팅에서 봇에게 보내는 말 한 번. text는 첨부 목록까지 붙인, 봇이 그대로 읽을 글이다. */
export interface BotChatSendRequest {
  threadId: string;
  /** Relay가 저장한 사용자 말의 ID. */
  messageId: string;
  target: { targetId: string; label: string };
  title: string;
  text: string;
  /** 이 채팅에 앞서 저장해 둔 봇 쪽 값. 처음 보내는 말이면 null이다. */
  externalRef: Record<string, unknown> | null;
  /** 이 말 앞의 대화(오래된 것부터). 대화를 스스로 기억하지 못하는 봇에게 함께 보낸다. */
  history: Array<{ role: ChatRole; text: string }>;
  /** 명령 인자로 보내기에 긴 글을 파일로 남기고 그 절대 경로를 돌려준다. */
  spill?: (text: string) => string;
}

/** 보낸 결과. working이면 chatSync로 답을 기다리고, done이면 reply가 곧 답이다. */
export interface BotChatReceipt {
  state: "working" | "done" | "failed";
  externalRef?: Record<string, unknown> | null;
  reply?: string;
  error?: string;
}

export interface BotChatSyncRequest {
  threadId: string;
  targetName: string;
  externalRef: Record<string, unknown> | null;
}

/** 기다리는 답의 지금 모습. working이면 text는 비어 있고 activity에 진행 과정이 담긴다. */
export interface BotChatUpdate {
  state: "working" | "done" | "failed";
  text: string;
  activity: ChatActivity;
  externalRef?: Record<string, unknown> | null;
  error?: string;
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
  /** 채팅: 말 한 번을 보낸다. 이 메서드가 있는 어댑터의 봇만 Relay Chat 목록에 나온다. */
  chatSend?(request: BotChatSendRequest): Promise<BotChatReceipt>;
  /** 채팅: 기다리는 답을 한 번 확인한다. 알 수 없으면(연결 실패 등) null이다. */
  chatSync?(request: BotChatSyncRequest): Promise<BotChatUpdate | null>;
  /** 채팅: 봇 쪽 앱에서 그 채팅을 연다. */
  chatOpen?(request: BotChatSyncRequest): Promise<{ ok: boolean; error?: string }>;
}
