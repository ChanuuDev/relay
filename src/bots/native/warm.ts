import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * 워밍: 답이 끝난 지킴이가 에이전트 CLI를 잠깐 살려 두고, 같은 대화의 다음 차례를 그 프로세스로 받는다(시험 기능, 기본은 꺼짐).
 *
 * 지금은 이 PC에서 도는 Codex 봇의 일반 채팅만 대상이다. 쉬는 지킴이는 하나만 두고, 길어야 2분 뒤 스스로 끝난다.
 * 서버가 다시 뜨면 앞서 쉬던 지킴이는 다시 쓰지 않는다(스스로 끝난다).
 *
 * 주고받는 것은 `<bots>/.warm/<워밍 ID>/`의 파일뿐이다. 봇의 집 폴더 밖이라 봇이 다음 차례를 제 손으로 넘기지 못한다.
 * - `warm.json`: 실행기가 지킴이를 띄울 때 적는다. 쉬는 시간.
 * - `lease.json`·`beat`: 지킴이가 적는다. 지금 맡은 실행, 쉬는 중인지, 언제까지 쉬는지.
 * - `request-<실행 ID>.json`: 실행기가 다음 차례를 넘기겠다고 올린다. 이 파일의 이름을 바꾸는 쪽이 그 실행을 갖는다:
 *   지킴이가 `accepted-…`로 바꾸면 지킴이가 맡고, 실행기가 `withdrawn-…`으로 바꾸면 새 프로세스로 돌린다. 둘 가운데 하나만 된다.
 * - `refused-<실행 ID>.json`: 맡았으나 CLI에 아무것도 보내기 전에 돌려보낸다. 적고 나면 지킴이는 끝난다.
 * - `evict`: 실행기가 적는다. 쉬는 지킴이는 이것을 보면 바로 끝난다.
 */

export const WARM_FOLDER = ".warm";
/** 쉬는 시간의 상한. */
export const MAX_WARM_IDLE_MS = 120_000;
/** 넘긴 뒤 이만큼 지나도 지킴이가 맡지 않으면 실행기가 거둔다. 거두기에 성공했을 때만 새 프로세스로 돌린다. */
export const WARM_HANDOFF_MS = 500;
/** 쉬는 지킴이가 넘겨받을 것이 있는지 보는 간격. */
export const WARM_POLL_MS = 50;

const RUN_ID = /^run_[a-f0-9]{32}$/;

export type WarmPlan = { idleMs: number };
export type WarmLease = {
  state: "active" | "idle" | "closed";
  shim: number;
  child: number | null;
  /** 지금 맡은 실행. 쉬는 중이면 null이다. */
  run: string | null;
  /** 마지막으로 끝낸 실행. */
  last: string | null;
  /** CLI가 열어 둔 세션. */
  sessionId: string | null;
  /** 이때까지 쉰다(epoch ms). */
  idleUntil: number | null;
  at: number;
};
export type WarmOffer = { runId: string; seal: string; at: number };
/** seal: 실행 폴더가 넣은 그대로가 아니다(그 실행은 돌리지 않는다). 그 밖에는 새 프로세스로 돌려도 된다. */
export type WarmRefusal = { reason: "seal" | "mismatch" | "session" | "dead" };

export const warmDirectory = (botsDirectory: string, warmId: string) => path.join(botsDirectory, WARM_FOLDER, warmId);
const file = (dir: string, kind: "request" | "accepted" | "withdrawn" | "refused", runId: string) => path.join(dir, `${kind}-${runId}.json`);
const json = <T>(target: string): T | null => { try { return JSON.parse(readFileSync(target, "utf8")) as T; } catch { return null; } };
const put = (target: string, value: unknown) => { writeFileSync(`${target}.tmp`, JSON.stringify(value), "utf8"); renameSync(`${target}.tmp`, target); };

