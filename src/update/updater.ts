import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { environment, compiled } from "../environment";
import { hashFile } from "../release/cli";
import { approvedFile, offerFor, openIndex, ReleaseError, type Offer, type ReleaseIndex } from "../release/manifest";
import { fetchIndex, releaseBase, releaseKeys, type Fetched } from "../release/source";
import { deviceInstalled, type DeviceInstall } from "./installed";
import { BEAT_MS, beat, leave, noWindows, windowsReady, type Windows } from "./notice";
import { dueAt, EVERY_DEFAULT, everyOf, justTried, TICK_MS, woke, type Checks } from "./schedule";
import type { BeatAnswer, UpdateView, WindowReport } from "./types";

/*
 * 이 PC의 업데이트 확인. 화면 서버 하나만 목록을 받고, 창들은 서버에 묻는다.
 * 확인은 뒤에서 하며 실패해도 앱 시작·읽기·저장을 막지 않는다. 확인과 알림은 설치를 시작하지 않는다.
 */

interface Saved { schemaVersion: 1; sequence: number; checkedAt: number; closed: string[]; every?: number }
export interface UpdaterOptions {
  /** 상태를 두는 폴더(<자료 폴더>/update) */
  directory: string;
  /** 이 서버의 화면 빌드 */
  build: string;
  /** 첫 주소에 닿지 않을 때 쓸 사본(원격 서버의 화면 주소) */
  mirror?: string | null;
  installed?: () => Promise<DeviceInstall>;
  fetch?: (atLeast: number, signal: AbortSignal) => Promise<Fetched>;
  now?: () => number;
  /** 확인하지 않는 까닭. 있으면 아무것도 받지 않는다. */
  off?: string | null;
}

export class Updater {
  readonly windows: Windows = noWindows();
  private index: ReleaseIndex | null = null;
  private installed: DeviceInstall = { cli: null, app: null };
  private offer: Offer | null = null;
  private closed: string[] = [];
  private sequence = 0;
  private checks: Checks = { checkedAt: 0, triedAt: 0, failures: 0 };
  private every = EVERY_DEFAULT;
  private problem: string | null = null;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private abort = new AbortController();
  private lastTick = 0;
  private lastProbe = -Infinity;
  private self: string | null = null;
  /** 지금 도는 서버가 공개된 파일인가. 공개된 것으로 바뀌었을 때만 열린 화면이 스스로 새로 고친다. */
  approved: boolean;
  readonly off: string | null;
  private readonly now: () => number;

  constructor(private readonly options: UpdaterOptions) {
    const { kind } = environment();
    this.now = options.now ?? Date.now;
    this.off = options.off !== undefined ? options.off : kind === "staging" ? "시험 환경은 업데이트를 확인하지 않습니다." : releaseBase() ? null
      : kind === "build" ? "개발 중인 빌드는 업데이트를 확인하지 않습니다." : "이 빌드에는 공개 목록의 주소가 없습니다.";
    this.approved = kind !== "production";
    this.load();
  }

  private file(name: string) { return path.join(this.options.directory, name); }
  private write(name: string, text: string) {
    try {
      mkdirSync(this.options.directory, { recursive: true });
      const target = this.file(name), next = `${target}.${process.pid}.tmp`;
      writeFileSync(next, text); renameSync(next, target);
    } catch { /* 적지 못해도 이번 실행에는 그대로 쓴다. */ }
  }
  private save() { this.write("state.json", `${JSON.stringify({ schemaVersion: 1, sequence: this.sequence, checkedAt: this.checks.checkedAt, closed: this.closed, every: this.every } satisfies Saved)}\n`); }
  private load() {
    if (this.off) return;
    try {
      const saved = JSON.parse(readFileSync(this.file("state.json"), "utf8")) as Saved;
      if (saved.schemaVersion === 1) {
        this.closed = Array.isArray(saved.closed) ? saved.closed.filter((id) => typeof id === "string") : [];
        this.every = everyOf(saved.every);
        if (Number.isSafeInteger(saved.sequence) && saved.sequence > 0) this.sequence = saved.sequence;
        if (Number.isFinite(saved.checkedAt)) this.checks.checkedAt = Math.min(saved.checkedAt, this.now());
      }
    } catch { /* 처음 쓴다. */ }
    // 받아 둔 목록이 있으면 인터넷이 없어도 지난번에 본 것을 그대로 보인다.
    try { this.index = openIndex(readFileSync(this.file("index.json"), "utf8"), releaseKeys(), { atLeast: this.sequence }); this.sequence = this.index.sequence; } catch { this.index = null; }
  }

