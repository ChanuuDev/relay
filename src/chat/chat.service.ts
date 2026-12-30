import {
  CHAT_GAVE_UP_TEXT, CHAT_HALTED_TEXT, NATIVE_BOT_ENGINE_LABELS, chatTitleOf, composeChatMessage, steerActivity, targetUnsupported,
  type ChatAnswerInput, type ChatAttachment, type ChatBotsResponse, type ChatDetailResponse, type ChatListResponse, type ChatMessage, type ChatSendInput, type ChatStartInput, type ChatThread,
  type ChatUploadInput, type ChatUploadResponse, type NativeBotEffort,
} from "@relay/core";
import type { BotRegistry } from "../bots/registry";
import { RelayError } from "../errors";
import type { ChatStore } from "./chat.store";
import { ChatUploads } from "./uploads";

/** 화면이 물을 때마다 봇에게 묻지 않도록, 채팅 하나의 답 확인은 이 간격에 한 번만 한다. */
const SYNC_INTERVAL_MS = 1_000;
const INTERRUPTED = "보내는 중에 Relay가 다시 시작되어 봇에게 닿았는지 알 수 없습니다. 다시 보내 주세요.";
const UNREACHABLE = "이 봇의 답을 받아 올 수 없습니다. 봇 연결을 확인하고 다시 보내 주세요.";

const withoutDispatch = (ref: Record<string, unknown> | null): Record<string, unknown> | null => {
  if (!ref || !("dispatching" in ref)) return ref;
  const { dispatching: _dispatching, ...rest } = ref;
  return Object.keys(rest).length ? rest : null;
};

/**
 * Relay Chat의 일: 말을 저장하고, 봇에게 보내고, 화면이 물을 때 답을 확인해 저장한다.
 * 봇에게 보내는 일은 응답을 기다리게 하지 않고 뒤에서 한다(화면은 조회로 진행을 본다).
 */
export class ChatService {
  /** 지금 봇에게 보내는 중인 채팅. 이 동안에는 답을 확인하지 않는다. */
  private readonly sending = new Set<string>();
  private readonly jobs = new Set<Promise<void>>();
  private readonly syncing = new Map<string, Promise<void>>();
  private readonly syncedAt = new Map<string, number>();
  /** 지금 멈추는 중인 채팅과 다 멈출 때. 이 동안에는 뒤에서 온 「끝났다」 알림으로 답을 적지 않는다(멈춤이 적는다). */
  private readonly stopping = new Map<string, Promise<void>>();
  private readonly unsubscribe: () => void;
  private readonly uploads: ChatUploads;

  constructor(
    private readonly store: ChatStore,
    private readonly registry: BotRegistry,
    /** 붙여 넣거나 끌어 놓은 그림·파일과, 인자로 보내기에 긴 글을 두는 폴더. */
    uploadsDirectory: string,
    private readonly now: () => number = Date.now,
  ) {
    this.uploads = new ChatUploads(uploadsDirectory, now);
    // 봇이 답을 끝냈다고 알리면 화면이 묻지 않아도 바로 받아 적는다. 화면을 닫아 둔 채팅이 「답하는 중」으로 남지 않는다.
    this.unsubscribe = this.registry.onChatSettled((_adapterId, threadId) => {
      const job = this.settle(threadId);
      this.jobs.add(job);
      void job.finally(() => this.jobs.delete(job));
    });
  }

  /** 봇의 알림을 그만 듣는다(서버를 닫을 때). */
  close(): void {
    this.unsubscribe();
  }

  bots(refresh = false): Promise<ChatBotsResponse> {
    return this.registry.chatBots(refresh);
  }

  get busy(): boolean {
    return this.sending.size > 0 || this.stopping.size > 0 || this.jobs.size > 0 || this.store.hasWorkingThread();
  }

  /** 봇에게 말을 건네거나 멈추는 중이다. 지금 서버가 꺼지면 닿았는지 알 수 없다. 이미 도는 답은 넣지 않는다. */
  get sendingNow(): boolean { return this.sending.size > 0 || this.stopping.size > 0; }

