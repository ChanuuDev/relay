import type { Database } from "bun:sqlite";
import {
  CHAT_GAVE_UP_TEXT, CHAT_HALTED_TEXT, chatPreviewOf, chatTitleOf,
  type ChatActivity, type ChatAttachment, type ChatMessage, type ChatMessageState, type ChatRole, type ChatThread, type ChatThreadState, type NativeBotEffort,
} from "@relay/core";
import { RelayError, storageError } from "../errors";

type ThreadRow = {
  id: string; adapter_id: string; target_id: string; target_name: string; agent: string | null; title: string;
  state: ChatThreadState; preview: string; external_ref_json: string | null; error: string | null; message_count: number;
  created_at: number; updated_at: number; last_message_at: number; effort: string | null; model: string | null;
};

type MessageRow = {
  id: string; thread_id: string; seq: number; role: ChatRole; state: ChatMessageState; text: string;
  attachments_json: string; activity_json: string | null; error: string | null; created_at: number; updated_at: number;
};

const safeJson = <T,>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
};

const toThread = (row: ThreadRow): ChatThread => ({
  id: row.id, adapterId: row.adapter_id, targetId: row.target_id, targetName: row.target_name, agent: row.agent, title: row.title,
  state: row.state, preview: row.preview, externalRef: safeJson<Record<string, unknown> | null>(row.external_ref_json, null),
  error: row.error, messageCount: row.message_count, createdAt: row.created_at, updatedAt: row.updated_at, lastMessageAt: row.last_message_at,
  ...(row.model ? { model: row.model } : {}),
  ...(row.effort ? { effort: row.effort as NativeBotEffort } : {}),
});

const toMessage = (row: MessageRow): ChatMessage => ({
  id: row.id, threadId: row.thread_id, seq: row.seq, role: row.role, state: row.state, text: row.text,
  attachments: safeJson<ChatAttachment[]>(row.attachments_json, []), activity: safeJson<ChatActivity | null>(row.activity_json, null),
  error: row.error, createdAt: row.created_at, updatedAt: row.updated_at,
});

export type NewChatThread = { adapterId: string; targetId: string; targetName: string; agent?: string | null; title: string; model?: string | null; effort?: NativeBotEffort | null };
export type NewChatMessage = {
  role: ChatRole; state: ChatMessageState; text: string;
  attachments?: ChatAttachment[]; activity?: ChatActivity | null; error?: string | null;
};
export type ChatThreadPatch = { title?: string; state?: ChatThreadState; externalRef?: Record<string, unknown> | null; error?: string | null; model?: string | null; effort?: NativeBotEffort | null };
export type ChatMessagePatch = { state?: ChatMessageState; text?: string; activity?: ChatActivity | null; error?: string | null };

/** Relay Chat 저장소. 채팅과 그 안의 말을 이 PC의 SQLite에 둔다. 쓰기마다 저장 번호(revision)를 올려 화면이 바뀐 것만 다시 읽게 한다. */
export class ChatStore {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  private guard<T>(run: () => T): T {
    try { return run(); } catch (error) { if (error instanceof RelayError) throw error; throw storageError(error); }
  }

  private bump() {
    this.db.query("UPDATE chat_meta SET value = value + 1 WHERE key = 'revision'").run();
  }

  revision(): number {
    return this.guard(() => (this.db.query("SELECT value FROM chat_meta WHERE key = 'revision'").get() as { value: number } | null)?.value ?? 0);
  }

  hasWorkingThread(): boolean {
    return this.guard(() => !!this.db.query("SELECT 1 FROM chat_threads WHERE state = 'working' LIMIT 1").get());
  }

  threads(): ChatThread[] {
    return this.guard(() => {
      const asking = this.asking(), stopped = this.stopped();
      return (this.db.query("SELECT * FROM chat_threads ORDER BY last_message_at DESC, id DESC").all() as ThreadRow[]).map(toThread)
        .map((thread) => (thread.state === "working" && asking.has(thread.id) ? { ...thread, asking: true } : thread.state === "idle" && stopped.has(thread.id) ? { ...thread, stopped: true } : thread));
    });
  }

