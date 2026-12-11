import { readdirSync, statSync, type Dirent } from "node:fs";
import path from "node:path";
import type { ChatFileHit, ChatFilesResponse } from "@relay/core";
import { RelayError } from "../../errors";

/*
 * 채팅의 `@`: 봇의 작업 폴더에서 파일과 폴더를 찾는다. 작업 폴더는 봇에게 허락한 폴더들이고, 없으면 봇의 집 폴더다.
 * Git 저장소면 Git이 아는 파일(무시하는 파일은 뺀다)을, 아니면 폴더를 훑은 것을 목록으로 삼는다.
 */

const LIMIT = 40;
const CACHE_MS = 30_000;
const GIT_WAIT_MS = 6_000;
const MAX_FILES = 60_000;
const MAX_WALK = 20_000;
const MAX_WALK_MS = 1_500;
const MAX_DEPTH = 8;
const MAX_QUERY = 300;
/** 훑을 때 들어가지 않는 폴더. */
const SKIP = new Set(["node_modules", ".git", ".hg", ".svn", "dist", "build", "out", "target", ".next", ".nuxt", ".cache", ".venv", "venv", "__pycache__", "vendor", ".gradle", ".idea", "coverage"]);
/** 첫 화면에 보이지 않는 것. 이름을 치면 나온다. */
const QUIET = new Set([...SKIP, "$RECYCLE.BIN", "System Volume Information"]);

const collator = new Intl.Collator("ko-KR", { numeric: true, sensitivity: "base" });
const slashed = (value: string) => value.replaceAll("\\", "/");

type Entry = { rel: string; name: string; low: string; lowName: string; directory: boolean };
type Root = { path: string; label: string; entries: Entry[] };

const cache = new Map<string, { at: number; files: Promise<string[]> }>();

async function gitFiles(root: string): Promise<string[] | null> {
  try {
    const child = Bun.spawn(["git", "-C", root, "-c", "core.quotepath=off", "ls-files", "-co", "--exclude-standard", "-z"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* 이미 끝났다 */ } }, GIT_WAIT_MS);
    try {
      const output = await new Response(child.stdout).text();
      return await child.exited === 0 ? output.split("\0").filter(Boolean).slice(0, MAX_FILES) : null;
    } finally { clearTimeout(timer); }
  } catch { return null; }
}

/** Git을 쓰지 않는 폴더를 훑는다. 가까운 것부터 보고, 너무 크거나 오래 걸리면 거기까지만 본다. */
function walk(root: string): string[] {
  const found: string[] = [];
  const started = Date.now();
  let layer = [""];
  for (let depth = 0; depth < MAX_DEPTH && layer.length; depth += 1) {
    const next: string[] = [];
    for (const folder of layer) {
      if (found.length >= MAX_WALK || Date.now() - started > MAX_WALK_MS) return found;
      let entries: Dirent[];
      try { entries = readdirSync(path.join(root, folder), { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        const rel = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.isDirectory()) { if (!SKIP.has(entry.name)) next.push(rel); }
        else if (entry.isFile()) found.push(rel);
      }
    }
    layer = next;
  }
  return found;
}

function filesOf(root: string): Promise<string[]> {
  const held = cache.get(root);
  if (held && Date.now() - held.at < CACHE_MS) return held.files;
  const files = gitFiles(root).then((listed) => listed ?? walk(root));
  cache.set(root, { at: Date.now(), files });
  for (const [key, value] of cache) if (Date.now() - value.at >= CACHE_MS) cache.delete(key);
  return files;
}

/** 파일 목록에 그 위의 폴더들을 더한다. */
function entriesOf(files: readonly string[]): Entry[] {
  const folders = new Set<string>();
  for (const file of files) for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1)) { const folder = file.slice(0, at); if (folders.has(folder)) break; folders.add(folder); }
  const entry = (rel: string, directory: boolean): Entry => { const name = rel.slice(rel.lastIndexOf("/") + 1); return { rel, name, low: rel.toLowerCase(), lowName: name.toLowerCase(), directory }; };
  return [...[...folders].map((rel) => entry(rel, true)), ...files.map((rel) => entry(rel, false))];
}

