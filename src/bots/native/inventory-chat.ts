import { randomUUID } from "node:crypto";
import { existsSync, linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chatAnswerError, type ChatAnswerInput } from "@relay/core";
import { askQuestion, APPROVAL_MS } from "./asks";
import { catalog, type Op } from "./inventory";
import { external, type Listing } from "./inventory-external";
import { refuse, type Environment } from "./inventory-scan";
import type { EngineAsk } from "./progress";
import type { BotRun } from "./store";

type Request = { id: string; baseRevision: number; plan?: string; choice?: Listing; delegated: boolean; at: number };
type Review = { request: Request; ask: EngineAsk };
type Result = { status: "applied" | "cancelled" | "expired" | "failed"; change?: unknown; message?: string };
const pending = (dir: string) => path.join(dir, "inventory-request.json");
const reply = (dir: string, id: string) => path.join(dir, "inventory-result-" + id + ".json");
const errorText = (e: unknown) => e instanceof Error ? e.message : "등록을 완료하지 못했습니다.";

// CLI와 실행기는 별도 프로세스다. 요청에는 검증한 공개 출처 또는 고정된 변경안 ID만 넘긴다.
function publish(file: string, value: unknown) {
  const temp = file + "." + randomUUID();
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  try { linkSync(temp, file); } finally { rmSync(temp, { force: true }); }
}

function publicChoice(p: Listing): Listing {
  const { kind, source, version, folder, bin } = p;
  if (/gh[pousr]_|sk-[\w-]{12}/i.test([source, version, folder, bin].join(" "))) refuse("인증 정보 없이 공개 주소만 입력하세요.");
  if (!["skill", "mcp", "cli"].includes(kind) || typeof source !== "string" || source.length > 214 ||
    typeof version !== "string" || !/^[\w.-]{1,80}$/.test(version) || !/^@?[\w.-]+(?:\/[\w.-]+)?$/.test(source) ||
    (folder !== undefined && (kind !== "skill" || typeof folder !== "string" || !/^[\w./-]{0,250}$/.test(folder))) ||
    (bin !== undefined && (kind === "skill" || typeof bin !== "string" || !/^[\w-]{1,40}$/.test(bin)))) refuse("공개 출처와 버전을 확인하세요.");
  return { name: source, kind, source, version, folder, bin };
}