  async list(sync = false): Promise<ChatListResponse> {
    if (sync) await Promise.all(this.store.threads().filter((thread) => thread.state === "working").map((thread) => this.sync(thread.id)));
    return { schemaVersion: 1, revision: this.store.revision(), items: this.store.threads(), memoPrompt: true };
  }

  async detail(id: string, sync = false): Promise<ChatDetailResponse> {
    this.store.need(id);
    if (sync) await this.sync(id);
    return this.snapshot(id);
  }

  private snapshot(id: string): ChatDetailResponse {
    return { schemaVersion: 1, revision: this.store.revision(), thread: this.store.need(id), messages: this.store.messages(id) };
  }

  /** 새 채팅을 만들고 첫 말을 보낸다. */
  async start(input: ChatStartInput): Promise<ChatDetailResponse> {
    const bot = await this.registry.chatBot(input.target.adapterId, input.target.targetId);
    if (!bot) throw new RelayError("NOT_FOUND", "채팅할 봇을 찾을 수 없습니다. 봇 목록을 새로 고쳐 주세요.", 3, 404);
    if (input.engine && NATIVE_BOT_ENGINE_LABELS[input.engine] !== bot.agent) {
      throw targetUnsupported("에이전트를 바꿔 시작하려면 채팅을 PostgreSQL에 저장해야 합니다. `relay storage status`로 저장 위치를 확인하세요.");
    }
    this.checkChats(input.attachments, null);
    const thread = this.store.createThread({ adapterId: bot.adapterId, targetId: bot.id, targetName: bot.name, agent: bot.agent ?? null, title: chatTitleOf(input), model: input.model, effort: input.effort });
    this.post(thread.id, input);
    return this.snapshot(thread.id);
  }

  /** 있는 채팅에 이어 말한다. 봇이 답하는 중이면 그 차례에 말을 더한다(말을 더할 수 없는 봇이면 받지 않는다). */
  async send(id: string, input: ChatSendInput): Promise<ChatDetailResponse> {
    this.store.need(id);
    this.checkChats(input.attachments, id);
    // 멈추는 중이면 다 멈춘 뒤에 새로 묻는다.
    await this.stopping.get(id);
    const thread = this.store.need(id);
    if (thread.state === "working") return this.say(thread, input);
    this.post(id, input);
    return this.snapshot(id);
  }

  /** 답하는 중인 봇에게 말을 더한다. 더한 말은 기다리는 답 앞에 놓인다. */
  private async say(thread: ChatThread, input: ChatSendInput): Promise<ChatDetailResponse> {
    const busy = () => new RelayError("CONFLICT", "봇이 답하는 중입니다. 답이 끝난 뒤에 보내 주세요.", 2, 409);
    const before = this.store.pending(thread.id);
    if (!before || this.sending.has(thread.id) || this.stopping.has(thread.id)) throw busy();
    const attachments = this.exportChats(thread.id, input.attachments);
    const visible = await this.registry.visible(thread.adapterId, thread.targetId, attachments);
    const result = await this.registry.chatSay(thread.adapterId, {
      threadId: thread.id, targetName: thread.targetName, externalRef: withoutDispatch(thread.externalRef),
      text: composeChatMessage({ ...input, attachments: visible.attachments }) + visible.note, said: input.text, attachments: visible.attachments,
    });
    if (!result.ok) {
      // 답이 막 끝나 더할 수 없었으면, 그 답을 받아 적고 새로 묻는다.
      await this.settle(thread.id);
      if (this.store.need(thread.id).state === "working") throw new RelayError("CONFLICT", result.error ?? busy().message, 2, 409);
      this.post(thread.id, input);
      return this.snapshot(thread.id);
    }
    const message = { role: "user" as const, state: "done" as const, text: input.text, attachments };
    const pending = this.store.pending(thread.id);
    if (pending?.id === before.id) this.store.addMessageBefore(pending.id, { ...message, activity: steerActivity(before.id, before.activity) });
    else this.store.addMessage(thread.id, message);
    return this.snapshot(thread.id);
  }