/** 글자가 차례로 들어 있는지(`cwin` → `chat-window`). 들어 있으면 얼마나 흩어졌는지를 돌려준다. */
function scattered(query: string, target: string): number | null {
  let at = -1; let first = -1;
  for (const char of query) { at = target.indexOf(char, at + 1); if (at < 0) return null; if (first < 0) first = at; }
  return at - first + 1 - query.length;
}

/** 얼마나 잘 맞는지. 맞지 않으면 null이고, 작을수록 잘 맞는다. */
export function fileScore(query: string, entry: Pick<Entry, "low" | "lowName" | "rel">): number | null {
  const depth = entry.rel.split("/").length;
  const tail = Math.min(entry.rel.length, 200) / 200 + depth / 20;
  if (query.includes("/")) {
    if (entry.low === query) return tail;
    if (entry.low.startsWith(query)) return 10 + tail;
    if (entry.low.endsWith(`/${query}`)) return 15 + tail;
    const at = entry.low.indexOf(query);
    if (at >= 0) return 20 + tail;
    const spread = scattered(query, entry.low);
    return spread === null ? null : 60 + Math.min(spread, 40) / 2 + tail;
  }
  if (entry.lowName === query) return tail;
  if (entry.lowName.replace(/\.[^.]+$/, "") === query) return 4 + tail;
  if (entry.lowName.startsWith(query)) return 10 + tail;
  const at = entry.lowName.indexOf(query);
  // `window`로 `chat-window.tsx`를 찾는 것처럼 낱말 첫머리에 맞으면 앞에 둔다.
  if (at > 0) return (/[-_. ]/.test(entry.lowName[at - 1]!) ? 18 : 24) + tail;
  if (entry.low.includes(query)) return 34 + tail;
  const spread = scattered(query, entry.lowName);
  if (spread !== null) return 50 + Math.min(spread, 40) / 2 + tail;
  const wide = query.length >= 3 ? scattered(query, entry.low) : null;
  return wide !== null && wide <= query.length * 3 ? 75 + wide / 4 + tail : null;
}

const exists = (target: string): "file" | "directory" | null => { try { const stats = statSync(target); return stats.isDirectory() ? "directory" : stats.isFile() ? "file" : null; } catch { return null; } };

/** 작업 폴더가 여럿이면 상대 경로 앞에 붙일 짧은 이름. 이름이 같은 폴더가 있으면 위 폴더까지 적는다. */
function labelsOf(roots: readonly string[]): string[] {
  const names = roots.map((root) => path.basename(root) || slashed(root));
  return names.map((name, index) => (names.filter((item) => item.toLowerCase() === name.toLowerCase()).length > 1 ? `${path.basename(path.dirname(roots[index]!))}/${name}` : name));
}

/** 폴더 안의 것들(폴더 먼저). */
function listInside(folder: string, at: (name: string) => string, filter: string): ChatFileHit[] {
  let entries: Dirent[];
  try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return []; }
  const low = filter.toLowerCase();
  return entries
    .map((entry) => ({ name: entry.name, directory: entry.isDirectory() || (entry.isSymbolicLink() && exists(path.join(folder, entry.name)) === "directory") }))
    .filter((entry) => (low ? entry.name.toLowerCase().includes(low) : !QUIET.has(entry.name) && !entry.name.startsWith(".")))
    .sort((a, b) => Number(b.directory) - Number(a.directory)
      || Number(b.name.toLowerCase().startsWith(low)) - Number(a.name.toLowerCase().startsWith(low)) || collator.compare(a.name, b.name))
    .map((entry) => ({ kind: entry.directory ? "directory" as const : "file" as const, name: entry.name, path: path.join(folder, entry.name), at: at(entry.name) }));
}

