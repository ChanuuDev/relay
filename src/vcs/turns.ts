import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { GIT_MAX_FILES, GIT_MAX_TEXT, RelayError, type ChatChanges, type GitCommitFile, type GitContent, type GitSide, type GitTurn, type NativeBot } from "@relay/core";
import type { TurnWatcher } from "../bots/native/runner";
import type { BotRun } from "../bots/native/store";
import { localPath } from "../files/files.service";
import { imageType, storedSide } from "./content";
import { aside, git, gitText, quoted } from "./git";
import { readable } from "./guard";
import { LETTERS } from "./history";
import { repoOf, type Repo } from "./repo";
import { stampOf } from "./status";

/*
 * 봇이 차례를 도는 동안 저장소에서 바뀐 파일. 차례의 앞과 뒤에 작업 폴더를 나무(tree)로 남겨 견준다. 봇이 스스로 커밋했어도 맞게 나온다.
 *
 * 새로 생기는 색인과 객체는 모두 차례의 기록 폴더(`<봇들의 집>/.turns/<실행 ID>/<저장소 차례>`)에 두고, 사용자의 저장소에는 아무것도 적지 않는다.
 * 기록 폴더는 봇의 집 폴더 밖이다. 봇이 고칠 수 있는 곳에 두면 Relay가 적힌 대로 읽고 지우다가 다른 폴더를 건드릴 수 있다.
 * 차례를 시작하거나 끝내는 일을 막지 않는다. 어느 쪽이든 3초를 넘기거나 실패하면 그 저장소는 적지 않는다.
 */

const LIMIT_MS = 3_000;
const MAX_REPOS = 4, MAX_DIRTY = 2_000, MAX_BYTES = 64 * 1024 * 1024, MAX_IMAGE = 8 * 1024 * 1024;
const FILE = "turn.json", OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
/** Windows는 폴더 이름의 대소문자를 가리지 않는다. */
const folded = (folder: string) => (process.platform === "win32" ? folder.toLowerCase() : folder);

/** 작업 폴더의 한때 모습. large는 커서(또는 다른 프로그램이 잡고 있어) 내용을 남기지 않은 파일과 그 크기·고친 때다. */
type Shot = { tree: string; large: Record<string, string> };
/** 바뀐 파일의 한쪽. 내용을 남기지 않았으면 크기만 있고, 그쪽에 파일이 없으면 null이다. */
type Kept = { mode: string; id: string } | { size: number } | null;
type Changed = GitCommitFile & { before: Kept; after: Kept };
type Counted = { files: Changed[]; total: number; added: number; deleted: number };
type Entry = { root: string } & Shot & Partial<Counted>;
/** endedAt이 있으면 견준 결과까지 있다. repos의 차례가 곧 그 저장소의 폴더 이름이고, 적지 못한 저장소는 null이다. */
type Turn = { v: 1; bot: string; startedAt: number; endedAt?: number; repos: (Entry | null)[] };

/** 이 차례가 고칠 수 있는 폴더. 스페이스에 작업 디렉토리가 있으면 그것, 없으면 봇의 프로젝트 폴더다. 읽기만 하는 봇은 바꾸는 것이 없다. */
export const turnFolders = (run: Pick<BotRun, "scope">, bot: Pick<NativeBot, "level" | "projectPaths"> | null): string[] => (!bot || bot.level === "read" ? [] : run.scope?.workDir ? [run.scope.workDir] : bot.projectPaths);

/**
 * 저장소 자신의 설정이 정한 필터를 끄는 환경. 봇이 고칠 수 있는 파일에 적힌 명령을 Relay가 봇의 권한 밖에서 대신 돌리지 않는다.
 * 사람이 이 PC에 설치한 필터(Git LFS)는 전역 설정에 있다. 저장소에도 같은 이름으로 적혀 있으면 전역의 것을 쓴다.
 */
