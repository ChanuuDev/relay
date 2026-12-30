import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { botScheduleTitle, nextBotScheduleTime, type BotSchedule, type BotScheduleInput, type BotScheduleRule, type ChatActivity, type NativeBot, type NativeBotEffort, type NativeBotEngine, type NativeBotInput, type NativeBotLevel, type NativeBotRate } from "@relay/core";
import { RelayError, storageError } from "../../errors";

export const BOT_RUN_STATES = ["queued", "running", "done", "failed", "stopped", "interrupted"] as const;
export type BotRunState = (typeof BOT_RUN_STATES)[number];
export type BotRunKind = "chat" | "delivery" | "schedule";

/** 봇의 한 차례. Relay가 띄운 프로세스 하나와 그 결과다. */
/** 이 차례가 어디서 도는지. `relay self memory`가 어느 프로젝트와 대화방의 기억을 볼지 이것으로 정한다. workDir은 스페이스의 작업 디렉토리다. */
export type BotRunScope = { memory: boolean; workDir: string | null; space: { id: string; name: string } | null; room: { id: string; name: string; agendaId?: string | null } | null };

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
  /** 이 차례에만 쓰는 봇 설정의 사본(에이전트·권한 포함). 없으면 봇의 지금 설정을 따른다(SQLite 저장소의 실행). */
  bot?: NativeBot;
  /** 이 차례의 자리. 저장소가 맡긴 차례에만 있다(SQLite 저장소의 실행에는 없다). */
  scope?: BotRunScope;
  /** 에이전트가 이번 말을 처리하기 시작했다. SQLite 저장소는 따로 적지 않고, 받아들인 차례에만 남는 지침 요약(activity.guide)으로 안다. */
  accepted?: boolean;
};

export type NewBotRun = {
  /** 저장소가 정해 준 실행 ID. 없으면 새로 만든다. */
  id?: string;
  bot?: NativeBot;
  scope?: BotRunScope;
  botId: string; kind?: BotRunKind; threadId?: string | null; deliveryId?: string | null;
  sessionId: string; resume: boolean; limitMs: number;
};

export type BotRunPatch = Partial<Pick<BotRun,
  "state" | "pid" | "startedAt" | "endedAt" | "reply" | "activity" | "error" | "turns" | "costUsd" | "usage" | "model" | "cliVersion" | "rate" | "apiKeySource" | "sessionId" | "resume" | "accepted"
>>;

type BotRow = {
  id: string; name: string; description: string; engine: string; model: string; effort: string; level: NativeBotLevel;
  project_paths_json: string; allowed_tools_json: string; mcp_json: string; ask: number; enabled: number; created_at: number; updated_at: number;
};

type RunRow = {
  id: string; bot_id: string; kind: BotRunKind; thread_id: string | null; delivery_id: string | null; session_id: string; resume: number;
  state: BotRunState; pid: number | null; limit_ms: number; queued_at: number; started_at: number | null; ended_at: number | null;
  reply: string | null; activity_json: string | null; error: string | null; turns: number | null; cost_usd: number | null;
  usage_json: string | null; model: string | null; cli_version: string | null; api_key_source: string | null; rate_json: string | null;
};

type ScheduleRow = {
  id: string; bot_id: string; title: string; text: string; rule_json: string; keep: number; thread_id: string | null; enabled: number;
  next_at: number | null; last_at: number | null; last_error: string | null; created_at: number; updated_at: number;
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
  mcp: row.mcp_json, ask: row.ask === 1, enabled: row.enabled === 1, createdAt: row.created_at, updatedAt: row.updated_at,
});

const toRun = (row: RunRow): BotRun => {
  const activity = safeJson<ChatActivity | null>(row.activity_json, null);
  return {
    id: row.id, botId: row.bot_id, kind: row.kind, threadId: row.thread_id, deliveryId: row.delivery_id, sessionId: row.session_id,
    resume: row.resume === 1, state: row.state, pid: row.pid, limitMs: row.limit_ms, queuedAt: row.queued_at, startedAt: row.started_at,
    endedAt: row.ended_at, reply: row.reply, activity, error: row.error,
    turns: row.turns, costUsd: row.cost_usd, usage: safeJson<Record<string, unknown> | null>(row.usage_json, null), model: row.model,
    cliVersion: row.cli_version, rate: safeJson<NativeBotRate | null>(row.rate_json, null), apiKeySource: row.api_key_source,
    ...(activity?.guide ? { accepted: true } : {}),
  };
};