export async function requestInstall(env: Environment, dir: string, run: BotRun,
  input: { baseRevision: number; operations?: Op[]; choice?: Listing }, delegated: boolean, live: () => boolean) {
  if (run.kind !== "chat" || !run.threadId || run.deliveryId || run.scope?.room ||
      (run.bot ?? env.bots.find(b => b.id === run.botId))?.level !== "full")
    refuse("전체 액세스 봇과의 일반 채팅에서 요청하세요.");
  if (!input || !!input.choice === !!input.operations) refuse("operations 또는 choice 한 가지만 입력하세요.");
  const { baseRevision } = input;
  if (!Number.isSafeInteger(baseRevision)) refuse("inventory list에서 확인한 baseRevision을 입력하세요.");
  const choice = input.choice ? publicChoice(input.choice) : undefined;
  const plan = choice ? undefined : catalog(env, db => db.plan(baseRevision, input.operations!, "bot:" + run.botId, undefined, run.id));
  const id = randomUUID(), at = Date.now(), result = reply(dir, id);
  let posted = false;
  try {
    try { publish(pending(dir), { id, baseRevision, choice, plan: plan?.id, at, delegated }); posted = true; }
    catch { refuse("이 차례에서 먼저 요청한 등록을 마친 뒤 다시 시도하세요."); }
    for (;;) {
      if (existsSync(result)) {
        const response: Result = JSON.parse(readFileSync(result, "utf8"));
        if (response.status === "failed") refuse(response.message ?? "등록에 실패했습니다.");
        return response;
      }
      if (!live() || Date.now() - at > APPROVAL_MS + 120_000) refuse("등록 결과를 확인하지 못했습니다. 목록을 다시 확인하세요.");
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  } finally {
    if (posted) rmSync(pending(dir), { force: true });
    rmSync(result, { force: true });
    if (plan) catalog(env, db => db.cancel(plan.id));
  }
}

// 원문 한 문장만 본다. 인용, 조건문, 파일 내용, CLI 옵션 자체는 위임이 아니다.
export function delegation(said: string) {
  const match = /^(?:릴레이\s*)?(?:인벤토리에\s*)?(?:([a-z0-9_@./-]+)(?:을|를)?\s+)?(?:(?:스킬|mcp|cli)(?:을|를)?\s+)?(?:인벤토리에\s*)?(?:알아서|묻지\s*말고|확인\s*없이)\s*(?:설치|등록)\s*해\s*(?:줘|주세요)[.!]*$/i.exec(said.trim());
  return match ? (match[1]?.toLowerCase() ?? "*") : null;
}

export class InventoryChat {
  private open?: Review;
  private handled?: string;
  private closed = false;
  private grant: string | null;
  constructor(private dir: string, private run: string, private bot: string, private environment: () => Environment, said: string) {
    this.grant = delegation(said);
  }
  steer(said: string) { this.grant = delegation(said); }

  poll(asks: EngineAsk[], now: number) {
    const file = pending(this.dir);
    if (this.open) {
      if (now < this.open.ask.expiresAt! && existsSync(file)) return false;
      this.finish(asks, "expired");
      return true;
    }
    if (this.closed || !existsSync(file)) return false;
    let request: Request;
    try { request = JSON.parse(readFileSync(file, "utf8")); } catch { return false; }
    if (!request || typeof request.id !== "string" || !/^[a-f0-9-]{36}$/.test(request.id) || this.handled === request.id) return false;
    this.handled = request.id;
    try {
      const env = this.environment();
      if (env.bots.find(b => b.id === this.bot)?.level !== "full" || !Number.isSafeInteger(request.at) ||
        request.at > now + 1000 || now >= request.at + APPROVAL_MS || !!request.plan === !!request.choice) refuse("등록 권한 또는 요청 시간을 확인하세요.");
      let lines: string[], name: string | undefined;
      if (request.choice) {
        const p = request.choice = publicChoice(request.choice);
        if (catalog(env, db => db.current().revision) !== request.baseRevision) refuse("목록이 바뀌었습니다. 다시 확인하세요.");
        lines = [p.kind + " · " + p.source + "@" + p.version, p.folder || p.bin || "", "봇 배정 없음"];
        name = p.folder?.split("/").at(-1) || p.source.split("/").at(-1);
      } else {
        ({ lines, name } = catalog(env, db => db.chatPlan(request.plan!, this.run, this.bot)));
      }
      const grant = this.grant;
      this.grant = null;
      if (request.delegated === true && name && (grant === "*" || grant === name.toLowerCase())) {
        void this.apply(request, "delegated");
        return false;
      }
      const question = askQuestion({
        header: "Inventory",
        question: [env.device, name ? "인벤토리에 등록할까요?" : "다음 변경을 적용할까요?", ...lines].filter(Boolean).join("\n"),
        options: [{ label: name ? "등록하기" : "적용하기" }, { label: "취소" }], allowOther: false,
      });
      if (!question) refuse("검토 내용이 너무 깁니다. 등록을 나누어 요청하세요.");
      const ask: EngineAsk = { id: "ask_" + randomUUID().replaceAll("-", ""), kind: "question", questions: [question],
        tool: "Inventory", toolUseId: null, input: undefined, at: now, expiresAt: request.at + APPROVAL_MS };
      this.open = { request, ask };
      asks.push(ask);
      return true;
    } catch (e) { this.send(request, { status: "failed", message: errorText(e) }); return false; }
  }
  answer(asks: EngineAsk[], input: ChatAnswerInput, now: number) {
    const ask = this.open?.ask;
    if (!ask || input.ask !== ask.id || chatAnswerError(ask, input, now) || input.kind !== "question") return false;
    this.finish(asks, "answers" in input && input.answers.q1?.optionIds[0] === "o1" ? "apply" : "cancelled");
    return true;
  }
  close() {
    this.closed = true;
    if (this.open) this.finish([], "cancelled");
  }
  private finish(asks: EngineAsk[], action: "apply" | "cancelled" | "expired") {
    const { ask, request } = this.open!;
    this.open = undefined;
    const index = asks.findIndex(a => a.id === ask.id);
    if (index >= 0) asks.splice(index, 1);
    if (action === "apply") void this.apply(request, "chat");
    else this.send(request, { status: action });
  }
  private async apply(request: Request, approval: "chat" | "delegated") {
    try {
      const env = this.environment();
      const active = () => {
        if (this.closed || this.environment().bots.find(b => b.id === this.bot)?.level !== "full") return false;
        try { return JSON.parse(readFileSync(pending(this.dir), "utf8")).id === request.id; }
        catch { return false; }
      };
      if (!active()) refuse("실행이 끝났거나 권한이 바뀌었습니다.");
      const change = request.choice
        ? await external(env, { query: "", choice: request.choice, kind: request.choice.kind, baseRevision: request.baseRevision }, { bot: this.bot, approval, active })
        : catalog(env, db => db.apply(request.plan!, "owner", approval, this.run));
      this.send(request, { status: "applied", change });
    } catch (e) { this.send(request, { status: "failed", message: errorText(e) }); }
  }
  private send(request: Request, result: Result) {
    try { publish(reply(this.dir, request.id), result); } catch { /* 종료된 CLI에는 전달할 수 없다. */ }
  }
}