  /** 서버가 뜬 직후 뒤에서 한 번 보고, 그 뒤로는 정해진 간격마다 본다. */
  start() {
    if (this.off || this.timer) return;
    this.lastTick = this.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
    void this.check();
  }
  stop() { clearInterval(this.timer); this.timer = undefined; this.abort.abort(); }
  private tick() {
    const now = this.now(), slept = woke(this.lastTick, now);
    this.lastTick = now;
    if (slept) this.poke();
    else if (now >= dueAt(this.checks, this.every)) void this.check();
  }
  /** 절전에서 돌아왔거나 연결이 다시 이어졌다. 방금 보았으면 그냥 둔다. */
  poke() { if (!this.off && !justTried(this.checks, this.now())) void this.check(); }

  /** 정기 확인 간격을 바꾼다. 줄여서 이미 볼 때가 지났으면 다음 시계에 바로 본다. */
  setEvery(minutes: number) { if (this.off) return; this.every = everyOf(minutes); this.save(); }

  /** 목록을 다시 본다. 이미 보는 중이면 그 결과를 함께 기다린다. */
  check(): Promise<void> {
    if (this.off) return Promise.resolve();
    return this.running ??= this.look().finally(() => { this.running = null; });
  }
  private async look() {
    this.checks.triedAt = this.now();
    try {
      this.installed = await (this.options.installed ?? deviceInstalled)();
      // 받아 둔 목록이 있으면 새 목록을 기다리지 않고 먼저 보인다.
      await this.settle();
      const { index, envelope } = await (this.options.fetch ?? ((atLeast, signal) => fetchIndex({ atLeast, signal, mirror: this.options.mirror })))(this.sequence, this.abort.signal);
      const changed = index.sequence !== this.index?.sequence;
      this.index = index; this.sequence = index.sequence; this.problem = null;
      this.checks = { checkedAt: this.now(), triedAt: this.checks.triedAt, failures: 0 };
      if (changed) this.write("index.json", envelope);
    } catch (error) {
      if (this.abort.signal.aborted) return;
      this.checks.failures++;
      // 주소나 응답 원문은 화면에 보이지 않는다.
      this.problem = error instanceof ReleaseError ? error.message : "공개 목록을 받지 못했습니다. 인터넷 연결을 확인하세요.";
    }
    await this.settle();
    this.save();
  }
  /** 목록과 설치본으로 권할 것과 승인 여부를 다시 정한다. */
  private async settle() {
    this.offer = this.index ? offerFor(this.index, this.installed) : null;
    const known = new Set(this.index?.releases.map((release) => release.id));
    if (this.index) this.closed = this.closed.filter((id) => known.has(id));
    if (!this.approved && this.index && compiled()) {
      try { this.self ??= await hashFile(process.execPath); this.approved = approvedFile(this.index, "cli", this.self) !== null; } catch { /* 다음에 다시 본다. */ }
    }
  }

  close(release: string) { if (this.offer?.release === release && !this.closed.includes(release)) { this.closed.push(release); this.save(); } }
  fold(release: string) { this.windows.folded = { release, at: this.now() }; }
  /** Setup은 CLI 서버를 먼저 재시작한 뒤 앱을 교체한다. 새 창에서 이전 앱을 다시 설치하라고
   *  권하지 않도록 버전이 엇갈린 동안만 설치 파일을 다시 읽는다. 공개 목록은 다시 받지 않는다. */
  async refreshInstalled() {
    const { cli, app } = this.installed, now = this.now();
    if (this.off || this.running || !cli || !app || cli === app || now - this.lastProbe < BEAT_MS) return;
    this.lastProbe = now;
    try {
      const found = await (this.options.installed ?? deviceInstalled)();
      if (this.running || !found.cli || !found.app || (found.cli === cli && found.app === app)) return;
      this.installed = found;
      await this.settle();
    } catch { /* 교체 중이면 다음 보고에서 다시 읽는다. */ }
  }

  beat(report: WindowReport): BeatAnswer {
    const view = this.view(), now = this.now();
    const answer = beat(this.windows, report, view.offer && !view.closed ? view.offer.release : null, now);
    return { ...view, ...answer, windowsReady: windowsReady(this.windows, now) };
  }
  leave(id: string) { leave(this.windows, id); }

  view(): UpdateView {
    return {
      schemaVersion: 1, scope: this.off ? "off" : "device", installed: { ...this.installed, web: null }, server: { build: this.options.build, approved: this.approved },
      checkedAt: this.checks.checkedAt ? new Date(this.checks.checkedAt).toISOString() : null, checking: this.running !== null, every: this.every, problem: this.off ?? this.problem,
      offer: this.offer, closed: this.offer !== null && this.closed.includes(this.offer.release),
    };
  }
}
