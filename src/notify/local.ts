import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  NOTIFY_TTL_MS, notifyName, notifyStageOf, notifyTag, notifyText, notifyWanted, scheduleOccurrence, turnOccurrence,
  type NotifyConfigResponse, type NotifyEndpoint, type NotifyEndpointInput, type NotifyEndpointKind, type NotifyEndpointResponse, type NotifyFeedResponse, type NotifyKind, type NotifyNotice, type NotifyPrefs, type NotifyStage,
  type NotifyTargetResponse,
} from "@relay/core";
import { RelayError } from "../errors";
import type { NotifyBackend } from "./api";

/*
 * 채팅을 이 PC의 relay.db에 두는 설정(로컬 전용)의 작업 상태 알림. 받는 곳은 이 PC의 Windows 앱 하나뿐이고 휴대폰으로는 보내지 못한다.
 * 채팅 저장소(PostgreSQL)를 쓰는 설정에서는 저장소가 같은 일을 한다(server/src/notify). 규칙은 같다: 회차·단계마다 한 번만 남긴다.
 * 기록은 저장소 폴더의 notify.json 한 파일에 둔다. 쓰는 것은 Relay 서버 프로세스 하나뿐이다.
 */

type Stored = {
  id: string; occurrence: string; stage: NotifyStage; kind: NotifyKind; name: string; threadId: string | null; runId: string | null; scheduleId: string | null; botId: string | null;
  plannedAt: number | null; at: number; state: "pending" | "sent" | "cancelled" | "skipped" | "expired";
};
type Receiver = { label: string; timeZone: string; prefs: NotifyPrefs; createdAt: number; updatedAt: number };
type Shape = { version: 1; endpoint: Receiver | null; runs: Record<string, { scheduleId: string; plannedAt: number; title: string }>; events: Stored[] };

type Run = { id: string; kind: string; botId: string; threadId: string | null; state: string; accepted?: boolean };

const KEEP = 300;
const INSTALL = "this-pc-app";
const empty = (): Shape => ({ version: 1, endpoint: null, runs: {}, events: [] });

export type LocalNotifyOptions = {
  /** 작업명으로 쓸 채팅 제목. */
  title?: (threadId: string) => string | null;
  now?: () => number;
};

export class LocalNotify implements NotifyBackend {
  private readonly waiting = new Set<() => void>();
  private cache: Shape | null = null;

  constructor(private readonly file: string, private readonly options: LocalNotifyOptions = {}) {}

  private now() { return (this.options.now ?? Date.now)(); }

  private load(): Shape {
    if (this.cache) return this.cache;
    let shape = empty();
    try {
      if (existsSync(this.file)) {
        const found = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Shape>;
        if (found?.version === 1) shape = { version: 1, endpoint: found.endpoint ?? null, runs: found.runs ?? {}, events: Array.isArray(found.events) ? found.events : [] };
      }
    } catch { /* 읽지 못하면 빈 기록에서 다시 시작한다. 알림만 잃고 작업의 결과는 채팅에 그대로 있다. */ }
    return (this.cache = shape);
  }

