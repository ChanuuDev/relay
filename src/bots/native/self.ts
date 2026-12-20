import { syncBaseSkill } from "./base-skill";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  composeSoul, MAX_NATIVE_BOT_MEMORY, MAX_NATIVE_BOT_SOUL, NATIVE_BOT_NEW, nativeBotMemoryName, nativeBotSoulOwn, splitSoul,
  type NativeBot, type NativeBotRevision, type NativeBotRevisionBy, type NativeBotSoul,
} from "@relay/core";
import { RelayError } from "../../errors";
import { editMemory, historyRoot, latest, record, revision, revisions, versionOf, writeWhole, type Revision } from "./history";
import { ensureHome, memoryDirectory } from "./home";
import type { MemoryPlace } from "./memory-place";

/**
 * 봇의 성격(SOUL.md)과 기억을 버전과 이력을 지키며 고치는 곳. 주인(화면·`relay bot`)과 봇 자신(`relay self`)이 함께 쓴다.
 * 기억은 자리(MemoryPlace)를 받아 봇·프로젝트·대화방의 기억을 같은 규칙으로 다룬다.
 *
 * - 저장 전에 읽을 때 받은 버전(base)과 지금 버전을 견줘, 그 사이 다른 세션이 고친 글을 덮어쓰지 않는다.
 * - 봇은 SOUL.md의 자율 영역만 바꾼다. 고정 영역은 주인만 바꾼다.
 * - 바꿀 때마다 집 폴더 밖의 이력에 남기고, 이력의 어느 판으로든 되돌릴 수 있다.
 */

/** 누가, 어느 차례에서 바꿨는지. fixed는 다른 봇의 성격을 고치는 봇이라 고정 영역까지 바꿀 수 있다는 뜻이다. */
export type Author = { by: Exclude<NativeBotRevisionBy, "direct">; note?: string; runId?: string; chatId?: string; fixed?: boolean };
/** 봇이 자기 성격을 고치는 것인가. 이때는 자율 영역만 바뀐다. */
const ownOnly = (author: Author) => author.by === "bot" && !author.fixed;

