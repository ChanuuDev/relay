import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import type { ChatActivity, NativeBot, NativeBotEffort, NativeBotEngine, NativeBotInput, NativeBotLevel, NativeBotRate } from "@relay/core";
import { RelayError, storageError } from "../../errors";

export const BOT_RUN_STATES = ["queued", "running", "done", "failed", "stopped", "interrupted"] as const;
export type BotRunState = (typeof BOT_RUN_STATES)[number];
export type BotRunKind = "chat" | "delivery" | "schedule";

/** 봇의 한 차례. Relay가 띄운 프로세스 하나와 그 결과다. */
export type BotRun = {
  id: string;
  botId: string;
  kind: BotRunKind;
  threadId: string | null;
  deliveryId: string | null;
  /** 에이전트 CLI의 세션 ID. 채팅 하나가 같은 값을 이어 쓴다. */
  sessionId: string;
  /** 이미 있는 세션을 이어 가는 차례인지(`--resume`). */
  resume: boolean;
  state: BotRunState;
  /** 지킴이 프로세스의 PID. */
  pid: number | null;
  limitMs: number;
  queuedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  reply: string | null;
  activity: ChatActivity | null;
  error: string | null;
  turns: number | null;
  costUsd: number | null;
  usage: Record<string, unknown> | null;
  model: string | null;
  cliVersion: string | null;
  rate: NativeBotRate | null;
  /** 첫 줄(init)이 알려 준 로그인 종류. none이 아니면 API 요금으로 나간다. */
  apiKeySource: string | null;
};

export type NewBotRun = {
  botId: string; kind?: BotRunKind; threadId?: string | null; deliveryId?: string | null;
  sessionId: string; resume: boolean; limitMs: number;
};

export type BotRunPatch = Partial<Pick<BotRun,
  "state" | "pid" | "startedAt" | "endedAt" | "reply" | "activity" | "error" | "turns" | "costUsd" | "usage" | "model" | "cliVersion" | "rate" | "apiKeySource" | "sessionId" | "resume"
>>;

type BotRow = {
  id: string; name: string; description: string; engine: string; model: string; effort: string; level: NativeBotLevel;
  project_paths_json: string; allowed_tools_json: string; budget_usd: number | null; enabled: number; created_at: number; updated_at: number;
};

type RunRow = {
  id: string; bot_id: string; kind: BotRunKind; thread_id: string | null; delivery_id: string | null; session_id: string; resume: number;
  state: BotRunState; pid: number | null; limit_ms: number; queued_at: number; started_at: number | null; ended_at: number | null;
  reply: string | null; activity_json: string | null; error: string | null; turns: number | null; cost_usd: number | null;
  usage_json: string | null; model: string | null; cli_version: string | null; api_key_source: string | null; rate_json: string | null;
};

const safeJson = <T,>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
};

const strings = (raw: string): string[] => {
  const parsed = safeJson<unknown>(raw, []);
  return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
};

const toBot = (row: BotRow): NativeBot => ({
  id: row.id, name: row.name, description: row.description, engine: row.engine as NativeBotEngine,
  model: row.model || null, effort: (row.effort || null) as NativeBotEffort | null, level: row.level,
  projectPaths: strings(row.project_paths_json), allowedTools: strings(row.allowed_tools_json),
  budgetUsd: row.budget_usd, enabled: row.enabled === 1, createdAt: row.created_at, updatedAt: row.updated_at,
});

const toRun = (row: RunRow): BotRun => {
  return {
    id: row.id, botId: row.bot_id, kind: row.kind, threadId: row.thread_id, deliveryId: row.delivery_id, sessionId: row.session_id,
    resume: row.resume === 1, state: row.state, pid: row.pid, limitMs: row.limit_ms, queuedAt: row.queued_at, startedAt: row.started_at,
    endedAt: row.ended_at, reply: row.reply, activity: safeJson<ChatActivity | null>(row.activity_json, null), error: row.error,
    turns: row.turns, costUsd: row.cost_usd, usage: safeJson<Record<string, unknown> | null>(row.usage_json, null), model: row.model,
    cliVersion: row.cli_version, rate: safeJson<NativeBotRate | null>(row.rate_json, null), apiKeySource: row.api_key_source,
  };
};

/** 봇 ID는 집 폴더 이름과 명령 인자로 쓰이므로 이 꼴만 받는다. */
export const NATIVE_BOT_ID = /^bot_[a-f0-9]{12}$/;
export const BOT_RUN_ID = /^run_[a-f0-9]{32}$/;

const LIVE: readonly BotRunState[] = ["queued", "running"];

/** Relay 내장 봇과 그 실행을 이 PC의 SQLite에 둔다. */
export class NativeBotStore {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  private guard<T>(run: () => T): T {
    try { return run(); } catch (error) { if (error instanceof RelayError) throw error; throw storageError(error); }
  }

  bots(): NativeBot[] {
    return this.guard(() => (this.db.query("SELECT * FROM native_bots ORDER BY created_at, id").all() as BotRow[]).map(toBot));
  }

  bot(id: string): NativeBot | null {
    return this.guard(() => {
      const row = this.db.query("SELECT * FROM native_bots WHERE id = ?").get(id) as BotRow | null;
      return row ? toBot(row) : null;
    });
  }

  /** ID나 이름으로 찾는다(CLI). 이름이 여럿과 겹치면 null이다. */
  find(idOrName: string): NativeBot | null {
    const byId = this.bot(idOrName);
    if (byId) return byId;
    const named = this.bots().filter(bot => bot.name === idOrName);
    return named.length === 1 ? named[0]! : null;
  }