  /** 봇의 물음에 답한다: 허락을 묻는 도구 호출이거나 에이전트의 질문이다. 지금 도는 차례에 열려 있는 물음인지는 봇 쪽이 대조한다. */
  async answer(id: string, input: ChatAnswerInput): Promise<ChatDetailResponse> {
    const thread = this.store.need(id);
    const result = await this.registry.chatAnswer(thread.adapterId, { threadId: id, targetName: thread.targetName, externalRef: withoutDispatch(thread.externalRef) }, input);
    this.syncedAt.delete(id);
    await this.sync(id);
    if (!result.ok) throw new RelayError("CONFLICT", result.error ?? "이미 끝났거나 답한 물음입니다.", 2, 409);
    return this.snapshot(id);
  }

  /** 붙인 다른 채팅이 있는 채팅인지 본다. 보내는 채팅 자신은 붙일 수 없다. */
  private checkChats(attachments: readonly ChatAttachment[], threadId: string | null) {
    for (const item of attachments) {
      if (item.kind !== "chat") continue;
      if (item.id === threadId) throw new RelayError("INVALID_ARGUMENT", "지금 채팅은 자신에게 붙일 수 없습니다.");
      if (!item.id || !this.store.thread(item.id)) throw new RelayError("NOT_FOUND", `붙인 채팅 「${item.name}」을 찾을 수 없습니다. 지워졌을 수 있습니다.`, 3, 404);
    }
  }

  /** 붙인 다른 채팅을 지금의 대화 기록 파일로 내보내고 그 경로를 첨부에 적는다. 봇은 그 파일을 읽는다. */
  private exportChats(threadId: string, attachments: readonly ChatAttachment[]): ChatAttachment[] {
    return attachments.map((item) => {
      if (item.kind !== "chat" || !item.id) return item;
      const { path: _stale, size: _size, type: _type, ...rest } = item;
      const source = this.store.thread(item.id);
      return { ...rest, ...(source && this.uploads.transcript(threadId, source, this.store.messages(source.id))) };
    });
  }

  private post(threadId: string, input: ChatSendInput) {
    const user = this.store.addMessage(threadId, { role: "user", state: "done", text: input.text, attachments: this.exportChats(threadId, input.attachments) });
    const pending = this.store.addMessage(threadId, { role: "assistant", state: "working", text: "" });
    this.store.updateThread(threadId, { state: "working", error: null });
    this.dispatch(threadId, [user], pending.id, input.memoLinks);
  }

  /** 실패한 마지막 답을 다시 받는다: 그 앞의 내 말을 봇에게 다시 보낸다. */
  retry(id: string): ChatDetailResponse {
    const thread = this.store.need(id);
    if (thread.state === "working") throw new RelayError("CONFLICT", "봇이 답하는 중입니다.", 2, 409);
    const messages = this.store.messages(id);
    const last = messages[messages.length - 1];
    // 답하는 중에 말을 더했으면 그 말들까지 모두 다시 보낸다.
    let from = messages.length - 1;
    while (from > 0 && messages[from - 1]!.role === "user") from -= 1;
    const said = messages.slice(from, -1);
    if (!last || last.role !== "assistant" || last.state !== "failed" || !said.length) {
      throw new RelayError("INVALID_ARGUMENT", "다시 보낼 실패한 말이 없습니다.");
    }
    // 같은 답 ID를 다시 쓰므로 실패한 실행의 진행 위치가 새 실행을 나누지 않게 한다.
    for (const user of said) if (user.activity?.steer?.replyId === last.id) this.store.updateMessage(user.id, { activity: null });
    this.store.updateMessage(last.id, { state: "working", text: "", activity: null, error: null });
    this.store.updateThread(id, { state: "working", error: null });
    this.dispatch(id, said, last.id);
    return this.snapshot(id);
  }

