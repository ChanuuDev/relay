import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CHAT_GAVE_UP_TEXT, CHAT_HALTED_TEXT, CHAT_UPLOAD_ID_LENGTH, MAX_CHAT_UPLOAD_BYTES, chatTitleOf, chatTranscript, chatUploadName, composeChatMessage, imageTypeOf,
  type ChatAnswerInput, type ChatAttachment, type ChatBotsResponse, type ChatDetailResponse, type ChatListResponse, type ChatMessage, type ChatSendInput, type ChatStartInput, type ChatThread,
  type ChatUploadInput, type ChatUploadResponse, type NativeBotEffort,
} from "@relay/core";
import type { BotRegistry } from "../bots/registry";
import { RelayError } from "../errors";
import type { ChatStore } from "./chat.store";

/** 화면이 물을 때마다 봇에게 묻지 않도록, 채팅 하나의 답 확인은 이 간격에 한 번만 한다. */
const SYNC_INTERVAL_MS = 1_000;
const INTERRUPTED = "보내는 중에 Relay가 다시 시작되어 봇에게 닿았는지 알 수 없습니다. 다시 보내 주세요.";
const UNREACHABLE = "이 봇의 답을 받아 올 수 없습니다. 봇 연결을 확인하고 다시 보내 주세요.";
const EXTENSIONS: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/avif": ".avif" };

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
  /** 지금 멈추는 중인 채팅. 이 동안에는 뒤에서 온 「끝났다」 알림으로 답을 적지 않는다(멈춤이 적는다). */
  private readonly stopping = new Set<string>();
  private readonly unsubscribe: () => void;

  constructor(
    private readonly store: ChatStore,
    private readonly registry: BotRegistry,
    /** 붙여 넣거나 끌어 놓은 그림·파일과, 인자로 보내기에 긴 글을 두는 폴더. */
    private readonly uploadsDirectory: string,
    private readonly now: () => number = Date.now,
  ) {
    // 봇이 답을 끝냈다고 알리면 화면이 묻지 않아도 바로 받아 적는다. 화면을 닫아 둔 채팅이 「답하는 중」으로 남지 않는다.
    this.unsubscribe = this.registry.onChatSettled((_adapterId, threadId) => {
      this.syncedAt.delete(threadId);
      const job = this.sync(threadId);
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

  async list(sync = false): Promise<ChatListResponse> {
    if (sync) await Promise.all(this.store.threads().filter((thread) => thread.state === "working").map((thread) => this.sync(thread.id)));
    return { schemaVersion: 1, revision: this.store.revision(), items: this.store.threads() };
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
    this.checkChats(input.attachments, null);
    const thread = this.store.createThread({ adapterId: bot.adapterId, targetId: bot.id, targetName: bot.name, agent: bot.agent ?? null, title: chatTitleOf(input), model: input.model, effort: input.effort });
    this.post(thread.id, input);
    return this.snapshot(thread.id);
  }

  /** 있는 채팅에 이어 말한다. 봇이 답하는 중이면 그 차례에 말을 더한다(말을 더할 수 없는 봇이면 받지 않는다). */
  async send(id: string, input: ChatSendInput): Promise<ChatDetailResponse> {
    const thread = this.store.need(id);
    this.checkChats(input.attachments, id);
    if (thread.state === "working") return this.say(thread, input);
    this.post(id, input);
    return this.snapshot(id);
  }

  /** 답하는 중인 봇에게 말을 더한다. 더한 말은 기다리는 답 앞에 놓인다. */
  private async say(thread: ChatThread, input: ChatSendInput): Promise<ChatDetailResponse> {
    const busy = () => new RelayError("CONFLICT", "봇이 답하는 중입니다. 답이 끝난 뒤에 보내 주세요.", 2, 409);
    if (!this.store.pending(thread.id) || this.sending.has(thread.id) || this.stopping.has(thread.id)) throw busy();
    const result = await this.registry.chatSay(thread.adapterId, {
      threadId: thread.id, targetName: thread.targetName, externalRef: withoutDispatch(thread.externalRef),
      text: composeChatMessage({ text: input.text, attachments: input.attachments }), said: input.text, attachments: input.attachments,
    });
    if (!result.ok) throw new RelayError("CONFLICT", result.error ?? busy().message, 2, 409);
    const message = { role: "user" as const, state: "done" as const, text: input.text, attachments: input.attachments };
    const pending = this.store.pending(thread.id);
    if (pending) this.store.addMessageBefore(pending.id, message);
    else this.store.addMessage(thread.id, message);
    return this.snapshot(thread.id);
  }

  /** 봇이 허락을 묻는 도구 호출에 답한다. */
  async answer(id: string, input: ChatAnswerInput): Promise<ChatDetailResponse> {
    const thread = this.store.need(id);
    const result = await this.registry.chatAnswer(thread.adapterId, { threadId: id, targetName: thread.targetName, externalRef: withoutDispatch(thread.externalRef) }, input.ask, input.answer);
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

  /**
   * 붙인 다른 채팅을 지금의 대화 기록 파일로 내보내고 그 경로를 첨부에 적는다. 봇은 그 파일을 읽는다.
   * 파일은 보내는 채팅의 폴더에 두어, 그 채팅을 지울 때 함께 치운다.
   */
  private exportChats(threadId: string, attachments: readonly ChatAttachment[]): ChatAttachment[] {
    if (!attachments.some((item) => item.kind === "chat")) return [...attachments];
    const directory = path.join(this.uploadsDirectory, "messages", threadId);
    return attachments.map((item) => {
      if (item.kind !== "chat" || !item.id) return item;
      const { path: _stale, size: _size, type: _type, ...rest } = item;
      const source = this.store.thread(item.id);
      if (!source) return rest;
      try {
        const text = chatTranscript(source, this.store.messages(source.id));
        mkdirSync(directory, { recursive: true });
        const file = path.join(directory, `chat-${source.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 16)}-${this.now().toString(36)}.md`);
        writeFileSync(file, text, "utf8");
        return { ...rest, path: file, size: Buffer.byteLength(text, "utf8"), type: "text/markdown" };
      } catch { return rest; }
    });
  }

  private post(threadId: string, input: ChatSendInput) {
    const user = this.store.addMessage(threadId, { role: "user", state: "done", text: input.text, attachments: this.exportChats(threadId, input.attachments) });
    const pending = this.store.addMessage(threadId, { role: "assistant", state: "working", text: "" });
    this.store.updateThread(threadId, { state: "working", error: null });
    this.dispatch(threadId, [user], pending.id);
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
    this.stopping.add(id);
    try {
      const result = await this.registry.chatStop(thread.adapterId, request);
      // 멈춘 뒤의 마지막 모습(그때까지의 걸음)을 한 번 받아 둔다. 멈추기 직전에 답이 끝났으면 그 답을 적는다.
      const last = result.supported ? await this.registry.chatSync(thread.adapterId, request) : null;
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
    } finally { this.stopping.delete(id); }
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
      if ((item.kind !== "image" && item.kind !== "upload") || !item.path || !this.owns(item.path)) continue;
      try { if (!this.store.pathInUse(item.path)) rmSync(item.path, { force: true }); } catch { /* 남은 파일은 해롭지 않다. */ }
    }
    try { rmSync(path.join(this.uploadsDirectory, "messages", id), { recursive: true, force: true }); } catch { /* 위와 같다. */ }
    return { schemaVersion: 1, revision: this.store.revision(), deleted };
  }

  async open(id: string): Promise<{ schemaVersion: 1; ok: boolean; error?: string }> {
    const thread = this.store.need(id);
    const result = await this.registry.chatOpen(thread.adapterId, { threadId: id, targetName: thread.targetName, externalRef: withoutDispatch(thread.externalRef) });
    return { schemaVersion: 1, ...result };
  }

  private owns(filePath: string): boolean {
    const relative = path.relative(this.uploadsDirectory, filePath);
    return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
  }

  /** 붙여 넣거나 끌어 놓은 그림·파일을 이 PC에 저장한다. 내용이 같으면 같은 파일을 가리킨다. */
  upload(input: ChatUploadInput): ChatUploadResponse {
    const bytes = Buffer.from(input.data, "base64");
    if (!bytes.length) throw new RelayError("INVALID_ARGUMENT", "빈 파일은 붙일 수 없습니다.");
    if (bytes.length > MAX_CHAT_UPLOAD_BYTES) throw new RelayError("PAYLOAD_TOO_LARGE", `파일은 ${MAX_CHAT_UPLOAD_BYTES / 1024 / 1024}MB까지 붙일 수 있습니다.`, 2, 413);
    const id = createHash("sha256").update(bytes).digest("hex").slice(0, CHAT_UPLOAD_ID_LENGTH);
    // 화면이 알려 준 형식은 믿지 않는다. 그림인지는 파일 머리의 서명으로 정한다.
    const image = imageTypeOf(bytes);
    const type = image ?? (input.type.startsWith("image/") ? "application/octet-stream" : input.type);
    let name = chatUploadName(input.name);
    if (image && !/\.[A-Za-z0-9]{1,8}$/.test(name)) name += EXTENSIONS[image] ?? "";
    const directory = path.join(this.uploadsDirectory, id.slice(0, 2));
    const file = path.join(directory, `${id}-${name}`);
    try {
      mkdirSync(directory, { recursive: true });
      if (!existsSync(file)) writeFileSync(file, bytes);
    } catch { throw new RelayError("STORAGE_ERROR", "파일을 저장하지 못했습니다.", 5, 500); }
    return { schemaVersion: 1, id, name: input.name, path: file, size: bytes.length, type, image: Boolean(image) };
  }

  /** 올린 파일 하나. 화면이 붙인 그림을 작게 보일 때 읽는다. */
  uploaded(id: string): { path: string; type: string; image: boolean; size: number } | null {
    const directory = path.join(this.uploadsDirectory, id.slice(0, 2));
    let name: string | undefined;
    try { name = readdirSync(directory).find((entry) => entry.startsWith(`${id}-`)); } catch { return null; }
    if (!name) return null;
    const file = path.join(directory, name);
    try {
      const head = Buffer.alloc(32);
      const handle = openSync(file, "r");
      try { readSync(handle, head, 0, head.length, 0); } finally { closeSync(handle); }
      const image = imageTypeOf(head);
      return { path: file, type: image ?? "application/octet-stream", image: Boolean(image), size: statSync(file).size };
    } catch { return null; }
  }

  /** 뒤에서 하는 보내기가 모두 끝날 때까지 기다린다(시험과 서버를 닫을 때 쓴다). */
  async settled(): Promise<void> {
    while (this.jobs.size) await Promise.allSettled([...this.jobs]);
  }

  private fail(threadId: string, messageId: string, error: string, externalRef?: Record<string, unknown> | null) {
    this.store.updateMessage(messageId, { state: "failed", error });
    this.store.updateThread(threadId, { state: "failed", error, ...(externalRef !== undefined ? { externalRef } : {}) });
  }

  /** 내 말을 봇에게 보낸다(답하는 중에 더한 말이 있으면 함께). 응답을 기다리게 하지 않고 뒤에서 하며, 결과는 기다리는 답(pending)에 적는다. */
  private dispatch(threadId: string, said: readonly ChatMessage[], pendingId: string) {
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
        const text = composeChatMessage({ text: spoken, attachments }, { first });
        const history = before
          .filter((message) => message.state === "done" && (message.text.trim() || message.attachments.length))
          .map((message) => ({ role: message.role, text: message.role === "user" ? composeChatMessage({ text: message.text, attachments: message.attachments }) : message.text }));
        // 보내는 중임을 저장해 둔다. 이 표시가 남은 채 서버가 꺼졌다면 닿았는지 알 수 없는 말이다.
        this.store.updateThread(threadId, { externalRef: { ...(ref ?? {}), dispatching: user.id } });
        const receipt = await this.registry.chatSend(thread.adapterId, {
          threadId, messageId: user.id, target: { targetId: thread.targetId, label: thread.targetName }, title: thread.title, text, said: spoken, externalRef: ref, history,
          spill: (long) => this.spill(threadId, user.id, long), attachments, ...(thread.model ? { model: thread.model } : {}), ...(thread.effort ? { effort: thread.effort } : {}),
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

  private spill(threadId: string, messageId: string, text: string): string {
    const directory = path.join(this.uploadsDirectory, "messages", threadId);
    mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `${messageId}.md`);
    writeFileSync(file, text, "utf8");
    return file;
  }

  /** 기다리는 답을 한 번 확인한다. 같은 채팅을 겹쳐 묻지 않고, 간격 안에 다시 물으면 건너뛴다. */
  private sync(threadId: string): Promise<void> {
    const running = this.syncing.get(threadId);
    if (running) return running;
    const job = this.check(threadId).catch(() => { /* 확인하지 못했으면 다음에 다시 묻는다. */ }).finally(() => this.syncing.delete(threadId));
    this.syncing.set(threadId, job);
    return job;
  }

  private async check(threadId: string): Promise<void> {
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

    const update = await this.registry.chatSync(thread.adapterId, { threadId, targetName: thread.targetName, externalRef: ref });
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
