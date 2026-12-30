import type { AgentUsageWindow, NativeBotEngine, NativeBotRate } from "@relay/core";
import { ask, CLAUDE_ASK, isRecord, jsonLine, type EngineCli } from "./ask";

/**
 * 이 PC에 로그인한 에이전트의 구독 사용량(5시간·7일 한도를 얼마나 썼는지)을 CLI에게 묻는다.
 * 말을 거는 것이 아니라 계정 정보를 읽는 것이라 토큰을 쓰지 않는다. Grok은 알려 주는 방법이 없다.
 */

/** 읽은 사용량. 한도가 없는 계정(API 키 등)은 windows가 빈다. */
export type UsageRead = { plan?: string; windows: AgentUsageWindow[] };

const WAIT_MS = 20_000;

const ratioOf = (value: unknown, full = 1): number | null => (typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value / full)) : null);
/** 다시 차는 시각(epoch 초). ISO 글이나 epoch 초로 온다. */
const resetOf = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? Math.floor(at / 1000) : undefined;
};
const planOf = (value: unknown): { plan?: string } => (typeof value === "string" && /^[a-z0-9][\w -]{0,31}$/i.test(value) ? { plan: value } : {});
const windowOf = (label: string, ratio: number, reset: unknown, group?: string): AgentUsageWindow => {
  const resetsAt = resetOf(reset);
  return { label, ratio, ...(resetsAt ? { resetsAt } : {}), ...(group ? { group } : {}) };
};