const cut = (items: ChatFileHit[], inside?: ChatFileHit): ChatFilesResponse => ({ schemaVersion: 1, items: items.slice(0, LIMIT), truncated: items.length > LIMIT, ...(inside ? { inside } : {}) });

/** 봇의 작업 폴더에서 query로 찾는다. 비어 있으면 첫 층을, `폴더/`로 끝나면 그 폴더 안을 보인다. */
export async function findBotFiles(folders: readonly string[], rawQuery: string): Promise<ChatFilesResponse> {
  if (rawQuery.length > MAX_QUERY || /[\x00-\x1f]/.test(rawQuery)) throw new RelayError("INVALID_ARGUMENT", "찾는 글이 너무 깁니다.");
  const query = slashed(rawQuery).replace(/^\.\//, "").replace(/\/{2,}/g, "/");
  const alive = folders.filter((folder) => exists(folder) === "directory");
  const labels = labelsOf(alive);
  const many = alive.length > 1;
  const roots: Root[] = alive.map((root, index) => ({ path: root, label: many ? labels[index]! : "", entries: [] }));
  const at = (root: Root, rel: string) => (root.label ? `${root.label}/${rel}` : rel);

  if (!query) {
    // 작업 폴더가 여럿이면 그 폴더들부터 보인다. 하나면 그 안을 본다.
    if (many) return cut(roots.map((root) => ({ kind: "directory", name: root.label, path: root.path, at: root.label })));
    return cut(roots.flatMap((root) => listInside(root.path, (name) => name, "")));
  }

  // `src/web/`처럼 실제로 있는 폴더를 다 쳤으면 그 안을 보인다(이름을 더 치면 그 안에서 거른다).
  const slash = query.lastIndexOf("/");
  if (slash > 0) {
    const folder = query.slice(0, slash);
    const rest = query.slice(slash + 1);
    for (const root of roots) {
      const rel = root.label ? (folder.toLowerCase() === root.label.toLowerCase() ? "" : folder.toLowerCase().startsWith(`${root.label.toLowerCase()}/`) ? folder.slice(root.label.length + 1) : null) : folder;
      if (rel === null || rel.split("/").includes("..")) continue;
      const target = path.join(root.path, rel);
      if (exists(target) !== "directory") continue;
      const items = listInside(target, (name) => at(root, rel ? `${rel}/${name}` : name), rest);
      if (items.length || !rest) return cut(items, { kind: "directory", name: path.basename(target), path: target, at: rel ? at(root, rel) : root.label });
    }
  }

  const scored: { hit: ChatFileHit; score: number }[] = [];
  const low = query.toLowerCase().replace(/\/$/, "");
  await Promise.all(roots.map(async (root) => { root.entries = entriesOf(await filesOf(root.path)); }));
  for (const root of roots) {
    const prefix = root.label ? `${root.label.toLowerCase()}/` : "";
    const own = prefix && low.startsWith(prefix) ? low.slice(prefix.length) : low;
    for (const entry of root.entries) {
      const score = fileScore(own, entry);
      if (score !== null) scored.push({ score: score + (entry.directory ? 0.5 : 0), hit: { kind: entry.directory ? "directory" : "file", name: entry.name, path: path.join(root.path, entry.rel), at: at(root, entry.rel) } });
    }
  }
  scored.sort((a, b) => a.score - b.score || collator.compare(a.hit.at, b.hit.at));
  // 지웠지만 아직 커밋하지 않은 파일은 Git 목록에 남아 있다.
  const items: ChatFileHit[] = [];
  for (const { hit } of scored) { if (items.length > LIMIT) break; if (exists(hit.path) === hit.kind) items.push(hit); }
  return cut(items);
}

/** 시험용: 붙들고 있던 목록을 버린다. */
export const forgetBotFiles = () => cache.clear();