/** 실행 폴더에 적은 것의 지문. 실행기가 줄에 넣을 때 적어 두고, 띄우기 직전과 넘겨받은 직후에 견준다. */
export function sealOf(dir: string): string {
  const hash = createHash("sha256");
  for (const name of ["run.json", "in.txt", "in-2.txt", "settings.json", "settings-2.json"]) {
    hash.update(`\n${name}\n`);
    try { hash.update(readFileSync(path.join(dir, name))); } catch { /* 없는 파일도 지문의 일부다 */ }
  }
  if (existsSync(path.join(dir, "guide.json"))) {
    for (const file of ["guide.json", "fallback.txt", "fallback-2.txt"]) {
      hash.update(`\n${file}\n`);
      if (existsSync(path.join(dir, file))) hash.update(readFileSync(path.join(dir, file)));
    }
  }
  const manifest = path.join(dir, "inventory.json");
  if (existsSync(manifest)) {
    hash.update(readFileSync(manifest));
    const visit = (folder: string) => {
      for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
        const file = path.join(folder,entry.name);
        if (entry.isDirectory()) visit(file);
        else if (entry.isFile()) hash.update(JSON.stringify(path.relative(dir,file))).update(readFileSync(file));
        else throw new Error("Inventory 파일을 확인할 수 없습니다.");
      }
    };
    const folder = path.join(dir, "inventory");
    if (existsSync(folder)) visit(folder);
  }
  return hash.digest("hex");
}

/** 실행 파일이 그대로인지 보는 표시(크기와 고친 때). 읽지 못하면 null이다. */
export function fileIdentity(target: string): string | null {
  try { const stat = statSync(target); return stat.isFile() ? `${stat.size}:${Math.round(stat.mtimeMs)}` : null; } catch { return null; }
}

export const readWarmPlan = (dir: string) => { const plan = json<WarmPlan>(path.join(dir, "warm.json")); return plan && Number.isFinite(plan.idleMs) && plan.idleMs > 0 ? { idleMs: Math.min(MAX_WARM_IDLE_MS, plan.idleMs) } : null; };
export const writeWarmPlan = (dir: string, plan: WarmPlan) => put(path.join(dir, "warm.json"), plan);
export const readLease = (dir: string) => json<WarmLease>(path.join(dir, "lease.json"));
export const writeLease = (dir: string, lease: WarmLease) => { try { put(path.join(dir, "lease.json"), lease); } catch { /* 폴더가 지워졌다 */ } };
export const beatWarm = (dir: string) => { try { writeFileSync(path.join(dir, "beat"), String(Date.now())); } catch { /* 폴더가 지워졌다 */ } };
export function warmBeatAge(dir: string, now = Date.now()): number | null {
  try { const written = Number(readFileSync(path.join(dir, "beat"), "utf8")); return Number.isFinite(written) && written > 0 ? now - written : null; } catch { return null; }
}

/** 쉬는 지킴이에게 끝내라고 알린다. */
export const evictWarm = (dir: string) => { try { if (existsSync(dir)) writeFileSync(path.join(dir, "evict"), "", "utf8"); } catch { /* 이미 끝났다 */ } };
export const evicted = (dir: string) => existsSync(path.join(dir, "evict"));

/** 다음 차례를 넘기겠다고 올린다. 올리지 못했으면(폴더가 없다) false다. */
export function publishOffer(dir: string, offer: WarmOffer): boolean {
  try { put(file(dir, "request", offer.runId), offer); return true; } catch { return false; }
}
const take = (dir: string, to: "accepted" | "withdrawn", runId: string) => { try { renameSync(file(dir, "request", runId), file(dir, to, runId)); return true; } catch { return false; } };
/** 실행기가 넘긴 것을 거둔다. true면 지킴이는 그 실행을 맡지 못한다. */
export const withdrawOffer = (dir: string, runId: string) => take(dir, "withdrawn", runId);
/** 지킴이가 넘어온 실행을 맡는다. true일 때만 그 실행의 주인이다. */
export const acceptOffer = (dir: string, runId: string): WarmOffer | null => (take(dir, "accepted", runId) ? json<WarmOffer>(file(dir, "accepted", runId)) ?? { runId, seal: "", at: 0 } : null);
export const refuseOffer = (dir: string, runId: string, refusal: WarmRefusal) => { try { put(file(dir, "refused", runId), refusal); } catch { /* 실행기가 끊긴 것으로 본다 */ } };