async function ownFiltersOff({ root, dir, config }: Repo, signal: AbortSignal): Promise<Record<string, string>> {
  const texts = await Promise.all([config, path.join(dir, "config.worktree")].map((file) => readFile(file, "utf8").catch(() => "")));
  if (!texts.some((text) => /\[\s*(?:filter|include)/i.test(text))) return {};
  const parts = (await git(root, ["config", "-z", "--show-scope", "--get-regexp", "^filter\\..*\\.(clean|process|required)$"], { signal })).out.toString("utf8").split("\0"), own = new Map<string, Set<string>>(), usual = new Map<string, string>();
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [key = ""] = parts[i + 1]!.split("\n", 1), dot = key.lastIndexOf("."), name = key.slice(0, dot);
    if (parts[i] === "local" || parts[i] === "worktree") own.set(name, (own.get(name) ?? new Set<string>()).add(key.slice(dot + 1))); else usual.set(key, parts[i + 1]!.slice(key.length + 1));
  }
  const rows = [...own].flatMap(([name, keys]) => {
    // 빈 글로 덮어 끈다. process는 비어 있어도 정해진 것이라 clean까지 돌지 않으므로, 저장소가 적은 것만 덮는다.
    const [clean, process] = ["clean", "process"].map((key) => usual.get(`${name}.${key}`) ?? (keys.has(key) ? "" : undefined)), works = process ?? clean;
    return [["clean", clean], ["process", process], ["required", works ? usual.get(`${name}.required`) ?? "false" : "false"]].flatMap(([key, value]) => (value === undefined ? [] : [[`${name}.${key}`, value] as const]));
  });
  return Object.fromEntries([["GIT_CONFIG_COUNT", String(rows.length)], ...rows.flatMap(([key, value], at) => [[`GIT_CONFIG_KEY_${at}`, key], [`GIT_CONFIG_VALUE_${at}`, value]])]) as Record<string, string>;
}
/** 차례의 기록에 든 객체까지 읽는 환경. 저장소에 없는 객체를 원격에서 받아 오지 않는다. */
const reading = (at: string) => ({ GIT_ALTERNATE_OBJECT_DIRECTORIES: quoted(path.join(at, "objects")), GIT_NO_LAZY_FETCH: "1" });

/**
 * 지금의 작업 폴더를 남긴다. 색인과 다른 파일만 새로 적으므로 저장소의 크기와 거의 상관없다. 바뀐 것이 너무 많으면 null이다.
 * 차례의 뒤(again)는 앞에서 만든 색인에서 이어 본다. 그 사이에 바뀐 파일만 읽으면 되고, 봇이 그 사이에 무시하게 한 파일을 지운 것으로 알지 않는다.
 */