  thread(id: string): ChatThread | null {
    return this.guard(() => {
      const row = this.db.query("SELECT * FROM chat_threads WHERE id = ?").get(id) as ThreadRow | null;
      if (!row) return null;
      const thread = toThread(row);
      return thread.state === "working" && this.pending(id)?.activity?.asks?.length ? { ...thread, asking: true } : thread.state === "idle" && this.stopped(id).has(id) ? { ...thread, stopped: true } : thread;
    });
  }

  /** 있어야 하는 채팅. 없으면 404다. */
  need(id: string): ChatThread {
    const found = this.thread(id);
    if (!found) throw new RelayError("NOT_FOUND", `채팅을 찾을 수 없습니다: ${id}`, 3, 404);
    return found;
  }

  messages(threadId: string): ChatMessage[] {
    return this.guard(() => (this.db.query("SELECT * FROM chat_messages WHERE thread_id = ? ORDER BY seq").all(threadId) as MessageRow[]).map(toMessage));
  }

  message(id: string): ChatMessage | null {
    return this.guard(() => {
      const row = this.db.query("SELECT * FROM chat_messages WHERE id = ?").get(id) as MessageRow | null;
      return row ? toMessage(row) : null;
    });
  }

  /** 답을 기다리는 중인 봇의 말(채팅마다 많아야 하나). */
  pending(threadId: string): ChatMessage | null {
    return this.guard(() => {
      const row = this.db.query("SELECT * FROM chat_messages WHERE thread_id = ? AND role = 'assistant' AND state = 'working' ORDER BY seq DESC LIMIT 1").get(threadId) as MessageRow | null;
      return row ? toMessage(row) : null;
    });
  }

  createThread(input: NewChatThread): ChatThread {
    return this.guard(() => this.db.transaction(() => {
      const at = this.now();
      const id = `cht_${crypto.randomUUID()}`;
      this.db.query(`INSERT INTO chat_threads (id, adapter_id, target_id, target_name, agent, title, state, preview, message_count, created_at, updated_at, last_message_at, model, effort)
        VALUES (?, ?, ?, ?, ?, ?, 'idle', '', 0, ?, ?, ?, ?, ?)`).run(id, input.adapterId, input.targetId, input.targetName, input.agent ?? null, input.title, at, at, at, input.model ?? null, input.effort ?? null);
      this.bump();
      return this.need(id);
    }).immediate());
  }

