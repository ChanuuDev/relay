import { offerFor, ReleaseError, type ReleaseIndex } from "../../release/offer";
import { beat, leave, noWindows, type Windows } from "../../update/notice";
import { dueAt, EVERY_DEFAULT, everyOf, justTried, type Checks } from "../../update/schedule";
import type { BeatAnswer, UpdateAction, UpdateView } from "../../update/types";
import { pageBuild } from "./build";
import { pageEnvironment } from "./environment";
import { openSigned } from "./signed-index";

/*
 * 브라우저 모드(원격 서버가 내려준 화면, 설치한 휴대폰 앱)의 업데이트 확인. 이 PC의 서버가 없으므로 브라우저가 직접 한다.
 * 같은 브라우저의 탭들은 localStorage의 같은 상태를 보고, 목록은 한 탭만 받는다. 바꾸는 것은 이 브라우저의 화면뿐이다.
 */

const STATE = "relay-update-v1", WINDOWS = "relay-update-windows-v1";
interface Kept extends Checks { envelope: string; sequence: number; closed: string[]; problem: string | null; every: number }
const empty = (): Kept => ({ envelope: "", sequence: 0, closed: [], problem: null, every: EVERY_DEFAULT, checkedAt: 0, triedAt: 0, failures: 0 });
const read = <T extends object>(key: string, fallback: T): T => { try { const value = JSON.parse(localStorage.getItem(key) ?? "null") as T | null; return value && typeof value === "object" ? { ...fallback, ...value } : fallback; } catch { return fallback; } };
const write = (key: string, value: object) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 저장소가 가득 차도 이번 확인은 그대로 쓴다. */ } };
/** 여러 탭이 같은 상태를 고치므로 차례를 세운다. 잠금이 없는 브라우저는 그냥 한다. */
const locked = <T>(name: string, run: () => Promise<T> | T): Promise<T> => (navigator.locks ? navigator.locks.request(name, run) as Promise<T> : Promise.resolve(run()));

const off = pageEnvironment === "staging" ? "시험 환경은 업데이트를 확인하지 않습니다." : null;
let opened: { envelope: string; index: ReleaseIndex } | null = null;
/** 받아 둔 목록. 다른 탭이 새로 받았으면 다시 확인해 연다. */
async function indexOf(kept: Kept): Promise<ReleaseIndex | null> {
  if (!kept.envelope) return null;
  if (opened?.envelope === kept.envelope) return opened.index;
  try { opened = { envelope: kept.envelope, index: await openSigned(kept.envelope, kept.sequence) }; return opened.index; } catch { return null; }
}

/** 받아 둔 목록 그대로 */
export const knownIndex = () => indexOf(read(STATE, empty()));
/** 이 브라우저의 탭들이 알린 상태 */
export const windowsNow = () => read<Windows>(WINDOWS, noWindows());

let running: Promise<void> | null = null;
/** 목록을 받는다. 다른 탭이 방금 보았으면(force가 아니면) 그 결과를 쓴다. */
function look(force: boolean): Promise<void> {
  if (off) return Promise.resolve();
  return running ??= locked("relay-update-check", async () => {
    const before = read(STATE, empty()), now = Date.now();
    if (!force && justTried(before, now)) return;
    const kept = { ...before, triedAt: now };
    write(STATE, kept);
    let found: { envelope: string; index: ReleaseIndex } | null = null, problem: string | null = null;
    try {
      const response = await fetch("/releases.json", { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const envelope = await response.text();
      found = { envelope, index: await openSigned(envelope, kept.sequence) };
    } catch (error) { problem = error instanceof ReleaseError ? error.message : "공개 목록을 받지 못했습니다. 인터넷 연결을 확인하세요."; }
    // 받는 동안 다른 탭이 알림을 닫거나 간격을 바꿨을 수 있으므로 그 둘은 지금 것을 쓴다.
    const { closed, every } = read(STATE, empty());
    if (found) { opened = found; write(STATE, { ...kept, closed, every, envelope: found.envelope, sequence: found.index.sequence, problem: null, checkedAt: Date.now(), failures: 0 }); }
    else write(STATE, { ...kept, closed, every, problem, failures: kept.failures + 1 });
  }).finally(() => { running = null; });
}

/** 지금 공개된 목록을 새로 받아 돌려준다. 받지 못하면 던진다. 업데이트를 누른 뒤와 화면을 바꾸기 직전에 쓴다. */
export async function freshIndex(): Promise<ReleaseIndex> {
  // 앞서 시작한 확인은 누르기 전의 목록일 수 있으므로 끝나기를 기다렸다가 새로 본다.
  await running;
  await look(true);
  const kept = read(STATE, empty()), index = await knownIndex();
  if (off || kept.problem || !index) throw new Error(off ?? kept.problem ?? "공개 목록을 받지 못했습니다. 인터넷 연결을 확인하세요.");
  return index;
}

/** 지금 열린 화면의 버전. 원격 서버의 버전이 아니라 이 화면의 빌드를 공개 목록에서 찾는다. */
const versionOf = (index: ReleaseIndex | null) => index?.releases.findLast((release) => release.components.web.build === pageBuild)?.components.web.version ?? null;

async function view(): Promise<UpdateView> {
  const kept = read(STATE, empty()), index = off ? null : await indexOf(kept), version = versionOf(index);
  const offer = index && version ? offerFor(index, { web: { version, build: pageBuild } }) : null;
  return {
    schemaVersion: 1, scope: off ? "off" : "web", installed: { cli: null, app: null, web: version }, server: { build: pageBuild, approved: true },
    checkedAt: kept.checkedAt ? new Date(kept.checkedAt).toISOString() : null, checking: running !== null, every: everyOf(kept.every), problem: off ?? kept.problem, offer, closed: offer !== null && kept.closed.includes(offer.release),
  };
}

/** 로컬 서버의 `/api/v1/update`와 같은 일을 이 브라우저에서 한다. */
export async function webAction(action: UpdateAction): Promise<UpdateView> {
  if (action.action === "check") await look(true);
  else if (action.action === "online") await look(false);
  else if (action.action === "every") write(STATE, { ...read(STATE, empty()), every: everyOf(action.minutes) });
  else if (action.action === "close") { const kept = read(STATE, empty()); if (!kept.closed.includes(action.release)) write(STATE, { ...kept, closed: [...kept.closed.slice(-20), action.release] }); }
  // 닫히는 탭은 잠금을 기다려 주지 않으므로 바로 적는다.
  else if (action.action === "leave") { const state = windowsNow(); leave(state, action.id); write(WINDOWS, state); }
  else if (action.action === "fold") await locked("relay-update-windows", () => { const state = read<Windows>(WINDOWS, noWindows()); state.folded = { release: action.release, at: Date.now() }; write(WINDOWS, state); });
  else {
    // 정기 확인. 절전에서 돌아오면 정한 때가 지나 있으므로 여기서 함께 본다.
    const kept = read(STATE, empty());
    if (!off && action.window.visible && Date.now() >= dueAt(kept, everyOf(kept.every))) void look(false);
    const now = await view();
    const answer = await locked("relay-update-windows", () => {
      const state = read<Windows>(WINDOWS, noWindows());
      const result = beat(state, action.window, now.offer && !now.closed ? now.offer.release : null, Date.now());
      write(WINDOWS, state);
      return result;
    });
    return { ...now, ...answer } satisfies BeatAnswer;
  }
  return view();
}