async function shoot(repo: Repo, at: string, signal: AbortSignal, again: boolean): Promise<Shot | null> {
  const { index, objects, flags, env: apart } = aside(at, repo.objects);
  await rm(`${index}.lock`, { force: true });
  await mkdir(objects, { recursive: true });
  if (!again) {
    await rm(index, { force: true });
    // 첫 커밋 전이면 색인이 아직 없다.
    await copyFile(repo.index, index).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  }
  const env = { ...apart, ...await ownFiltersOff(repo, signal) }, ask = (args: string[], input?: string) => gitText(repo.root, [...flags, ...args], { env, signal, ...(input === undefined ? {} : { input }) });
  const dirty = (await ask(["status", "--porcelain=v2", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=dirty"])).split("\0").flatMap((line) => {
    // 색인과 작업 파일이 같으면 색인에 든 것을 그대로 쓴다. 안에 든 다른 저장소는 `/`로 끝난다.
    if (line[0] === "1") return line[3] === "." ? [] : [{ file: line.split(" ").slice(8).join(" "), known: true }];
    if (line[0] === "u") return [{ file: line.split(" ").slice(10).join(" "), known: true }];
    return line[0] === "?" && !line.endsWith("/") ? [{ file: line.slice(2), known: false }] : [];
  });
  // 브랜치를 옮기거나 새로 받아 한꺼번에 바뀐 것은 저장소의 색인이 이미 안다.
  if (dirty.length > MAX_DIRTY) return again ? shoot(repo, at, signal, false) : null;
  const large: Shot["large"] = {}, left: string[] = [], taken: string[] = [];
  let bytes = 0;
  await Promise.all(dirty.map(async ({ file, known }) => {
    const full = path.join(repo.root, file), found = await lstat(full).catch(() => null);
    const fits = !found?.isFile() || (found.size <= (imageType(file) ? MAX_IMAGE : GIT_MAX_TEXT) && await readable(full));
    if (fits) { taken.push(file); if (found?.isFile()) bytes += found.size; } else { large[file] = await stampOf(repo, file); if (known) left.push(file); }
  }));
  if (bytes > MAX_BYTES) return null;
  if (left.length) await ask(["update-index", "-z", "--force-remove", "--stdin"], left.join("\0"));
  // add와 달리 폴더를 훑지 않고, 그 사이 사라진 파일이 있어도 멈추지 않는다.
  if (taken.length) await ask(["update-index", "-z", "--add", "--remove", "--replace", "--stdin"], taken.join("\0"));
  return { tree: (await ask(["write-tree", "--missing-ok"])).trim(), large };
}
/** 차례가 도는 중이라 읽는 사이에 파일이 바뀌면 실패한다. 한 번만 다시 해 본다. */
const shot = (repo: Repo, at: string, signal: AbortSignal, again = false) => shoot(repo, at, signal, again).catch((error: unknown) => { if (signal.aborted) throw error; return shoot(repo, at, signal, again); });

const sizeOf = (stamp: string) => ({ size: Number(stamp.split("-")[0]) || 0 });
async function compare(repo: Repo, at: string, before: Shot, after: Shot, signal: AbortSignal): Promise<Counted> {
  const parts = before.tree === after.tree ? [] : (await gitText(repo.root, ["diff-tree", "-r", "-z", "-M", "--raw", "--numstat", before.tree, after.tree], { env: reading(at), signal })).split("\0"), rows = new Map<string, Changed>();
  let i = 0, added = 0, deleted = 0;
  while (parts[i]?.startsWith(":")) {
    const [was = "", now = "", old = "", fresh = "", letter = ""] = parts[i]!.slice(1).split(" "), moved = letter[0] === "R", file = parts[i + (moved ? 2 : 1)]!, side = (mode: string, id: string): Kept => (/^0+$/.test(id) ? null : { mode, id });
    rows.set(file, { file, change: LETTERS[letter[0]!] ?? "modified", ...(moved ? { oldFile: parts[i + 1]! } : {}), ...(was === "160000" || now === "160000" ? { special: "submodule" as const } : {}), before: side(was, old), after: side(now, fresh) });
    i += moved ? 3 : 2;
  }
  // 이름을 바꾼 파일은 수 뒤에 두 이름이 따로 온다. 글이 아니면 수 대신 `-`다.
  for (; i < parts.length; i++) { const [more, less, name] = parts[i]!.split("\t"); added += Number(more) || 0; deleted += Number(less) || 0; if (name === "") i += 2; }
  // 내용을 남기지 않은 파일은 크기와 고친 때로 본다. 나무에는 없으므로 git은 지웠거나 새로 생긴 것으로 안다.
  for (const file of new Set([...Object.keys(before.large), ...Object.keys(after.large)])) {
    const was = before.large[file], now = after.large[file] ?? await stampOf(repo, file), row = rows.get(file);
    rows.delete(file);
    if (was === now) continue;
    const old: Kept = was ? sizeOf(was) : row?.before ?? null, fresh: Kept = after.large[file] ? sizeOf(now) : now === "-" ? null : row?.after ?? sizeOf(now);
    if (old || fresh) rows.set(file, { file, change: !old ? "added" : !fresh ? "deleted" : "modified", before: old, after: fresh });
  }
  const files = [...rows.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
  return { files: files.slice(0, GIT_MAX_FILES), total: files.length, added, deleted };
}

async function first(dir: string, folders: readonly string[], bot: string, ms: number): Promise<Turn | null> {
  const startedAt = Date.now(), signal = AbortSignal.timeout(ms), repos = new Map<string, Repo>();
  for (const found of await Promise.allSettled(folders.map(async (folder) => repoOf(localPath(folder), signal)))) if (found.status === "fulfilled") repos.set(folded(found.value.root), found.value);
  const kept = await Promise.all([...repos.values()].slice(0, MAX_REPOS).map(async (repo, at): Promise<Entry | null> => {
    try { localPath(repo.root); const now = await shot(repo, path.join(dir, String(at)), signal); return now && { root: repo.root, ...now }; } catch { return null; }
  }));
  if (!kept.some(Boolean)) { await clear(dir); return null; }
  return save(dir, { v: 1, bot, startedAt, repos: kept });
}
async function second(dir: string, turn: Turn, ms: number): Promise<Turn> {
  const signal = AbortSignal.timeout(ms);
  return { ...turn, endedAt: Date.now(), repos: await Promise.all(turn.repos.map(async (kept, at) => {
    if (!kept) return null;
    const { root, tree, large } = kept, before = { root, tree, large }, place = path.join(dir, String(at));
    try { const repo = await repoOf(root, signal), after = await shot(repo, place, signal, true); return after ? { ...before, ...await compare(repo, place, before, after, signal) } : before; } catch { return before; }
  })) };
}

const load = async (dir: string): Promise<Turn | null> => { try { return JSON.parse(await readFile(path.join(dir, FILE), "utf8")) as Turn; } catch { return null; } };
const save = async (dir: string, turn: Turn) => { await writeFile(path.join(dir, FILE), JSON.stringify(turn)); return turn; };
const clear = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 3 });
/** 바뀐 파일의 내용만 남기고, 견주는 데 쓴 나머지를 지운다. */
async function trim(dir: string, turn: Turn) {
  await Promise.all((await readdir(dir)).filter((name) => name !== FILE).map(async (name) => {
    const at = path.join(dir, name), used = new Set(turn.repos[Number(name)]?.files?.flatMap(({ before, after }) => [before, after].flatMap((side) => (side && "id" in side ? [side.id] : []))));
    if (!used.size) return clear(at);
    for (const extra of await readdir(at)) if (extra !== "objects") await clear(path.join(at, extra));
    for (const two of await readdir(path.join(at, "objects"))) for (const rest of await readdir(path.join(at, "objects", two))) if (!used.has(two + rest)) await rm(path.join(at, "objects", two, rest), { force: true });
  }));
}