  /** 말 하나를 차례 끝에 더하고, 채팅의 미리 보기·마지막 시각·말 수를 맞춘다. */
  addMessage(threadId: string, input: NewChatMessage): ChatMessage {
    return this.guard(() => this.db.transaction(() => {
      this.need(threadId);
      const at = this.now();
      const id = `msg_${crypto.randomUUID()}`;
      const seq = ((this.db.query("SELECT max(seq) AS seq FROM chat_messages WHERE thread_id = ?").get(threadId) as { seq: number | null }).seq ?? 0) + 1;
      const attachments = input.attachments ?? [];
      this.db.query(`INSERT INTO chat_messages (id, thread_id, seq, role, state, text, attachments_json, activity_json, error, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, threadId, seq, input.role, input.state, input.text, JSON.stringify(attachments),
        input.activity ? JSON.stringify(input.activity) : null, input.error ?? null, at, at);
      const preview = chatPreviewOf(input.text, attachments);
      this.db.query(`UPDATE chat_threads SET message_count = message_count + 1, last_message_at = ?, updated_at = ?,
        preview = CASE WHEN ? <> '' THEN ? ELSE preview END WHERE id = ?`).run(at, at, preview, preview, threadId);
      this.bump();
      return toMessage(this.db.query("SELECT * FROM chat_messages WHERE id = ?").get(id) as MessageRow);
    }).immediate());
  }

  /** 봇이 답하는 중에 더한 말을, 기다리는 답 바로 앞에 끼워 넣는다. */
  addMessageBefore(pendingId: string, input: NewChatMessage): ChatMessage {
    return this.guard(() => this.db.transaction(() => {
      const pending = this.message(pendingId);
      if (!pending) throw new RelayError("NOT_FOUND", `메시지를 찾을 수 없습니다: ${pendingId}`, 3, 404);
      const added = this.addMessage(pending.threadId, input);
      // 더한 말은 맨 끝에 붙었다. 빈 자리(끝 + 1)를 거쳐 둘의 차례를 바꾼다.
      const move = (id: string, seq: number) => this.db.query("UPDATE chat_messages SET seq = ? WHERE id = ?").run(seq, id);
      move(added.id, added.seq + 1);
      move(pending.id, added.seq);
      move(added.id, pending.seq);
      return { ...added, seq: pending.seq };
    }).immediate());
  }

  /** 마지막 답을 사람이 멈춘 채팅. threadId를 주면 그 채팅만 본다. */
  private stopped(threadId: string | null = null): Set<string> {
    const rows = this.db.query(`SELECT thread_id FROM chat_messages AS last WHERE role = 'assistant' AND state = 'failed' AND error IN (?1, ?2) AND (?3 IS NULL OR thread_id = ?3)
      AND NOT EXISTS (SELECT 1 FROM chat_messages AS later WHERE later.thread_id = last.thread_id AND later.seq > last.seq)`).all(CHAT_HALTED_TEXT, CHAT_GAVE_UP_TEXT, threadId) as Array<{ thread_id: string }>;
    return new Set(rows.map((row) => row.thread_id));
  }

  /** 화면의 허락을 기다리는 채팅. */
  private asking(): Set<string> {
    const rows = this.db.query("SELECT thread_id, activity_json FROM chat_messages WHERE role = 'assistant' AND state = 'working' AND activity_json LIKE '%\"asks\"%'").all() as Array<{ thread_id: string; activity_json: string }>;
    return new Set(rows.filter((row) => safeJson<ChatActivity | null>(row.activity_json, null)?.asks?.length).map((row) => row.thread_id));
  }

  /**
   * 봇이 이미 일을 시작한 차례를 한 번에 적는다: 사용자 말, 기다리는 답, 「답하는 중」과 봇 쪽 값.
   * 하나씩 적으면 그 사이에 다른 프로세스(웹 서버)가 봇 쪽 값이 없는 「답하는 중」을 보고 끊긴 채팅으로 여길 수 있다.
   */
  beginTurn(threadId: string, text: string, externalRef: Record<string, unknown>): { user: ChatMessage; pending: ChatMessage } {
    return this.guard(() => this.db.transaction(() => {
      const user = this.addMessage(threadId, { role: "user", state: "done", text });
      const pending = this.addMessage(threadId, { role: "assistant", state: "working", text: "" });
      this.updateThread(threadId, { state: "working", error: null, externalRef });
      return { user, pending };
    }).immediate());
  }

  updateMessage(id: string, patch: ChatMessagePatch): ChatMessage {
    return this.guard(() => this.db.transaction(() => {
      const current = this.db.query("SELECT * FROM chat_messages WHERE id = ?").get(id) as MessageRow | null;
      if (!current) throw new RelayError("NOT_FOUND", `메시지를 찾을 수 없습니다: ${id}`, 3, 404);
      const next = {
        state: patch.state ?? current.state,
        text: patch.text ?? current.text,
        activity: patch.activity === undefined ? current.activity_json : patch.activity ? JSON.stringify(patch.activity) : null,
        error: patch.error === undefined ? current.error : patch.error,
      };
      // 바뀐 것이 없으면 저장 번호를 올리지 않는다(기다리는 동안의 확인이 화면을 다시 그리게 하지 않는다).
      if (next.state === current.state && next.text === current.text && next.activity === current.activity_json && next.error === current.error) return toMessage(current);
      const at = this.now();
      this.db.query("UPDATE chat_messages SET state = ?, text = ?, activity_json = ?, error = ?, updated_at = ? WHERE id = ?").run(next.state, next.text, next.activity, next.error, at, id);
      if (next.text !== current.text && next.text.trim()) {
        const preview = chatPreviewOf(next.text, safeJson<ChatAttachment[]>(current.attachments_json, []));
        this.db.query("UPDATE chat_threads SET preview = ?, updated_at = ?, last_message_at = ? WHERE id = ?").run(preview, at, at, current.thread_id);
      }
      this.bump();
      return toMessage(this.db.query("SELECT * FROM chat_messages WHERE id = ?").get(id) as MessageRow);
    }).immediate());
  }

  /** 첫 답을 쓰는 동안에만 자동 제목을 바꾼다. 사용자가 그 사이 바꾼 이름을 덮지 않도록 한 번에 확인하고 쓴다. */
  setInitialTitle(id: string, runId: string, title: string): boolean {
    return this.guard(() => this.db.transaction(() => {
      const thread = this.need(id);
      if (thread.state !== "working" || thread.externalRef?.runId !== runId || thread.title === title) return false;
      const reply = this.db.query("SELECT state FROM chat_messages WHERE thread_id = ? AND role = 'assistant' ORDER BY seq LIMIT 1").get(id) as { state: string } | null;
      if (reply?.state !== "working") return false;
      const first = this.db.query("SELECT * FROM chat_messages WHERE thread_id = ? AND seq = 1").get(id) as MessageRow | null;
      if (first?.role !== "user" || thread.title !== chatTitleOf(toMessage(first))) return false;
      this.updateThread(id, { title });
      return true;
    }).immediate());
  }

  updateThread(id: string, patch: ChatThreadPatch): ChatThread {
    return this.guard(() => this.db.transaction(() => {
      const current = this.db.query("SELECT * FROM chat_threads WHERE id = ?").get(id) as ThreadRow | null;
      if (!current) throw new RelayError("NOT_FOUND", `채팅을 찾을 수 없습니다: ${id}`, 3, 404);
      const next = {
        title: patch.title ?? current.title,
        state: patch.state ?? current.state,
        ref: patch.externalRef === undefined ? current.external_ref_json : patch.externalRef ? JSON.stringify(patch.externalRef) : null,
        error: patch.error === undefined ? current.error : patch.error,
        model: patch.model === undefined ? current.model : patch.model,
        effort: patch.effort === undefined ? current.effort : patch.effort,
      };
      if (next.title === current.title && next.state === current.state && next.ref === current.external_ref_json && next.error === current.error && next.model === current.model && next.effort === current.effort) return toThread(current);
      this.db.query("UPDATE chat_threads SET title = ?, state = ?, external_ref_json = ?, error = ?, model = ?, effort = ?, updated_at = ? WHERE id = ?").run(next.title, next.state, next.ref, next.error, next.model, next.effort, this.now(), id);
      this.bump();
      return this.need(id);
    }).immediate());
  }

  /** 채팅과 그 말을 지운다. 그 채팅의 말에 붙어 있던 첨부를 돌려준다(올린 파일을 치우는 데 쓴다). */
  deleteThread(id: string): { deleted: boolean; attachments: ChatAttachment[] } {
    return this.guard(() => this.db.transaction(() => {
      const rows = this.db.query("SELECT attachments_json FROM chat_messages WHERE thread_id = ?").all(id) as Array<{ attachments_json: string }>;
      const attachments = rows.flatMap((row) => safeJson<ChatAttachment[]>(row.attachments_json, []));
      const deleted = this.db.query("DELETE FROM chat_threads WHERE id = ?").run(id).changes > 0;
      if (deleted) this.bump();
      return { deleted, attachments };
    }).immediate());
  }

  /** 다른 채팅의 말이 이 경로의 첨부를 아직 쓰고 있는가. */
  pathInUse(filePath: string): boolean {
    return this.guard(() => {
      const rows = this.db.query("SELECT attachments_json FROM chat_messages WHERE attachments_json LIKE '%\"path\"%'").all() as Array<{ attachments_json: string }>;
      return rows.some((row) => safeJson<ChatAttachment[]>(row.attachments_json, []).some((item) => item.path === filePath));
    });
  }
}