const toSchedule = (row: ScheduleRow): BotSchedule => ({
  id: row.id, botId: row.bot_id, title: row.title, text: row.text, rule: safeJson<BotScheduleRule>(row.rule_json, { kind: "once", at: 0 }), keep: row.keep === 1,
  threadId: row.thread_id, enabled: row.enabled === 1, nextAt: row.next_at, lastAt: row.last_at, lastError: row.last_error, createdAt: row.created_at, updatedAt: row.updated_at,
});

/** 봇 ID는 집 폴더 이름과 명령 인자로 쓰이므로 이 꼴만 받는다. */
export const NATIVE_BOT_ID = /^bot_[a-f0-9]{12}$/;
export const BOT_RUN_ID = /^run_[a-f0-9]{32}$/;

const LIVE: readonly BotRunState[] = ["queued", "running"];
export const isLiveRun = (run: Pick<BotRun, "state"> | null): boolean => Boolean(run && LIVE.includes(run.state));
export const newBotId = () => `bot_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
export const newBotRunId = () => `run_${randomUUID().replaceAll("-", "")}`;
export const newBotScheduleId = () => `sch_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

/** 예약이 다음에 돌 시각. 이미 지난 시각이면 거절한다. 때가 아니라 일을 기다리는 예약에는 시각이 없다. */
export function scheduleTime(rule: BotScheduleRule, enabled: boolean, at: number): number | null {
  if (!enabled || rule.kind === "event") return null;
  const next = nextBotScheduleTime(rule, at);
  if (next === null) throw new RelayError("INVALID_ARGUMENT", "이미 지난 시각입니다. 앞으로의 시각을 정해 주세요.");
  return next;
}

/** 대화방의 일을 기다리는 규칙인지. 대화방은 채팅 저장소에만 있다. */
const needsRooms = (input: Partial<BotScheduleInput>) => Boolean(input.room) || (input.rule?.kind === "event" && input.rule.on.type === "agenda");
const noRooms = () => new RelayError("INVALID_ARGUMENT", "대화방 예약은 채팅을 서버 저장소에 두는 PC에서만 씁니다. 이 PC의 저장소에는 대화방이 없습니다.");

/** 고친 예약. 언제 돌지나 켜고 끄는 것이 바뀌면 다음 시각을 새로 센다. */
export function changedSchedule(current: BotSchedule, patch: Partial<BotScheduleInput>, at: number): BotSchedule {
  const next = { ...current, ...patch };
  const moved = next.enabled !== current.enabled || JSON.stringify(next.rule) !== JSON.stringify(current.rule);
  // 대화방 예약을 다시 저장한 것은 방의 지금 위치에서 돌려도 된다고 확인한 것이다.
  const confirmed = patch.room !== undefined;
  return { ...next, title: next.title || botScheduleTitle(next.text), nextAt: moved ? scheduleTime(next.rule, next.enabled, at) : current.nextAt, lastError: moved || confirmed ? null : current.lastError, updatedAt: at };
}

