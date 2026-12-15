import type { BotEngineBinding, ChatDetailResponse, ExecutionClaim, ExecutionEvent, ExecutionPlan, ExecutionReceipt, NativeBotEngine } from "@relay/core";
import { expect } from "vitest";
import type { TestApp } from "./helpers.js";

/** 봇이 있는 PC 노릇을 하는 시험 도구. 실행 API만 쓰며, 무엇이 건네졌는지(plan)를 그대로 돌려준다. */
export const hex = (text: string) => Array.from(text).map((char) => char.charCodeAt(0).toString(16).padStart(2, "0")).join("").padEnd(32, "0").slice(0, 32);
export const ACCOUNT = { claude: hex("acct-claude"), codex: hex("acct-codex"), grok: hex("acct-grok"), antigravity: null } as const;
const OTHER = ["claude", "codex", "grok", "antigravity"] as const;

export const binding = (engine: NativeBotEngine, extra: Partial<BotEngineBinding> = {}): BotEngineBinding => ({
  engine, available: true, live: engine === "claude", canAsk: engine === "claude", accountStatus: ACCOUNT[engine] ? "ready" : "unknown", accountScope: ACCOUNT[engine], policyDigest: hex(`policy-${engine}`), workspaceScope: hex(`space-${engine}`),
  notes: engine === "claude" ? [] : [`${engine} 권한이 달라집니다.`], ...extra,
});
export const BOT = "bot_aaaaaaaaaaaa";

export class FakePc {
  deviceId = "";
  constructor(readonly t: TestApp, readonly name = "pc") {}

  async connect(engines: BotEngineBinding[] = OTHER.map((engine) => binding(engine))) {
    const registered = await this.t.post("/api/v1/devices/register", { name: this.name, platform: "win32" });
    this.deviceId = registered.body.device?.id ?? registered.body.id;
    expect(this.deviceId, JSON.stringify(registered.body)).toBeTruthy();
    await this.register(engines);
    return this;
  }

  post(path: string, body: unknown) { return this.t.post(path, body).set("x-relay-device", this.deviceId); }
  async register(engines: BotEngineBinding[], bot: Record<string, unknown> = {}, schedules: unknown[] = []) {
    const response = await this.post("/api/v1/execution/register", { bots: [{ id: BOT, name: "도우미", description: "", engine: "claude", model: null, effort: null, level: "work", ask: false, enabled: true, engines, projects: [], ...bot }], schedules });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  }

  /** 봇 여럿을 한꺼번에 알린다(스페이스 시험). 알리지 않은 봇은 이 PC에서 사라진 것으로 친다. */
  async registerBots(bots: { id: string; name: string; engine?: NativeBotEngine; enabled?: boolean; engines?: BotEngineBinding[] }[]) {
    const response = await this.post("/api/v1/execution/register", { bots: bots.map((bot) => ({
      id: bot.id, name: bot.name, description: "", engine: bot.engine ?? "claude", model: null, effort: null, level: "work", ask: false, enabled: bot.enabled ?? true, engines: bot.engines ?? OTHER.map((engine) => binding(engine)), projects: [],
    })), schedules: [] });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  }

  get(path: string) { return this.t.get(path).set("x-relay-device", this.deviceId); }

  async start(text: string, extra: Record<string, unknown> = {}): Promise<ChatDetailResponse> {
    const response = await this.post("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${BOT}` }, text, ...extra });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body;
  }

  async claim(waitMs = 0): Promise<ExecutionClaim> { const response = await this.post("/api/v1/execution/claim", { waitMs }); expect(response.status, JSON.stringify(response.body)).toBe(200); return response.body; }
  async plan(): Promise<ExecutionPlan> { const { plan } = await this.claim(); expect(plan).toBeTruthy(); return plan!; }
  ref = (plan: ExecutionPlan) => ({ threadId: plan.threadId, turnId: plan.turnId, runId: plan.runId, generation: plan.generation });
  async go(plan: ExecutionPlan): Promise<boolean> { return (await this.post("/api/v1/execution/start", this.ref(plan))).body.go; }
  report(plan: ExecutionPlan, seq: number, event: ExecutionEvent) { return this.post("/api/v1/execution/events", { ...this.ref(plan), seq, event }); }
  async event(plan: ExecutionPlan, seq: number, event: ExecutionEvent): Promise<ExecutionReceipt> {
    const response = await this.report(plan, seq, event);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response.body;
  }

  session = (plan: ExecutionPlan) => plan.session && { key: plan.session.key, accountScope: plan.accountScope, workspaceScope: plan.workspaceScope!, verified: true };
  accepted = (plan: ExecutionPlan): ExecutionEvent => ({ kind: "accepted", model: `${plan.engine}-model`, session: this.session(plan) });
  settled = (plan: ExecutionPlan, text: string, extra: Partial<Extract<ExecutionEvent, { kind: "settled" }>> = {}): ExecutionEvent => ({
    kind: "settled", state: "done", accepted: true, text, activity: { tools: 1, notes: [], errors: [], steps: [{ kind: "tool", name: "Read", state: "done" }] }, error: null, model: `${plan.engine}-model`, session: this.session(plan),
    attempt: 1, turns: 1, costUsd: null, usage: null, cliVersion: null, apiKeySource: null, rate: null, ...extra,
  });

  /** 기다리는 차례 하나를 처음부터 끝까지 돌린다. */
  async run(text: string): Promise<ExecutionPlan> {
    const plan = await this.plan();
    expect(await this.go(plan)).toBe(true);
    await this.event(plan, 1, this.accepted(plan));
    await this.event(plan, 2, this.settled(plan, text));
    return plan;
  }
}
