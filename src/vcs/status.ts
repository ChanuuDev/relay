import { copyFile, lstat, rm } from "node:fs/promises";
import path from "node:path";
import { GIT_MAX_FILES, type GitFile, type GitStatus } from "@relay/core";
import { git, gitText, LITERAL } from "./git";
import { describe, doingOf, remotesOf, type Repo } from "./repo";

/* 지금 커밋(HEAD)과 작업 파일의 차이 하나로 보이는 변경 목록. 스테이징한 것과 아닌 것을 나누지 않는다. */

type Row = Omit<GitFile, "stamp">;
export interface ParsedStatus { head: string | null; branch: string | null; upstream: GitStatus["upstream"]; stashes: number; rows: Row[] }

/** `status --porcelain=v2 -z --branch --show-stash`의 출력을 읽는다. */
export function parseStatus(text: string): ParsedStatus {
  const out: ParsedStatus = { head: null, branch: null, upstream: null, stashes: 0, rows: [] }, rows = new Map<string, Row>(), parts = text.split("\0");
  const put = (file: string, change: GitFile["change"], more: Partial<Row> = {}) => rows.set(file, { file, change, ...more });
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]!, field = line.split(" "), [x, y] = field[1] ?? "", special = field[2]?.startsWith("S") ? { special: "submodule" as const } : {};
    if (line.startsWith("# ")) {
      const value = field.slice(2).join(" ");
      if (field[1] === "branch.oid") out.head = value === "(initial)" ? null : value;
      else if (field[1] === "branch.head") out.branch = value === "(detached)" ? null : value;
      else if (field[1] === "branch.upstream") out.upstream = { name: value, ahead: 0, behind: 0, gone: true };
      else if (field[1] === "branch.ab" && out.upstream) out.upstream = { name: out.upstream.name, ahead: Number(field[2]!.slice(1)), behind: Number(field[3]!.slice(1)) };
      else if (field[1] === "stash") out.stashes = Number(field[2]);
    } else if (line[0] === "1") {
      const file = field.slice(8).join(" ");
      // 새로 올렸다가 지운 파일은 달라진 것이 없다.
      if (x === "A" && y === "D") continue;
      put(file, x === "A" || y === "A" ? "added" : x === "D" || y === "D" ? "deleted" : "modified", special);
    } else if (line[0] === "2") {
      const file = field.slice(9).join(" "), oldFile = parts[++i]!;
      if (y === "D") put(x === "C" ? file : oldFile, "deleted");
      else if (x === "C") put(file, "added");
      else put(file, "renamed", { oldFile, ...special });
    } else if (line[0] === "u") put(field.slice(10).join(" "), "conflict");
    else if (line[0] === "?") {
      const file = line.slice(2);
      if (file.endsWith("/")) put(file.slice(0, -1), "untracked", { special: "repo" });
      // 색인에서만 지운 파일은 작업 폴더에 남아 있다.
      else put(file, rows.get(file)?.change === "deleted" ? "modified" : "untracked");
    }
  }
  out.rows = [...rows.values()];
  return out;
}

const RENAME_LIMIT = 200;
/** 스테이징하지 않고 옮긴 파일은 「지움」과 「새 파일」로 나온다. 그 둘만 임시 색인에 올려 git에게 짝을 찾게 한다. 진짜 색인은 그대로다. */
async function pairRenames(repo: Repo, rows: Row[], signal?: AbortSignal): Promise<Row[]> {
  const gone = rows.filter((row) => row.change === "deleted" && !row.special), fresh = rows.filter((row) => row.change === "untracked" && !row.special);
  if (!gone.length || !fresh.length || gone.length + fresh.length > RENAME_LIMIT) return rows;
  const index = path.join(repo.dir, `relay-index-${crypto.randomUUID()}`), env = { ...LITERAL, GIT_INDEX_FILE: index };
  try {
    await copyFile(repo.index, index);
    await gitText(repo.root, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], { env, signal, input: [...gone, ...fresh].map((row) => row.file).join("\0") });
    const parts = (await gitText(repo.root, ["diff-index", "--cached", "-M", "-z", "--name-status", "HEAD"], { env, signal })).split("\0"), found = new Map<string, string>();
    const from = new Set(gone.map((row) => row.file)), to = new Set(fresh.map((row) => row.file));
    for (let i = 0; i + 1 < parts.length;) { if (/^[RC]/.test(parts[i]!)) { if (parts[i]![0] === "R" && from.has(parts[i + 1]!) && to.has(parts[i + 2]!)) found.set(parts[i + 2]!, parts[i + 1]!); i += 3; } else i += 2; }
    const used = new Set(found.values());
    return rows.flatMap((row): Row[] => (row.change === "deleted" && used.has(row.file) ? [] : row.change === "untracked" && found.has(row.file) ? [{ ...row, change: "renamed", oldFile: found.get(row.file)! }] : [row]));
  } catch { signal?.throwIfAborted(); return rows; /* 짝을 못 찾을 뿐이다 */ } finally { await rm(index, { force: true }); await rm(`${index}.lock`, { force: true }); }
}

/** 작업 파일의 크기와 고친 시각. 없으면 "-" */
export async function stampOf(repo: Repo, file: string): Promise<string> {
  try { const found = await lstat(path.join(repo.root, file)); return found.isDirectory() ? "dir" : `${found.size}-${Math.round(found.mtimeMs)}`; } catch { return "-"; }
}

/** 원격 브랜치와의 차이. git은 첫 커밋 전이거나 원격 브랜치가 없으면 알려 주지 않아, 그때만 따로 본다. */
async function upstreamOf({ root }: Repo, { head, upstream }: ParsedStatus, signal?: AbortSignal): Promise<GitStatus["upstream"]> {
  if (!upstream?.gone) return upstream;
  // 빈 저장소를 복제한 뒤 다른 곳에서 먼저 보냈으면 그 커밋이 모두 가져올 것이다.
  const theirs = head ? null : await git(root, ["rev-list", "--count", "@{upstream}"], { signal });
  if (theirs?.code === 0) return { name: upstream.name, ahead: 0, behind: Number(theirs.out.toString("utf8")) };
  // 원격 브랜치가 하나도 없으면 지워진 것이 아니라 아직 아무것도 보내지 않은 것이다.
  return (await git(root, ["for-each-ref", "--count=1", "refs/remotes"], { signal })).out.length ? upstream : null;
}

/** bots는 이 저장소에서 지금 일하는 봇의 이름이다. git이 아니라 부른 쪽(api.ts)이 안다. */
export async function readStatus(repo: Repo, signal?: AbortSignal, bots: string[] = []): Promise<GitStatus> {
  const from = performance.now(), remotes = await remotesOf(repo, signal);
  const parsed = parseStatus(await gitText(repo.root, ["status", "--porcelain=v2", "-z", "--branch", "--show-stash", "--untracked-files=all", "--find-renames"], { signal }));
  const rows = (parsed.head ? await pairRenames(repo, parsed.rows, signal) : parsed.rows).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)), shown = rows.slice(0, GIT_MAX_FILES), files: GitFile[] = [];
  for (let i = 0; i < shown.length; i += 64) files.push(...await Promise.all(shown.slice(i, i + 64).map(async (row) => ({ ...row, stamp: await stampOf(repo, row.file) }))));
  return { repo: describe(repo, parsed.head, parsed.branch), upstream: await upstreamOf(repo, parsed, signal), files, total: rows.length, stashes: parsed.stashes, remotes, doing: await doingOf(repo, signal), bots, took: Math.round(performance.now() - from) };
}