const conflict = (message: string, version: string): never => { throw new RelayError("CONFLICT", message, 2, 409, { version }); };
const stamp = (author: Author, note: string) => ({ by: author.by, note: author.note?.trim() || note, ...(author.runId ? { runId: author.runId } : {}), ...(author.chatId ? { chatId: author.chatId } : {}) });
const readText = (file: string): string | null => { try { return readFileSync(file, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; } };

// ── 성격 ──

export type SoulState = NativeBotSoul & { text: string };

/** 지금의 SOUL.md. 파일을 직접 고친 것이 있으면 먼저 정리된다(`settleSoul`). */
export function soulState(botsDirectory: string, bot: NativeBot): SoulState {
  const home = ensureHome(botsDirectory, bot);
  const text = readFileSync(path.join(home, "SOUL.md"), "utf8");
  const parts = splitSoul(text);
  return { text, ...parts, version: versionOf(text), baseSkill: syncBaseSkill(home, bot, parts.fixed) };
}

/**
 * SOUL.md를 고친다. 주인은 두 영역을 모두, 봇은 자율 영역(own)만 바꾼다.
 * base가 지금 버전과 다르면 CONFLICT다(그 사이 다른 쪽이 고쳤다).
 */
export function saveSoul(botsDirectory: string, bot: NativeBot, change: { fixed?: string; own?: string; base?: string }, author: Author): SoulState {
  const now = soulState(botsDirectory, bot);
  if (change.base !== undefined && change.base !== now.version) conflict("그 사이 다른 곳에서 SOUL.md를 고쳤습니다. 다시 읽고 고쳐 주세요.", now.version);
  if (ownOnly(author) && change.fixed !== undefined && change.fixed !== now.fixed) throw new RelayError("FORBIDDEN", "고정 영역은 주인만 고칩니다. 봇은 자율 영역만 바꿀 수 있습니다.", 2, 403);
  const own = change.own === undefined ? now.own : ownOnly(author) ? nativeBotSoulOwn(change.own) : change.own;
  const text = composeSoul(change.fixed ?? now.fixed, own);
  if (Array.from(text).length > MAX_NATIVE_BOT_SOUL) throw new RelayError("INVALID_ARGUMENT", `SOUL.md는 ${MAX_NATIVE_BOT_SOUL.toLocaleString("en-US")}자 이내여야 합니다.`);
  if (text === now.text) return now;
  writeWhole(path.join(ensureHome(botsDirectory, bot), "SOUL.md"), text);
  record(historyRoot(botsDirectory, bot.id), "soul", { ...stamp(author, ownOnly(author) ? "자율 영역을 고쳤습니다." : "SOUL.md를 고쳤습니다."), text });
  return soulState(botsDirectory, bot);
}

export function soulHistory(botsDirectory: string, bot: NativeBot): NativeBotRevision[] {
  soulState(botsDirectory, bot);
  return revisions(historyRoot(botsDirectory, bot.id), "soul");
}

export function soulRevision(botsDirectory: string, bot: NativeBot, rev: number): Revision & { fixed: string; own: string } {
  const found = revision(historyRoot(botsDirectory, bot.id), "soul", rev);
  if (!found) throw new RelayError("NOT_FOUND", `이력을 찾을 수 없습니다: #${rev}`, 3, 404);
  return { ...found, ...splitSoul(found.text) };
}

/** 이력의 한 판으로 되돌린다. 봇이 되돌리면 자율 영역만 그 판의 것으로 바뀐다. */
export function restoreSoul(botsDirectory: string, bot: NativeBot, rev: number, author: Author): SoulState {
  const found = soulRevision(botsDirectory, bot, rev);
  const note = `#${rev}${ownOnly(author) ? "의 자율 영역으로" : "(으)로"} 되돌렸습니다.`;
  return saveSoul(botsDirectory, bot, ownOnly(author) ? { own: found.own } : { fixed: found.fixed, own: found.own }, { ...author, note: author.note ?? note });
}

// ── 기억 ──

/** 봇 기억의 자리(집 폴더의 `memory/`). 프로젝트와 대화방의 자리는 memory-place가 정한다. */
export const botPlace = (botsDirectory: string, bot: NativeBot): MemoryPlace => ({
  id: "bot", kind: "bot", title: "봇 기억", detail: "", directory: memoryDirectory(botsDirectory, bot), root: historyRoot(botsDirectory, bot.id), prepare: () => { /* 집 폴더를 갖출 때 함께 만든다 */ },
});

const memoryKey = (name: string) => `memory/${nativeBotMemoryName(name)}`;
const memoryFile = (place: MemoryPlace, name: string) => path.join(place.directory, nativeBotMemoryName(name));

export function memoryState(place: MemoryPlace, name: string): { text: string; version: string } | null {
  const text = readText(memoryFile(place, name));
  return text === null ? null : { text, version: versionOf(text) };
}

/** 이력에 없는 채 파일에 있는 글(에이전트가 직접 적은 기억)을 먼저 남겨, 덮어쓰거나 지워도 되돌릴 수 있게 한다. */
function keepDirect(root: string, key: string, current: string | null) {
  if (current === null) return;
  const last = latest(root, key);
  if (!last || last.removed || last.text !== current) record(root, key, { by: "direct", note: last ? "기억 파일을 직접 고쳤습니다." : "이력을 남기기 전의 글", text: current });
}

/**
 * 기억 파일을 적는다. base는 읽을 때 받은 버전이고(없던 파일은 `new`), 지금 버전과 다르면 CONFLICT다.
 * need를 주면 base 없이는 있는 파일을 덮어쓰지 않는다(봇이 쓸 때).
 */
export function saveMemory(place: MemoryPlace, name: string, text: string, options: { base?: string; need?: boolean }, author: Author): { text: string; version: string } {
  const file = memoryFile(place, name);
  if (Array.from(text).length > MAX_NATIVE_BOT_MEMORY) throw new RelayError("INVALID_ARGUMENT", `기억 파일은 ${MAX_NATIVE_BOT_MEMORY.toLocaleString("en-US")}자 이내여야 합니다.`);
  const key = memoryKey(name);
  return editMemory(place.root, key, file, commit => {
    const current = readText(file);
    const version = current === null ? NATIVE_BOT_NEW : versionOf(current);
    if (options.base !== undefined && options.base !== version) conflict(current === null ? "그 사이 이 기억이 지워졌습니다. 다시 확인해 주세요." : "그 사이 다른 세션이 이 기억을 고쳤습니다. 다시 읽고 고쳐 주세요.", version);
    if (options.base === undefined && options.need && current !== null) conflict("이미 있는 기억입니다. 지금 글을 읽고 받은 버전을 --base로 주세요.", version);
    if (current === text) return { text, version };
    place.prepare();
    keepDirect(place.root, key, current);
    commit({ ...stamp(author, current === null ? "새로 적었습니다." : "고쳤습니다."), text });
    return { text, version: versionOf(text) };
  });
}

/** 기억 파일을 지운다. 지운 글은 이력에 남아 되돌릴 수 있다. */
export function dropMemory(place: MemoryPlace, name: string, options: { base?: string; need?: boolean }, author: Author): boolean {
  const file = memoryFile(place, name);
  const key = memoryKey(name);
  return editMemory(place.root, key, file, commit => {
    const current = readText(file);
    if (current === null) { if (options.base !== undefined && options.base !== NATIVE_BOT_NEW) conflict("그 사이 이 기억이 지워졌습니다.", NATIVE_BOT_NEW); return false; }
    const version = versionOf(current);
    if (options.base !== undefined && options.base !== version) conflict("그 사이 다른 세션이 이 기억을 고쳤습니다. 다시 읽고 확인해 주세요.", version);
    if (options.base === undefined && options.need) conflict("지금 글을 읽고 받은 버전을 --base로 주세요.", version);
    keepDirect(place.root, key, current);
    commit({ ...stamp(author, "지웠습니다."), text: current, removed: true });
    return true;
  });
}

export function memoryHistory(place: MemoryPlace, name: string): NativeBotRevision[] {
  const key = memoryKey(name);
  // 에이전트가 직접 적은 글도 이력에서 보이게 한다.
  const file = memoryFile(place, name);
  if (existsSync(file) || existsSync(path.join(place.root, key))) editMemory(place.root, key, file, () => keepDirect(place.root, key, readText(file)));
  return revisions(place.root, key);
}

export function memoryRevision(place: MemoryPlace, name: string, rev: number): Revision {
  const found = revision(place.root, memoryKey(name), rev);
  if (!found) throw new RelayError("NOT_FOUND", `이력을 찾을 수 없습니다: #${rev}`, 3, 404);
  return found;
}

/** 이력의 한 판의 글로 되돌린다(지운 기록이면 지우기 전의 글이 돌아온다). */
export function restoreMemory(place: MemoryPlace, name: string, rev: number, author: Author): { text: string; version: string } {
  const base = memoryState(place, name)?.version ?? NATIVE_BOT_NEW;
  const found = memoryRevision(place, name, rev);
  return saveMemory(place, name, found.text, { base }, { ...author, note: author.note ?? `#${rev}(으)로 되돌렸습니다.` });
}

/** 한 범위의 기억을 다른 범위에도 둔다(스페이스를 바꾼 방에 앞 기억을 넘기는 일 등). 같은 이름의 다른 글이 있으면 덮어쓰지 않는다. */
export function copyMemory(from: MemoryPlace, to: MemoryPlace, name: string, author: Author): { text: string; version: string } {
  const found = memoryState(from, name);
  if (!found) throw new RelayError("NOT_FOUND", `기억 파일이 없습니다: ${nativeBotMemoryName(name)}`, 3, 404);
  const there = memoryState(to, name);
  if (there && there.text !== found.text) conflict(`「${to.title}」에 같은 이름의 다른 기억이 있습니다. 이름을 바꾸거나 그 글을 직접 고쳐 주세요.`, there.version);
  return saveMemory(to, name, found.text, { base: there?.version ?? NATIVE_BOT_NEW }, { ...author, note: author.note ?? `「${from.title}」의 기억을 가져왔습니다.` });
}
