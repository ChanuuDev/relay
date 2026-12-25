import type { BotDelivery, BotDeliveryReply, BotTarget, BotTargetRef, ChatActivity, ChatAnswerInput, ChatAttachment, ChatRole, CompiledBlueprint, DeliveryState, DeliveryStyle, NativeBotEffort } from "@relay/core";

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
  /** text 가운데 사용자가 친 글(머리말과 첨부 줄을 뺀 것). `/스킬`은 여기서만 찾는다. */
  said?: string;
  /** 이 채팅에 앞서 저장해 둔 봇 쪽 값. 처음 보내는 말이면 null이다. */
  externalRef: Record<string, unknown> | null;
  /** 이 말 앞의 대화(오래된 것부터). 대화를 스스로 기억하지 못하는 봇에게 함께 보낸다. */
  history: Array<{ role: ChatRole; text: string }>;
  /** 명령 인자로 보내기에 긴 글을 파일로 남기고 그 절대 경로를 돌려준다. */
  spill?: (text: string) => string;
  /** 이번 말에 붙은 첨부. text에도 줄로 들어 있지만, 읽기 권한을 스스로 여는 봇(Relay 봇)은 이 목록으로 그 경로만 연다. */
  attachments?: ChatAttachment[];
  /** 이 채팅에서만 쓰는 모델과 추론 강도. 없으면 봇 설정을 따른다(Relay 봇만 쓴다). */
  model?: string;
  effort?: NativeBotEffort;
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
  /** 답이 막 끝나 마무리하는 중이면 다 될 때까지 기다린다. 멈춘 뒤의 마지막 모습을 읽을 때 쓴다. */
  settle?: boolean;
}

/** 봇이 답하는 중에 더한 말. text는 첨부 목록까지 붙인, 봇이 그대로 읽을 글이다. */
export interface BotChatSayRequest extends BotChatSyncRequest {
  text: string;
  /** text 가운데 사용자가 친 글. */
  said?: string;
  attachments: ChatAttachment[];
}

/** 기다리는 답의 지금 모습. working이면 text는 비어 있고 activity에 진행 과정이 담긴다. */
export interface BotChatUpdate {
  state: "working" | "done" | "failed";
  text: string;
  activity: ChatActivity;
  externalRef?: Record<string, unknown> | null;
  error?: string;
}

/** 전달이 이어지는 채팅을 연 결과. threadId가 있으면 화면이 Relay Chat에서 그 채팅을 연다. */
export interface BotOpenChat { ok: boolean; error?: string; threadId?: string }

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
  /** 전달이 이어지는 채팅을 연다. 다른 앱의 채팅이면 그 앱에서 바로 열고(예: Orca 채팅 탭 포커스), Relay Chat이면 그 채팅의 ID를 돌려준다. */
  openChat?(delivery: BotDelivery): Promise<BotOpenChat>;
  /** 채팅: 사용자가 붙인 자료 가운데 이 봇에게 건넬 것만 남긴다. note는 뺀 것이 있을 때 봇에게 보일 글이다. 없으면 모두 건넨다. */
  visible?(targetId: string, attachments: readonly ChatAttachment[]): Promise<{ attachments: ChatAttachment[]; note: string }>;
  /** 채팅: 말 한 번을 보낸다. 이 메서드가 있는 어댑터의 봇만 Relay Chat 목록에 나온다. */
  chatSend?(request: BotChatSendRequest): Promise<BotChatReceipt>;
  /** 채팅: 기다리는 답을 한 번 확인한다. 알 수 없으면(연결 실패 등) null이다. */
  chatSync?(request: BotChatSyncRequest): Promise<BotChatUpdate | null>;
  /** 채팅: 봇 쪽 앱에서 그 채팅을 연다. */
  chatOpen?(request: BotChatSyncRequest): Promise<{ ok: boolean; error?: string }>;
  /** 채팅: 쓰고 있는 답을 멈춘다. 이 메서드가 없는 어댑터의 봇은 멈출 수 없고, Relay는 기다리기만 그만둔다. */
  chatStop?(request: BotChatSyncRequest): Promise<{ stopped: boolean }>;
  /** 채팅: 봇이 답하는 중에 말을 더한다. 받지 못하면 까닭(error)을 돌려준다. 이 메서드가 없는 봇은 답이 끝난 뒤에만 말을 받는다. */
  chatSay?(request: BotChatSayRequest): Promise<{ ok: boolean; error?: string }>;
  /**
   * 채팅: 물음(`activity.asks`의 허락이나 질문)에 답한다. 그런 물음이 없거나 이미 끝났으면 ok가 false다.
   * uncertain이면 답은 보냈지만 봇이 받았는지 확인하지 못한 것이다.
   */
  chatAnswer?(request: BotChatSyncRequest, input: ChatAnswerInput): Promise<{ ok: boolean; error?: string; uncertain?: boolean }>;
  /**
   * 채팅: 답이 끝나면(성공·실패·멈춤) 그 채팅의 ID로 알린다. 화면이 묻지 않아도 Relay가 답을 받아 적게 한다.
   * 돌려주는 함수는 듣기를 그만둔다.
   */
  onChatSettled?(listener: (threadId: string) => void): () => void;
  /** 채팅: 그 채팅이 지워졌다. 봇 쪽에 남긴 것(일지 등)을 치운다. */
  chatRemoved?(request: BotChatSyncRequest): void;
}