/** 봇·실행·예약을 두는 곳. SQLite(`NativeBotStore`)와, PostgreSQL에 채팅을 두는 PC의 로컬 파일(`DeviceBotStore`)이 있다. */
export type BotStorage = Pick<NativeBotStore, keyof NativeBotStore>;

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
      const id = newBotId();
      const at = this.now();
      this.db.query(`INSERT INTO native_bots (id, name, description, engine, model, effort, level, project_paths_json, allowed_tools_json, mcp_json, ask, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, input.name, input.description, input.engine, input.model ?? "", input.effort ?? "", input.level,
          JSON.stringify(input.projectPaths), JSON.stringify(input.allowedTools), input.mcp, input.ask ? 1 : 0, input.enabled ? 1 : 0, at, at);
      return this.bot(id)!;
    });
  }

  update(id: string, patch: Partial<NativeBotInput>, expectedUpdatedAt?: number): NativeBot | null {
    return this.guard(() => {
      const current = this.bot(id);
      if (!current) return null;
      const next = { ...current, ...patch };
      // 같은 밀리초에 두 번 저장해도 앞선 편집 화면에서 두 번째 값을 덮을 수 없게 한다.
      const result = this.db.query(`UPDATE native_bots SET name = ?, description = ?, engine = ?, model = ?, effort = ?, level = ?, project_paths_json = ?,
        allowed_tools_json = ?, mcp_json = ?, ask = ?, enabled = ?, updated_at = ? WHERE id = ? AND updated_at = ?`)
        .run(next.name, next.description, next.engine, next.model ?? "", next.effort ?? "", next.level, JSON.stringify(next.projectPaths),
          JSON.stringify(next.allowedTools), next.mcp, next.ask ? 1 : 0, next.enabled ? 1 : 0, Math.max(this.now(), current.updatedAt + 1), id, expectedUpdatedAt ?? current.updatedAt);
      if (!result.changes) throw new RelayError("CONFLICT", "다른 화면에서 설정이 바뀌었습니다. 최신 설정을 확인해 주세요.", 2, 409);
      return this.bot(id);
    });
  }

  /** 봇과 그 실행 기록을 지운다. */
  remove(id: string): boolean {
    return this.guard(() => this.db.query("DELETE FROM native_bots WHERE id = ?").run(id).changes > 0);
  }

  createRun(input: NewBotRun): BotRun {
    return this.guard(() => {
      const id = input.id ?? newBotRunId();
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
    return this.guard(() => (this.db.query("SELECT * FROM bot_runs WHERE state IN ('queued', 'running') ORDER BY queued_at, rowid").all() as RunRow[]).map(toRun));
  }

  /** 봇마다 끝나지 않은 실행 수(봇 목록의 「도는 중」). */
  liveCounts(): Map<string, number> {
    return this.guard(() => new Map((this.db.query("SELECT bot_id, count(*) AS n FROM bot_runs WHERE state IN ('queued', 'running') GROUP BY bot_id").all() as { bot_id: string; n: number }[])
      .map(row => [row.bot_id, row.n])));
  }

  /** 그 채팅의 가장 최근 실행. */
  latestForThread(threadId: string): BotRun | null {
    return this.guard(() => {
      const row = this.db.query("SELECT * FROM bot_runs WHERE thread_id = ? ORDER BY queued_at DESC, rowid DESC LIMIT 1").get(threadId) as RunRow | null;
      return row ? toRun(row) : null;
    });
  }

  runsForThread(threadId: string): BotRun[] {
    return this.guard(() => (this.db.query("SELECT * FROM bot_runs WHERE thread_id = ? ORDER BY queued_at, rowid").all(threadId) as RunRow[]).map(toRun));
  }

  /** 한도와 로그인 종류를 알려 준 가장 최근 실행(봇 설정 화면). */
  latestWithRate(): BotRun | null {
    return this.guard(() => {
      const row = this.db.query("SELECT * FROM bot_runs WHERE rate_json IS NOT NULL OR api_key_source IS NOT NULL ORDER BY queued_at DESC, rowid DESC LIMIT 1").get() as RunRow | null;
      return row ? toRun(row) : null;
    });
  }

  /** 한도를 알려 준 최근 실행들. 늦게 시작한 것부터다. */
  ratedRuns(): BotRun[] {
    return this.guard(() => (this.db.query("SELECT * FROM bot_runs WHERE rate_json IS NOT NULL ORDER BY queued_at DESC, rowid DESC LIMIT 20").all() as RunRow[]).map(toRun));
  }

  /** 그 모델이 앞서 알려 준 컨텍스트 윈도우의 크기. 모르면 null이다. */
  contextWindow(model: string): number | null {
    return this.guard(() => {
      const rows = this.db.query(`SELECT activity_json FROM bot_runs WHERE model = ? AND activity_json LIKE '%"window":%' ORDER BY queued_at DESC, rowid DESC LIMIT 5`).all(model) as { activity_json: string }[];
      for (const row of rows) { const window = safeJson<ChatActivity | null>(row.activity_json, null)?.context?.window; if (window) return window; }
      return null;
    });
  }

  // ── 예약 ──

  /** 예약 목록을 만든 차례로. 봇을 주면 그 봇의 것만. */
  schedules(botId?: string): BotSchedule[] {
    return this.guard(() => (botId === undefined
      ? this.db.query("SELECT * FROM bot_schedules ORDER BY created_at, id").all()
      : this.db.query("SELECT * FROM bot_schedules WHERE bot_id = ? ORDER BY created_at, id").all(botId)).map((row) => toSchedule(row as ScheduleRow)));
  }

  schedule(id: string): BotSchedule | null {
    return this.guard(() => {
      const row = this.db.query("SELECT * FROM bot_schedules WHERE id = ?").get(id) as ScheduleRow | null;
      return row ? toSchedule(row) : null;
    });
  }

  createSchedule(botId: string, input: BotScheduleInput): BotSchedule {
    return this.guard(() => {
      if (needsRooms(input)) throw noRooms();
      const id = newBotScheduleId();
      const at = this.now();
      this.db.query(`INSERT INTO bot_schedules (id, bot_id, title, text, rule_json, keep, enabled, next_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, botId, input.title, input.text, JSON.stringify(input.rule), input.keep ? 1 : 0, input.enabled ? 1 : 0, scheduleTime(input.rule, input.enabled, at), at, at);
      return this.schedule(id)!;
    });
  }

  updateSchedule(id: string, patch: Partial<BotScheduleInput>): BotSchedule | null {
    return this.guard(() => {
      const current = this.schedule(id);
      if (!current) return null;
      if (needsRooms(patch)) throw noRooms();
      const next = changedSchedule(current, patch, this.now());
      this.db.query("UPDATE bot_schedules SET title = ?, text = ?, rule_json = ?, keep = ?, enabled = ?, next_at = ?, last_error = ?, updated_at = ? WHERE id = ?")
        .run(next.title, next.text, JSON.stringify(next.rule), next.keep ? 1 : 0, next.enabled ? 1 : 0, next.nextAt, next.lastError, next.updatedAt, id);
      return this.schedule(id);
    });
  }

  removeSchedule(id: string): boolean {
    return this.guard(() => this.db.query("DELETE FROM bot_schedules WHERE id = ?").run(id).changes > 0);
  }

  /** 돌 때가 된 예약을 이른 차례로. */
  dueSchedules(at: number): BotSchedule[] {
    return this.guard(() => (this.db.query("SELECT * FROM bot_schedules WHERE enabled = 1 AND next_at IS NOT NULL AND next_at <= ? ORDER BY next_at, id").all(at) as ScheduleRow[]).map(toSchedule));
  }

  /**
   * 돌 때가 된 예약을 잡고 다음 시각으로 넘긴다. 그 사이 다른 프로세스가 잡았거나 사용자가 고쳤으면 false다.
   * 꺼져 있던 동안 여러 번 지났어도 한 번만 돈다. 더 돌지 않는 예약(한 번)은 여기서 꺼진다.
   */
  claimSchedule(schedule: BotSchedule, at: number): boolean {
    return this.guard(() => {
      if (schedule.nextAt === null) return false;
      const next = nextBotScheduleTime(schedule.rule, at, schedule.nextAt);
      return this.db.query("UPDATE bot_schedules SET next_at = ?, enabled = ?, last_at = ?, last_error = NULL WHERE id = ? AND enabled = 1 AND next_at = ?")
        .run(next, next === null ? 0 : 1, at, schedule.id, schedule.nextAt).changes > 0;
    });
  }

  /** 예약이 돈 결과를 적는다: 답이 쌓이는 채팅과, 시작하지 못했으면 그 까닭. */
  noteSchedule(id: string, patch: { threadId?: string | null; lastAt?: number; lastError?: string | null }): BotSchedule | null {
    return this.guard(() => {
      const current = this.schedule(id);
      if (!current) return null;
      const next = { ...current, ...patch };
      this.db.query("UPDATE bot_schedules SET thread_id = ?, last_at = ?, last_error = ? WHERE id = ?").run(next.threadId, next.lastAt, next.lastError, id);
      return this.schedule(id);
    });
  }

  isLive(run: BotRun | null): boolean {
    return isLiveRun(run);
  }
}
