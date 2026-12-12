import { randomUUID } from "node:crypto";
import { CHAT_ROUTING_VERSION } from "@relay/core";
import type {
  ChatAnswerInput, ChatAttachment, ChatBotsResponse, ChatDetailResponse, ChatListResponse, ChatOpening, ChatPinInput, ChatPreviewInput, ChatPreviewResponse, ChatReceipt, ChatResolveInput, ChatRunRef, ChatSendInput,
  ChatStartInput, ChatSteerInput, ChatTargetsResponse, ChatTurnInput, ChatUploadInput, NativeBotEffort,
} from "@relay/core";
import type { BotRegistry } from "../bots/registry";
import type { BotStorage } from "../bots/native/store";
import { RelayError } from "../errors";
import type { ChatApiService } from "./chat-api";
import { persist, type ChatLink } from "./chat-link";
import type { DeviceFiles } from "./device-files";
import type { ChatUploads } from "./uploads";

const CHATS = "/api/v1/chats";
const route = (id: string, action?: string) => `${CHATS}/${encodeURIComponent(id)}${action ? `/${action}` : ""}`;
/** 저장소는 PC의 답을 10초까지 기다린다(멈추기·허락·말 더하기). 그보다 넉넉히 둔다. */
const CONTROL = { timeoutMs: 20_000 };
const newRequestId = () => `req_${randomUUID().replaceAll("-", "")}`;

export type RemoteChatOptions = {
  link: ChatLink;
  registry: BotRegistry;
  uploads: ChatUploads;
  files: DeviceFiles;
  /** 지운 채팅을 가리키던 예약을 정리한다. */
  store: Pick<BotStorage, "schedules" | "noteSchedule">;
  /** 새 채팅을 접수하기 전에 이 PC의 봇 설정을 저장소에 알린다. */
  sync?: () => Promise<void>;
};

/**
 * 채팅을 PostgreSQL에 두는 PC의 채팅 API. 대화의 원본은 채팅 저장소에 있고 여기서는 중계한다.
 * 이 PC에서만 되는 일(봇 목록, 첨부 올리기, 다른 앱에서 열기, 파일 경로 풀기)만 직접 한다.
 */
export class RemoteChatService implements ChatApiService {
  constructor(private readonly options: RemoteChatOptions) {}

  private get link() { return this.options.link; }

  private shown(detail: ChatDetailResponse): ChatDetailResponse {
    return { ...detail, messages: detail.messages.map((message) => (message.attachments.some((item) => item.path) ? { ...message, attachments: this.options.files.show(message.attachments) } : message)) };
  }

  private hidden<T extends { attachments: ChatAttachment[] }>(input: T): T { return { ...input, attachments: this.options.files.hide(input.attachments) }; }

  private async post(id: string, action: string, body: unknown, options?: { timeoutMs: number }): Promise<ChatDetailResponse> {
    return this.shown(await this.link.call<ChatDetailResponse>(route(id, action), body, options));
  }

  async bots(refresh = false): Promise<ChatBotsResponse> { return { ...(await this.options.registry.chatBots(refresh)), routingVersion: CHAT_ROUTING_VERSION }; }

  list(): Promise<ChatListResponse> { return this.link.read<ChatListResponse>(`${CHATS}?device=${encodeURIComponent(this.link.deviceId)}`); }

  async detail(id: string): Promise<ChatDetailResponse> { return this.shown(await this.link.read<ChatDetailResponse>(route(id))); }

  /** 채팅과 요청의 번호를 여기서 정한다. 응답을 잃어 다시 보내도 채팅이 둘 생기지 않는다. */
  async start(input: ChatStartInput, opening?: ChatOpening): Promise<ChatDetailResponse> {
    const bot = await this.options.registry.chatBot(input.target.adapterId, input.target.targetId);
    if (!bot) throw new RelayError("NOT_FOUND", "채팅할 봇을 찾을 수 없습니다. 봇 목록을 새로 고쳐 주세요.", 3, 404);
    await this.options.sync?.().catch(() => { /* 저장소에 닿지 못하면 아래에서 알린다 */ });
    const body = { ...this.hidden(input), id: opening?.id ?? `cht_${randomUUID().replaceAll("-", "")}`, requestId: opening?.requestId ?? newRequestId(), bot: { name: bot.name, agent: bot.agent ?? null } };
    return this.shown(await persist(() => this.link.call<ChatDetailResponse>(CHATS, body)));
  }