/** 넘긴 실행이 지금 누구 것인지. gone은 아무 표시도 없다(폴더가 지워졌다)는 뜻이라, 누가 맡았는지 알 수 없다. */
export function offerState(dir: string, runId: string): "pending" | "accepted" | "withdrawn" | { refused: WarmRefusal["reason"] } | "gone" {
  const refusal = json<WarmRefusal>(file(dir, "refused", runId));
  if (refusal) return { refused: refusal.reason };
  if (existsSync(file(dir, "accepted", runId))) return "accepted";
  if (existsSync(file(dir, "withdrawn", runId))) return "withdrawn";
  return existsSync(file(dir, "request", runId)) ? "pending" : "gone";
}

/** 넘어와 기다리는 실행의 ID들. */
export function pendingOffers(dir: string): string[] {
  try { return readdirSync(dir).flatMap((name) => { const id = /^request-(.+)\.json$/.exec(name)?.[1]; return id && RUN_ID.test(id) ? [id] : []; }); } catch { return []; }
}

/** 끝난 실행의 표시를 지운다(지킴이가 제 것만 지운다). */
export function clearOffer(dir: string, runId: string) {
  try { rmSync(file(dir, "accepted", runId), { force: true }); } catch { /* 다음에 지운다 */ }
}

/**
 * 지킴이가 끝나며 제 자리를 치운다. 넘어와 기다리는 것이나 돌려보낸 표시가 있으면 폴더는 남는다:
 * 실행기가 거두거나 읽을 수 있어야 한다(남은 폴더는 실행기가 나중에 치운다).
 */
export function leaveWarm(dir: string, lease: WarmLease) {
  writeLease(dir, { ...lease, state: "closed", run: null, idleUntil: null, at: Date.now() });
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; }
  if (names.some((name) => /^(request|refused)-/.test(name))) return;
  // 제가 만든 것과 끝난 표시만 지운다. 그 사이 넘어온 것은 지우지 않는다.
  for (const name of names) if (["beat", "evict", "warm.json", "lease.json"].includes(name) || /^(accepted|withdrawn)-/.test(name) || name.endsWith(".tmp")) { try { rmSync(path.join(dir, name), { force: true }); } catch { /* 다음에 지운다 */ } }
  // 비어 있을 때만 지워진다. 그 사이 넘어온 것이 있으면 남는다.
  try { rmdirSync(dir); } catch { /* 남겨 둔다 */ }
}

/** 다른 쉬는 지킴이들을 끝낸다. 쉬는 지킴이는 하나만 둔다. */
export function evictOtherIdle(dir: string) {
  const root = path.dirname(dir);
  let names: string[] = [];
  try { names = readdirSync(root); } catch { return; }
  for (const name of names) {
    const other = path.join(root, name);
    if (other === dir) continue;
    if (readLease(other)?.state === "idle") evictWarm(other);
  }
}

/** 한 폴더가 다른 폴더의 안이거나 같은지. */
export function overlaps(left: readonly string[], right: readonly string[]): boolean {
  const norm = (value: string) => { const resolved = path.resolve(value); return (process.platform === "win32" ? resolved.toLowerCase() : resolved).replace(/[\\/]+$/, "") + path.sep; };
  const a = left.map(norm), b = right.map(norm);
  return a.some((x) => b.some((y) => x.startsWith(y) || y.startsWith(x)));
}