type Held = { turn: Promise<Turn | null>; count: Promise<Turn | null> | null };
/** 실행기가 차례의 앞뒤를 알리는 곳. 상태는 기록 폴더에 있어, 도는 사이에 서버가 다시 떠도 이어진다. */
export class TurnWatch implements TurnWatcher {
  private readonly held = new Map<string, Held>();
  constructor(private readonly ms = LIMIT_MS) {}

  begin(dir: string, run: BotRun, bot: NativeBot | null): void {
    const folders = turnFolders(run, bot);
    // 한도에 걸렸다가 다시 도는 차례는 처음에 남긴 것과 견준다.
    if (folders.length && !this.held.has(dir) && !existsSync(path.join(dir, FILE))) this.held.set(dir, { turn: first(dir, folders, bot!.name, this.ms).catch(() => null), count: null });
  }

  /** 답이 왔다. 정리하고 끝나기를 기다리는 동안 미리 센다. */
  count(dir: string): void {
    const held = this.of(dir);
    if (held) held.count ??= held.turn.then((turn) => turn && second(dir, turn, this.ms)).catch(() => null);
  }

  /** 끝난 줄 알았는데 말을 더해 이어서 돈다. 센 것을 버린다. 다시 셀 때는 앞의 셈이 끝난 뒤에 한다(같은 색인을 쓴다). */
  again(dir: string): void {
    const held = this.held.get(dir);
    if (held?.count) Object.assign(held, { turn: Promise.all([held.turn, held.count]).then(([turn]) => turn), count: null });
  }