/** 한도 구간의 이름: 300분 → 「5시간」, 10080분 → 「7일」. */
export function windowLabel(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440}일`;
  return minutes % 60 === 0 ? `${minutes / 60}시간` : `${minutes}분`;
}

const usageResponse = (event: Record<string, unknown> | null) =>
  event?.type === "control_response" && isRecord(event.response) && event.response.request_id === "usage" ? event.response : null;

/** Claude Code의 `get_usage` 응답. utilization은 0–100이고, 모델마다 따로 둔 7일 한도는 이름 뒤에 모델이 붙는다. */
export function claudeUsage(event: Record<string, unknown>): UsageRead | null {
  const outer = usageResponse(event);
  if (!outer) return null;
  const body = isRecord(outer.response) ? outer.response : {};
  const windows: AgentUsageWindow[] = [];
  for (const [key, value] of Object.entries(isRecord(body.rate_limits) ? body.rate_limits : {})) {
    const name = /^(five_hour|seven_day)(?:_(opus|sonnet|haiku|fable))?$/.exec(key);
    const ratio = isRecord(value) ? ratioOf(value.utilization, 100) : null;
    if (!name || ratio === null) continue;
    const model = name[2] ? name[2][0]!.toUpperCase() + name[2].slice(1) : undefined;
    windows.push(windowOf(name[1] === "five_hour" ? "5시간" : "7일", ratio, (value as Record<string, unknown>).resets_at, model));
  }
  // 새 CLI는 모델마다 따로 둔 7일 한도를 이름 대신 `limits` 목록으로 알려 준다.
  const limits = isRecord(body.rate_limits) && Array.isArray(body.rate_limits.limits) ? body.rate_limits.limits.filter(isRecord) : [];
  for (const limit of limits) {
    const model = limit.kind === "weekly_scoped" && isRecord(limit.scope) && isRecord(limit.scope.model) ? limit.scope.model.display_name : null;
    const ratio = ratioOf(limit.percent, 100);
    if (typeof model !== "string" || !/^[\w .-]{1,32}$/.test(model) || ratio === null || windows.some((item) => item.group === model)) continue;
    windows.push(windowOf("7일", ratio, limit.resets_at, model));
  }
  // 구독 한도가 있지만 이번 조회에서 받지 못했다. 한도가 없는 API 키 계정과 구분한다.
  if (outer.subtype === "error" || (body.rate_limits_available === true && !windows.length)) return null;
  return { ...planOf(body.subscription_type), windows };
}

/** 실행 중 받은 utilization은 이미 0–1이다. 초기화된 구간은 다시 쓰지 않는다. */
export function claudeRunWindows(rate: NativeBotRate, now: number): AgentUsageWindow[] {
  const windows: AgentUsageWindow[] = [];
  for (const [label, item] of [["5시간", rate.fiveHour], ["7일", rate.sevenDay]] as const) {
    const ratio = ratioOf(item?.utilization);
    if (ratio !== null && (item?.resetsAt === undefined || item.resetsAt * 1000 > now)) windows.push(windowOf(label, ratio, item?.resetsAt));
  }
  return windows;
}

/** Codex의 `account/rateLimits/read` 응답. usedPercent는 0–100이고 구간의 길이는 분으로 온다. */
export function codexUsage(event: Record<string, unknown>): UsageRead | null {
  if (event.id !== "usage") return null;
  const limits = isRecord(event.result) && isRecord(event.result.rateLimits) ? event.result.rateLimits : {};
  const windows: AgentUsageWindow[] = [];
  for (const item of [limits.primary, limits.secondary]) {
    const ratio = isRecord(item) ? ratioOf(item.usedPercent, 100) : null;
    if (!isRecord(item) || ratio === null || typeof item.windowDurationMins !== "number") continue;
    windows.push(windowOf(windowLabel(item.windowDurationMins), ratio, item.resetsAt));
  }
  return { ...planOf(limits.planType), windows };
}

/** `agy usage --json`. 모델 묶음(Gemini, Claude/GPT)마다 한도가 따로고, 남은 몫(0–1)으로 온다. */
export function antigravityUsage(event: Record<string, unknown>): UsageRead | null {
  const data = isRecord(event.command) && isRecord(event.command.data) ? event.command.data : null;
  if (!data || !Array.isArray(data.groups)) return null;
  const windows: AgentUsageWindow[] = [];
  for (const group of data.groups.filter(isRecord)) {
    const name = typeof group.name === "string" ? group.name.replace(/\s+models$/i, "").replace(/\s+and\s+/i, "/").trim() : "";
    const buckets = (Array.isArray(group.buckets) ? group.buckets.filter(isRecord) : []).flatMap((bucket) => {
      const left = ratioOf(bucket.remaining_fraction);
      const label = bucket.window === "5h" ? "5시간" : bucket.window === "weekly" ? "7일" : null;
      return left === null || !label ? [] : [windowOf(label, 1 - left, bucket.reset_time, name || undefined)];
    });
    windows.push(...buckets.sort((a, b) => Number(b.label === "5시간") - Number(a.label === "5시간")));
  }
  return { windows };
}

const lines = (...items: unknown[]) => items.map((item) => `${JSON.stringify(item)}\n`).join("");

export async function readUsage(engine: NativeBotEngine, cli: EngineCli, env?: Record<string, string>): Promise<UsageRead | null> {
  switch (engine) {
    case "claude": {
      const response = await ask(cli, CLAUDE_ASK, {
        // 사용 습관 분석은 이 PC의 대화 기록을 모두 훑어 몇 초에서 제한 시간까지 걸린다. 한도만 묻는다.
        input: lines({ type: "control_request", request_id: "init", request: { subtype: "initialize" } }, { type: "control_request", request_id: "usage", request: { subtype: "get_usage", skip_behaviors: true } }), waitMs: WAIT_MS, env,
        until: (line) => {
          const event = jsonLine(line);
          return usageResponse(event) ? event : null;
        },
      });
      return response && claudeUsage(response);
    }
    case "codex": return ask(cli, ["app-server"], {
      input: lines({ jsonrpc: "2.0", id: "init", method: "initialize", params: { clientInfo: { name: "relay", title: "Relay", version: "1" } } }, { jsonrpc: "2.0", method: "initialized" }, { jsonrpc: "2.0", id: "usage", method: "account/rateLimits/read" }), waitMs: WAIT_MS, env,
      until: (line) => { const event = jsonLine(line); return event ? codexUsage(event) : null; },
    });
    case "antigravity": return ask(cli, ["usage", "--json"], { waitMs: WAIT_MS, env, until: (line) => { const event = jsonLine(line); return event ? antigravityUsage(event) : null; } });
    case "grok": return null;
  }
}