  /**
   * 답을 멈춘다. 멈추는 통로가 있는 봇(Relay 봇)은 쓰고 있던 답을 실제로 끝내고, 그때까지의 진행 과정을 남긴다.
   * 통로가 없는 봇은 기다리기만 그만둔다(봇은 답을 계속 쓸 수 있다).
   */
  async stop(id: string): Promise<ChatDetailResponse> {
    const thread = this.store.need(id);
    if (thread.state !== "working") return this.snapshot(id);
    const ref = withoutDispatch(thread.externalRef);
    const request = { threadId: id, targetName: thread.targetName, externalRef: ref };
    let stopped!: () => void;
    this.stopping.set(id, new Promise((go) => { stopped = go; }));
    try {
      const result = await this.registry.chatStop(thread.adapterId, request);
      // 멈춘 뒤의 마지막 모습(그때까지의 걸음)을 한 번 받아 둔다. 멈추기 직전에 답이 끝났으면 그 답을 적는다.
      const last = result.supported ? await this.registry.chatSync(thread.adapterId, { ...request, settle: true }) : null;
      const current = this.store.thread(id);
      if (!current) throw new RelayError("NOT_FOUND", "채팅을 찾을 수 없습니다.", 3, 404);
      const pending = this.store.pending(id);
      if (pending && last?.state === "done") this.store.updateMessage(pending.id, { state: "done", text: last.text, activity: last.activity });
      else if (pending) {
        this.store.updateMessage(pending.id, { state: "failed", error: result.stopped ? CHAT_HALTED_TEXT : CHAT_GAVE_UP_TEXT, ...(last ? { activity: last.activity } : {}) });
      }
      const nextRef = last?.externalRef === undefined ? withoutDispatch(current.externalRef) : last.externalRef;
      this.store.updateThread(id, { state: "idle", error: null, externalRef: nextRef });
      this.syncedAt.delete(id);
    } finally { this.stopping.delete(id); stopped(); }
    return this.snapshot(id);
  }

  rename(id: string, title: string): ChatDetailResponse {
    this.store.updateThread(id, { title });
    return this.snapshot(id);
  }

  /** 이 채팅의 모델을 바꾼다. 다음에 보내는 말부터 쓴다. */
  model(id: string, model: string | null): ChatDetailResponse {
    this.store.updateThread(id, { model });
    return this.snapshot(id);
  }

  /** 이 채팅의 추론 강도를 바꾼다. 다음에 보내는 말부터 쓴다. */
  effort(id: string, effort: NativeBotEffort | null): ChatDetailResponse {
    this.store.updateThread(id, { effort });
    return this.snapshot(id);
  }

  remove(id: string): { schemaVersion: 1; revision: number; deleted: boolean } {
    const thread = this.store.need(id);
    // 봇 쪽에 남은 것(돌고 있는 답, 일지)을 먼저 치운다.
    this.registry.chatRemoved(thread.adapterId, { threadId: id, targetName: thread.targetName, externalRef: withoutDispatch(thread.externalRef) });
    const { deleted, attachments } = this.store.deleteThread(id);
    this.syncedAt.delete(id);
    // 이 채팅만 쓰던 올린 파일을 치운다. 실패해도 지우기는 끝난 것이다.
    for (const item of attachments) {
      if ((item.kind === "image" || item.kind === "upload") && item.path && !this.store.pathInUse(item.path)) this.uploads.drop(item.path);
    }
    this.uploads.dropThread(id);
    return { schemaVersion: 1, revision: this.store.revision(), deleted };
  }

  async open(id: string): Promise<{ schemaVersion: 1; ok: boolean; error?: string }> {
    const thread = this.store.need(id);
    const result = await this.registry.chatOpen(thread.adapterId, { threadId: id, targetName: thread.targetName, externalRef: withoutDispatch(thread.externalRef) });
    return { schemaVersion: 1, ...result };
  }

  upload(input: ChatUploadInput): ChatUploadResponse { return this.uploads.save(input); }
  uploaded(id: string) { return this.uploads.find(id); }