  /** 차례가 끝났다. 셀 것이 없으면 null이다. late면 끝난 지 오래라 지금의 파일은 이 차례의 것이 아니다. 전에 센 것이 있을 때만 그것을 쓴다. */
  finish(dir: string, { keep = false, late = false } = {}): Promise<Omit<ChatChanges, "run">[]> | null {
    const held = this.of(dir);
    if (!held) return null;
    if (!late) this.count(dir);
    const done = (held.count ?? held.turn).then(async (turn) => {
      const changed = turn?.endedAt ? turn.repos.flatMap((repo) => (repo?.total ? [{ path: repo.root, files: repo.total, added: repo.added!, deleted: repo.deleted! }] : [])) : [];
      if (turn && (keep || changed.length)) { await save(dir, turn); if (!keep) await trim(dir, turn).catch(() => { /* 남은 것은 기록과 함께 지워진다 */ }); } else await clear(dir);
      return changed;
    });
    // 끊긴 차례를 다시 확인하면 같은 기록에서 이어 센다. 이 일이 끝난 뒤의 파일을 읽는다.
    const next: Held = { turn: done.then(() => load(dir), () => load(dir)), count: null };
    this.held.set(dir, next);
    void next.turn.then(() => { if (this.held.get(dir) === next && !next.count) this.held.delete(dir); });
    return done;
  }

  private of(dir: string): Held | null {
    const held = this.held.get(dir) ?? (existsSync(path.join(dir, FILE)) ? { turn: load(dir), count: null } : null);
    if (held) this.held.set(dir, held);
    return held;
  }
}

// ── 화면이 읽는 쪽 ──

const gone = (message = "이 차례에 바뀐 파일의 기록이 남아 있지 않습니다.") => new RelayError("GIT_TURN_GONE", message, 3, 404);
async function recordOf(repo: Repo, dir: string): Promise<{ turn: Turn; at: string; record: Entry & Counted }> {
  const turn = await load(dir), index = turn?.repos.findIndex((one) => one?.files && folded(one.root) === folded(repo.root)) ?? -1;
  if (!turn?.endedAt || index < 0) throw gone();
  return { turn, at: path.join(dir, String(index)), record: turn.repos[index] as Entry & Counted };
}
export async function readTurn(repo: Repo, dir: string): Promise<GitTurn> {
  const { turn, record: { files, total, added, deleted } } = await recordOf(repo, dir);
  return { bot: turn.bot, startedAt: turn.startedAt, endedAt: turn.endedAt!, files: files.map(({ before: _, after: __, ...file }) => file), total, added, deleted };
}
/** 차례의 기록에 든 객체까지 읽는 환경 */
export const turnObjects = async (repo: Repo, dir: string) => reading((await recordOf(repo, dir)).at);
/** 파일 하나의 차례 앞과 뒤 */
export async function turnContent(repo: Repo, dir: string, file: string, signal?: AbortSignal): Promise<GitContent> {
  const { at, record } = await recordOf(repo, dir), found = record.files.find((one) => one.file === file), env = reading(at);
  if (!found) throw gone();
  const side = async (kept: Kept, name: string): Promise<GitSide> => {
    if (!kept) return { kind: "none" };
    if ("size" in kept) return { kind: "large", size: kept.size };
    if (!OID.test(kept.id)) throw gone();
    const known = found.special ? null : await git(repo.root, ["cat-file", "-s", kept.id], { env, signal });
    if (known?.code) throw gone("그때의 내용이 저장소에 남아 있지 않습니다.");
    return storedSide(repo, name, { ...kept, size: Number(known?.out ?? 0) }, signal, env);
  };
  const [before, after] = await Promise.all([side(found.before, found.oldFile ?? file), side(found.after, file)]);
  return { file, ...(found.oldFile ? { oldFile: found.oldFile } : {}), before, after, stamp: "", digest: "", whole: "state" };
}