  private save(shape: Shape) {
    shape.events = shape.events.slice(-KEEP);
    this.cache = shape;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(shape), "utf8");
      renameSync(temp, this.file);
    } catch { /* 적지 못해도 이번 실행의 기억으로 이어 간다. */ }
  }

  private record(input: Omit<Stored, "id" | "stage" | "state" | "at" | "name"> & { name: string }): void {
    const shape = this.load(), stage = notifyStageOf(input.kind);
    if (shape.events.some((item) => item.occurrence === input.occurrence && item.stage === stage)) return;
    // 끝이 정해졌으면 아직 받아 가지 않은 시작 알림은 주지 않는다.
    if (stage === "terminal") for (const item of shape.events) if (item.occurrence === input.occurrence && item.stage === "start" && item.state === "pending") item.state = "cancelled";
    const wanted = shape.endpoint !== null && notifyWanted(shape.endpoint.prefs, input.kind);
    shape.events.push({ ...input, id: `ntf_${randomBytes(18).toString("base64url")}`, stage, name: notifyName(input.name), at: this.now(), state: wanted ? "pending" : "skipped" });
    this.save(shape);
    if (wanted) for (const wake of [...this.waiting]) wake();
  }

  // ── 실행기가 알리는 일 ──

  /** 예약이 제때 스스로 돌아 만든 실행. 직접 누른 「지금 실행」은 부르지 않는다. */
  scheduled(runId: string, schedule: { id: string; title: string }, plannedAt: number): void {
    const shape = this.load();
    shape.runs[runId] = { scheduleId: schedule.id, plannedAt, title: schedule.title };
    // 끝난 뒤에도 같은 끝이 다시 올 수 있어 바로 지우지 않고, 오래된 것부터 덜어 낸다.
    const known = Object.keys(shape.runs);
    for (const old of known.slice(0, Math.max(0, known.length - KEEP))) delete shape.runs[old];
    this.save(shape);
  }

  /** 실행기가 실제로 떴다(받아들였거나, 줄 서기가 아닌 진행을 알렸다). 예약 회차만 시작을 알린다. */
  started(run: Run): void {
    const auto = this.load().runs[run.id];
    if (!auto) return;
    this.record({ occurrence: scheduleOccurrence(auto.scheduleId, auto.plannedAt), kind: "schedule_start", name: auto.title, threadId: run.threadId, runId: run.id, scheduleId: auto.scheduleId, botId: run.botId, plannedAt: auto.plannedAt });
  }

  /** 차례가 끝났다. 끊긴 차례는 이 설정에서 저절로 이어지지 않으므로 실패로 알린다. */
  ended(run: Run): void {
    if (!["done", "failed", "stopped", "interrupted"].includes(run.state)) return;
    const shape = this.load(), auto = shape.runs[run.id];
    const occurrence = auto ? scheduleOccurrence(auto.scheduleId, auto.plannedAt) : turnOccurrence(run.id);
    const state = run.state === "done" ? "done" : run.state === "stopped" ? "stopped" : "failed";
    const unstarted = Boolean(auto) && state === "failed" && !run.accepted && !shape.events.some((item) => item.occurrence === occurrence && item.stage === "start");
    this.record({
      occurrence, kind: unstarted ? "schedule_failed" : state, name: auto?.title ?? (run.threadId ? this.options.title?.(run.threadId) ?? "" : ""), threadId: run.threadId, runId: run.id,
      scheduleId: auto?.scheduleId ?? null, botId: run.botId, plannedAt: auto?.plannedAt ?? null,
    });
  }

  /** 실행을 만들기도 전에 실패한 예약 회차. */
  scheduleFailed(schedule: { id: string; title: string; botId: string; threadId: string | null }, plannedAt: number): void {
    this.record({ occurrence: scheduleOccurrence(schedule.id, plannedAt), kind: "schedule_failed", name: schedule.title, threadId: schedule.threadId, runId: null, scheduleId: schedule.id, botId: schedule.botId, plannedAt });
  }

  // ── 화면이 부르는 일 ──

  private view(receiver: Receiver): NotifyEndpoint {
    return { id: "local", kind: "desktop", installId: INSTALL, deviceId: null, label: receiver.label, timeZone: receiver.timeZone, prefs: receiver.prefs, createdAt: receiver.createdAt, updatedAt: receiver.updatedAt };
  }

  private desktop(kind: NotifyEndpointKind) {
    if (kind !== "desktop") throw new RelayError("CONFLICT", "이 PC에만 자료를 두는 설정에서는 휴대폰으로 알림을 보낼 수 없습니다. 원격 서버에 연결하면 받을 수 있습니다.", 2, 409);
  }

  async config(kind: NotifyEndpointKind): Promise<NotifyConfigResponse> {
    const { endpoint } = this.load();
    return { schemaVersion: 1, publicKey: null, endpoint: kind === "desktop" && endpoint ? this.view(endpoint) : null };
  }

  async register(input: NotifyEndpointInput): Promise<NotifyEndpointResponse> {
    this.desktop(input.kind);
    const shape = this.load(), at = this.now();
    shape.endpoint = { label: input.label, timeZone: input.timeZone, prefs: input.prefs, createdAt: shape.endpoint?.createdAt ?? at, updatedAt: at };
    this.save(shape);
    return { schemaVersion: 1, endpoint: this.view(shape.endpoint) };
  }

  async remove(kind: NotifyEndpointKind): Promise<{ schemaVersion: 1; removed: boolean }> {
    this.desktop(kind);
    const shape = this.load(), removed = shape.endpoint !== null;
    shape.endpoint = null;
    for (const item of shape.events) if (item.state === "pending") item.state = "cancelled";
    this.save(shape);
    return { schemaVersion: 1, removed };
  }

  private take(): NotifyNotice[] {
    const shape = this.load(), receiver = shape.endpoint, now = this.now();
    if (!receiver) return [];
    const items: NotifyNotice[] = [];
    for (const item of shape.events) {
      if (item.state !== "pending") continue;
      if (now - item.at > NOTIFY_TTL_MS[item.stage]) { item.state = "expired"; continue; }
      item.state = "sent";
      items.push({ id: item.id, kind: item.kind, tag: notifyTag(item.occurrence), at: item.at, ...notifyText(item.kind, { name: receiver.prefs.showTitle && item.name ? item.name : null, at: item.at, plannedAt: item.plannedAt, timeZone: receiver.timeZone }) });
    }
    if (items.length || shape.events.some((item) => item.state === "expired")) this.save(shape);
    return items;
  }

  /** Windows 앱이 받아 간다. 받아 간 알림은 다시 주지 않는다. 없으면 waitMs까지 기다린다. */
  async feed(_installId: string, waitMs: number): Promise<NotifyFeedResponse> {
    let items = this.take();
    if (!items.length && waitMs > 0 && this.load().endpoint) {
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); this.waiting.delete(done); resolve(); };
        const timer = setTimeout(done, Math.min(25_000, waitMs));
        (timer as { unref?: () => void }).unref?.();
        this.waiting.add(done);
      });
      items = this.take();
    }
    return { schemaVersion: 1, items };
  }

  async open(id: string): Promise<NotifyTargetResponse> {
    const event = this.load().events.find((item) => item.id === id);
    if (!event) throw new RelayError("NOT_FOUND", "이 알림을 찾을 수 없습니다. 오래되어 지워졌을 수 있습니다.", 3, 404);
    const alive = event.threadId !== null && this.options.title !== undefined && this.options.title(event.threadId) !== null;
    return { schemaVersion: 1, id: event.id, kind: event.kind, threadId: alive ? event.threadId : null, turnId: null, scheduleId: event.scheduleId, botId: event.botId, gone: event.threadId !== null && !alive, at: event.at };
  }

  /** 서버를 닫을 때 기다리던 요청을 돌려보낸다. */
  close(): void { for (const wake of [...this.waiting]) wake(); }
}