  /** 뒤에서 하는 보내기가 모두 끝날 때까지 기다린다(시험과 서버를 닫을 때 쓴다). */
  async settled(): Promise<void> {
    while (this.jobs.size) await Promise.allSettled([...this.jobs]);
  }

  private fail(threadId: string, messageId: string, error: string, externalRef?: Record<string, unknown> | null) {
    this.store.updateMessage(messageId, { state: "failed", error });
    this.store.updateThread(threadId, { state: "failed", error, ...(externalRef !== undefined ? { externalRef } : {}) });
  }

  /** 내 말을 봇에게 보낸다(답하는 중에 더한 말이 있으면 함께). 응답을 기다리게 하지 않고 뒤에서 하며, 결과는 기다리는 답(pending)에 적는다. */
  private dispatch(threadId: string, said: readonly ChatMessage[], pendingId: string, memoLinks?: true) {
    const user = said[0]!;
    const attachments = said.flatMap((message) => message.attachments);
    this.sending.add(threadId);
    const job = (async () => {
      let ref: Record<string, unknown> | null = null;
      try {
        const thread = this.store.need(threadId);
        ref = withoutDispatch(thread.externalRef);
        const before = this.store.messages(threadId).filter((message) => message.seq < user.seq);
        // 전달(블루프린트)로 시작한 채팅의 첫 말에는 회신하는 길이 이미 적혀 있다. 채팅의 첫 안내를 덧붙이지 않는다.
        const first = !before.some((message) => message.role === "user") && !ref?.deliveryId;
        const spoken = said.map((message) => message.text).filter((item) => item.trim()).join("\n\n");
        // 주인이 이 봇에게서 제외한 자료는 사용자가 붙였어도 건네지 않는다.
        const shown = (items: readonly ChatAttachment[]) => this.registry.visible(thread.adapterId, thread.targetId, items);
        const visible = await shown(attachments);
        const text = composeChatMessage({ text: spoken, attachments: visible.attachments, memoLinks }, { first }) + visible.note;
        const history: { role: ChatMessage["role"]; text: string }[] = [];
        for (const message of before) {
          if (message.state !== "done" || !(message.text.trim() || message.attachments.length)) continue;
          history.push({ role: message.role, text: message.role === "user" ? composeChatMessage({ text: message.text, attachments: (await shown(message.attachments)).attachments }) : message.text });
        }
        // 보내는 중임을 저장해 둔다. 이 표시가 남은 채 서버가 꺼졌다면 닿았는지 알 수 없는 말이다.
        this.store.updateThread(threadId, { externalRef: { ...(ref ?? {}), dispatching: user.id } });
        const receipt = await this.registry.chatSend(thread.adapterId, {
          threadId, messageId: user.id, target: { targetId: thread.targetId, label: thread.targetName }, title: thread.title, text, said: spoken, externalRef: ref, history,
          spill: (long) => this.uploads.spill(threadId, user.id, long), attachments: visible.attachments, ...(thread.model ? { model: thread.model } : {}), ...(thread.effort ? { effort: thread.effort } : {}),
        });
        const nextRef = receipt.externalRef === undefined ? ref : receipt.externalRef;
        if (!this.store.thread(threadId)) {
          // 그 사이 채팅을 지웠다. 방금 시작한 답이 주인 없이 돌지 않게 치운다.
          if (receipt.state === "working") this.registry.chatRemoved(thread.adapterId, { threadId, targetName: thread.targetName, externalRef: nextRef });
          return;
        }
        const pending = this.store.message(pendingId);
        if (!pending || pending.state !== "working") {
          // 그 사이 멈췄다. 방금 시작한 답도 멈추고, 봇 쪽 채팅은 이어 쓸 수 있게 남긴다.
          if (receipt.state === "working") void this.registry.chatStop(thread.adapterId, { threadId, targetName: thread.targetName, externalRef: nextRef });
          this.store.updateThread(threadId, { externalRef: receipt.state === "failed" ? ref : nextRef });
          return;
        }
        if (receipt.state === "failed") this.fail(threadId, pendingId, receipt.error || "봇에게 보내지 못했습니다.", ref);
        else if (receipt.state === "done") {
          this.store.updateMessage(pendingId, { state: "done", text: receipt.reply ?? "" });
          this.store.updateThread(threadId, { state: "idle", error: null, externalRef: nextRef });
        } else this.store.updateThread(threadId, { externalRef: nextRef });
      } catch (error) {
        try { if (this.store.thread(threadId)) this.fail(threadId, pendingId, error instanceof RelayError ? error.message : "봇에게 보내지 못했습니다.", ref); } catch { /* 저장소가 닫혔다. */ }
      } finally { this.sending.delete(threadId); }
    })();
    this.jobs.add(job);
    void job.finally(() => this.jobs.delete(job));
  }