  create(input: NativeBotInput): NativeBot {
    return this.guard(() => {
      const id = `bot_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      const at = this.now();
      this.db.query(`INSERT INTO native_bots (id, name, description, engine, model, effort, level, project_paths_json, allowed_tools_json, budget_usd, enabled, created_at, updated_at)
        VALUES (?, ?, ?, 'claude', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, input.name, input.description, input.model ?? "", input.effort ?? "", input.level,
          JSON.stringify(input.projectPaths), JSON.stringify(input.allowedTools), input.budgetUsd, input.enabled ? 1 : 0, at, at);
      return this.bot(id)!;
    });
  }

  update(id: string, patch: Partial<NativeBotInput>): NativeBot | null {
    return this.guard(() => {
      const current = this.bot(id);
      if (!current) return null;
      const next = { ...current, ...patch };
      this.db.query(`UPDATE native_bots SET name = ?, description = ?, model = ?, effort = ?, level = ?, project_paths_json = ?,
        allowed_tools_json = ?, budget_usd = ?, enabled = ?, updated_at = ? WHERE id = ?`)
        .run(next.name, next.description, next.model ?? "", next.effort ?? "", next.level, JSON.stringify(next.projectPaths),
          JSON.stringify(next.allowedTools), next.budgetUsd, next.enabled ? 1 : 0, this.now(), id);
      return this.bot(id);
    });
  }

  /** 봇과 그 실행 기록을 지운다. */
  remove(id: string): boolean {
    return this.guard(() => this.db.query("DELETE FROM native_bots WHERE id = ?").run(id).changes > 0);
  }

  createRun(input: NewBotRun): BotRun {
    return this.guard(() => {
      const id = `run_${randomUUID().replaceAll("-", "")}`;
      this.db.query(`INSERT INTO bot_runs (id, bot_id, kind, thread_id, delivery_id, session_id, resume, state, limit_ms, queued_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`)
        .run(id, input.botId, input.kind ?? "chat", input.threadId ?? null, input.deliveryId ?? null, input.sessionId, input.resume ? 1 : 0, input.limitMs, this.now());
      return this.run(id)!;
    });
  }

  run(id: string): BotRun | null {
    return this.guard(() => {
      const row = this.db.query("SELECT * FROM bot_runs WHERE id = ?").get(id) as RunRow | null;
      return row ? toRun(row) : null;
    });
  }

  updateRun(id: string, patch: BotRunPatch): BotRun | null {
    return this.guard(() => {
      const current = this.run(id);
      if (!current) return null;
      const next = { ...current, ...patch };
      this.db.query(`UPDATE bot_runs SET session_id = ?, resume = ?, state = ?, pid = ?, started_at = ?, ended_at = ?, reply = ?, activity_json = ?,
        error = ?, turns = ?, cost_usd = ?, usage_json = ?, model = ?, cli_version = ?, api_key_source = ?, rate_json = ? WHERE id = ?`)
        .run(next.sessionId, next.resume ? 1 : 0, next.state, next.pid, next.startedAt, next.endedAt, next.reply,
          next.activity ? JSON.stringify(next.activity) : null, next.error, next.turns, next.costUsd,
          next.usage ? JSON.stringify(next.usage) : null, next.model, next.cliVersion, next.apiKeySource,
          next.rate ? JSON.stringify(next.rate) : null, id);
      return this.run(id);
    });
  }

  /**
   * 줄 선 실행을 「도는 중」으로 잡는다. 여러 프로세스(서버와 CLI)가 같은 줄을 볼 수 있으므로,
   * 아직 줄 서 있을 때만 바꾸고 바꾼 쪽만 true를 받는다. true를 받은 쪽이 프로세스를 띄운다.
   */
  claimRun(id: string, at: number): boolean {
    return this.guard(() => this.db.query("UPDATE bot_runs SET state = 'running', started_at = ? WHERE id = ? AND state = 'queued'").run(at, id).changes > 0);
  }

  /** 아직 끝나지 않은 실행을 줄 선 순서대로. */
  liveRuns(): BotRun[] {
    return this.guard(() => (this.db.query("SELECT * FROM bot_runs WHERE state IN ('queued', 'running') ORDER BY queued_at, id").all() as RunRow[]).map(toRun));
  }

  /** 봇마다 끝나지 않은 실행 수(봇 목록의 「도는 중」). */
  liveCounts(): Map<string, number> {
    return this.guard(() => new Map((this.db.query("SELECT bot_id, count(*) AS n FROM bot_runs WHERE state IN ('queued', 'running') GROUP BY bot_id").all() as { bot_id: string; n: number }[])
      .map(row => [row.bot_id, row.n])));
  }

  /** 그 채팅의 가장 최근 실행. */
  latestForThread(threadId: string): BotRun | null {
    return this.guard(() => {
      const row = this.db.query("SELECT * FROM bot_runs WHERE thread_id = ? ORDER BY queued_at DESC, id DESC LIMIT 1").get(threadId) as RunRow | null;
      return row ? toRun(row) : null;
    });
  }

  runsForThread(threadId: string): BotRun[] {
    return this.guard(() => (this.db.query("SELECT * FROM bot_runs WHERE thread_id = ? ORDER BY queued_at, id").all(threadId) as RunRow[]).map(toRun));
  }

  /** 한도와 로그인 종류를 알려 준 가장 최근 실행(봇 설정 화면). */
  latestWithRate(): BotRun | null {
    return this.guard(() => {
      const row = this.db.query("SELECT * FROM bot_runs WHERE rate_json IS NOT NULL OR api_key_source IS NOT NULL ORDER BY queued_at DESC, id DESC LIMIT 1").get() as RunRow | null;
      return row ? toRun(row) : null;
    });
  }

  isLive(run: BotRun | null): boolean {
    return Boolean(run && LIVE.includes(run.state));
  }
}