  send(id: string, input: ChatSendInput, requestId?: string | null): Promise<ChatDetailResponse> {
    const body = { ...this.hidden(input), requestId: requestId ?? newRequestId() };
    return persist(() => this.post(id, "messages", body, CONTROL));
  }

  steer(id: string, input: ChatSteerInput): Promise<ChatDetailResponse> { return this.post(id, "messages", this.hidden(input), CONTROL); }
  answer(id: string, input: ChatAnswerInput, ref: ChatRunRef = {}): Promise<ChatDetailResponse> { return this.post(id, "answer", { ...input, ...ref }, CONTROL); }
  stop(id: string, ref: ChatRunRef = {}): Promise<ChatDetailResponse> { return this.post(id, "stop", ref, CONTROL); }
  retry(id: string): Promise<ChatDetailResponse> { return this.post(id, "retry", {}); }
  rename(id: string, title: string): Promise<ChatDetailResponse> { return this.post(id, "rename", { title }); }
  model(id: string, model: string | null): Promise<ChatDetailResponse> { return this.post(id, "model", { model }); }
  effort(id: string, effort: NativeBotEffort | null): Promise<ChatDetailResponse> { return this.post(id, "effort", { effort }); }

  async remove(id: string): Promise<{ schemaVersion: 1; revision: number; deleted: boolean }> {
    const { registry, uploads, files, store } = this.options;
    const { thread } = await this.detail(id);
    const { orphans, ...result } = await this.link.call<{ schemaVersion: 1; revision: number; deleted: boolean; orphans?: ChatAttachment[] }>(route(id, "delete"), {}, CONTROL);
    // 여기부터는 이 PC에 남은 것을 치우는 일이다. 채팅은 이미 지워졌으므로 실패해도 알리지 않는다.
    registry.chatRemoved(thread.adapterId, { threadId: id, targetName: thread.targetName, externalRef: thread.externalRef });
    for (const item of files.show(orphans ?? [])) if (item.path) uploads.drop(item.path);
    uploads.dropThread(id);
    try { for (const schedule of store.schedules()) if (schedule.threadId === id) store.noteSchedule(schedule.id, { threadId: null }); } catch { /* 다음 예약이 새 채팅을 연다 */ }
    return result;
  }

  async open(id: string): Promise<{ schemaVersion: 1; ok: boolean; error?: string }> {
    const { thread } = await this.detail(id);
    return { schemaVersion: 1, ...(await this.options.registry.chatOpen(thread.adapterId, { threadId: id, targetName: thread.targetName, externalRef: thread.externalRef })) };
  }

  targets(id: string): Promise<ChatTargetsResponse> { return this.link.call(route(id, "targets")); }
  preview(id: string, input: ChatPreviewInput): Promise<ChatPreviewResponse> { return this.link.call(route(id, "preview"), this.hidden(input)); }
  async turn(id: string, input: ChatTurnInput): Promise<ChatReceipt> {
    const receipt = await persist(() => this.link.call<ChatReceipt>(route(id, "turns"), this.hidden(input)));
    return { ...receipt, detail: this.shown(receipt.detail) };
  }
  pin(id: string, input: ChatPinInput): Promise<ChatDetailResponse> { return this.post(id, "pin", input); }
  resolve(id: string, input: ChatResolveInput): Promise<ChatDetailResponse> { return this.post(id, "resolve", input, CONTROL); }

  upload(input: ChatUploadInput) { return this.options.uploads.save(input); }
  uploaded(id: string) { return this.options.uploads.find(id); }
}