  /** 기다리는 답을 한 번 확인한다. 같은 채팅을 겹쳐 묻지 않고, 간격 안에 다시 물으면 건너뛴다. */
  private sync(threadId: string, settle = false): Promise<void> {
    const running = this.syncing.get(threadId);
    if (running) return running;
    const job = this.check(threadId, settle).catch(() => { /* 확인하지 못했으면 다음에 다시 묻는다. */ }).finally(() => this.syncing.delete(threadId));
    this.syncing.set(threadId, job);
    return job;
  }

  /** 막 끝난 답이면 마무리를 기다려 받아 적는다. 아직 답하는 중이면 그대로다. */
  private async settle(threadId: string): Promise<void> {
    // 묻고 있던 것은 끝나기 전의 모습을 읽었을 수 있다. 다 끝난 뒤에 새로 묻는다.
    for (let running = this.syncing.get(threadId); running; running = this.syncing.get(threadId)) await running;
    this.syncedAt.delete(threadId);
    await this.sync(threadId, true);
  }

  private async check(threadId: string, settle = false): Promise<void> {
    const thread = this.store.thread(threadId);
    if (!thread || thread.state !== "working" || this.sending.has(threadId) || this.stopping.has(threadId)) return;
    const pending = this.store.pending(threadId);
    if (!pending) { this.store.updateThread(threadId, { state: "idle" }); return; }
    const ref = withoutDispatch(thread.externalRef);
    if (thread.externalRef && "dispatching" in thread.externalRef) return this.fail(threadId, pending.id, INTERRUPTED, ref);
    if (!this.registry.get(thread.adapterId)?.chatSync) return this.fail(threadId, pending.id, UNREACHABLE);
    const at = this.now();
    if (at - (this.syncedAt.get(threadId) ?? -Infinity) < SYNC_INTERVAL_MS) return;
    this.syncedAt.set(threadId, at);

    const update = await this.registry.chatSync(thread.adapterId, { threadId, targetName: thread.targetName, externalRef: ref, ...(settle ? { settle } : {}) });
    if (!update) return;
    // 묻는 사이 채팅을 지웠거나 기다리기를 그만두었으면 쓰지 않는다.
    const current = this.store.thread(threadId);
    const still = current?.state === "working" ? this.store.pending(threadId) : null;
    if (!current || !still || still.id !== pending.id || this.sending.has(threadId) || this.stopping.has(threadId)) return;
    const nextRef = update.externalRef === undefined ? {} : { externalRef: update.externalRef };
    if (update.state === "working") {
      this.store.updateMessage(pending.id, { activity: update.activity });
      if (update.externalRef !== undefined) this.store.updateThread(threadId, nextRef);
    } else if (update.state === "done") {
      this.store.updateMessage(pending.id, { state: "done", text: update.text, activity: update.activity });
      this.store.updateThread(threadId, { state: "idle", error: null, ...nextRef });
      this.syncedAt.delete(threadId);
    } else {
      const error = update.error || "봇이 답을 끝내지 못했습니다.";
      this.store.updateMessage(pending.id, { state: "failed", text: update.text, activity: update.activity, error });
      this.store.updateThread(threadId, { state: "failed", error, ...nextRef });
      this.syncedAt.delete(threadId);
    }
  }
}
