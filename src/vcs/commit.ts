import { existsSync } from "node:fs";
import { copyFile, lstat, rm } from "node:fs/promises";
import path from "node:path";
import { applySelection, RelayError, type GitAction, type GitPick, type GitRun } from "@relay/core";
import { readContent, WORK } from "./content";
import { listOf } from "./discard";
import { git, gitError, gitFail, gitText, LITERAL, telling, type GitCall } from "./git";
import { devices, ignoredOf, readable } from "./guard";
import { hasHook, headOf, stateOf, type Repo } from "./repo";
import { stampOf } from "./status";

/*
 * 고른 파일과 고른 줄만 커밋한다. 색인의 사본을 「지금 커밋(HEAD) + 고른 것」으로 만들어 커밋하고, 끝난 뒤 진짜 색인에서 커밋한 경로만 맞춘다.
 * 그래서 고르지 않은 변경과 사용자가 미리 스테이징한 것이 그대로 남고, 훅은 고른 것만 본다. 커밋이 만들어지기 전에 멈추면 아무것도 바뀌지 않는다.
 * 커밋한 뒤에 도는 훅(post-commit)이 커밋을 더 만들거나 그때 멈출 수 있어, 우리가 만든 커밋을 찾아 거기까지는 끝난 것으로 다룬다.
 */
/** 일을 하는 동안 쓰는 것. 실행(runs.ts)이 signal과 say를 주고, api.ts가 ask를 더한다. */
export interface Job { signal?: AbortSignal; /** 실행 기록에 남길 말과 git의 출력 */ say?: (text: string) => unknown; /** 이 PC 앞의 사람이 눌러, 로그인이나 서명의 암호를 창으로 물어도 된다 */ ask?: boolean }
const COMMIT_MS = 30 * 60_000, HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg"];
/** 훅이 도는 커밋을 멈출 때에 대비해 남겨 둘 고르지 않은 변경의 한도 */
const HOLD_BYTES = 64 * 1024 * 1024, HOLD_FILES = 2_000;

/** 색인이 지금 커밋과 다른 이름마다 [커밋의 것, 색인의 것]. 각각 `<모드> <객체>`이고, 그쪽에 없으면 0으로 시작한다. */
async function stagedOf({ root }: Repo, head: string | null, call: GitCall): Promise<Map<string, [theirs: string, ours: string]>> {
  const out = new Map<string, [string, string]>();
  if (!head) {
    for (const line of (await gitText(root, ["ls-files", "-s", "-z"], call)).split("\0")) { const [, mode, id, file] = /^(\d+) (\w+) \d\t([^]+)$/.exec(line) ?? []; if (file) out.set(file, [`0 ${"0".repeat(id!.length)}`, `${mode} ${id}`]); }
    return out;
  }
  const parts = (await gitText(root, ["diff-index", "--cached", "--raw", "-z", "--no-renames", "--ignore-submodules=none", head], call)).split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) { const [was, now, old, id] = parts[i]!.slice(1).split(" "); out.set(parts[i + 1]!, [`${was} ${old}`, `${now} ${id}`]); }
  return out;
}

/**
 * 색인의 사본(index)을 「지금 커밋 + 통째로 고른 파일의 지금 모습」으로 만들고, 거기에 들어간 이름을 돌려준다.
 * 지금 커밋이 아니라 색인에서 시작한다. Windows의 실행 권한, 대소문자만 바꾼 이름, 무시하는데도 더한 파일은 색인에만 있어 작업 폴더로는 알 수 없다.
 */
async function takeWhole(repo: Repo, head: string | null, picks: readonly GitPick[], index: { GIT_INDEX_FILE: string }, signal?: AbortSignal): Promise<Set<string>> {
  const call = { env: { ...LITERAL, ...index }, signal }, was = await stagedOf(repo, head, call), old = picks.flatMap((pick) => pick.oldFile ?? []), mine = new Set([...old, ...picks.map((pick) => pick.file)]);
  // 색인에서만 빼고 무시하게 한 파일(git rm --cached)은 작업 폴더에 남아 있어도 지운 것이다.
  const left = picks.filter(({ file, stamp }) => stamp !== "-" && was.get(file)?.[1].startsWith("0")).map((pick) => pick.file), ignored = new Set(left.length ? await ignoredOf(repo, left, index) : []);
  // 폴더는 하위 모듈일 때만 올린다. 아니면 파일이 있던 자리에 폴더가 생긴 것이고, 올리면 고르지 않은 안의 파일까지 들어간다.
  const modules = new Set(picks.some(({ stamp }) => stamp === "dir") ? (await gitText(repo.root, ["ls-files", "-s", "-z"], call)).split("\0").flatMap((line) => (line.startsWith("160000 ") ? [line.slice(line.indexOf("\t") + 1)] : [])) : []);
  const gone = ({ file, stamp }: GitPick) => stamp === "-" || ignored.has(file) || (stamp === "dir" && !modules.has(file));
  // 옮긴 파일의 옛 이름은 그 자리에 무엇이 있든 뺀다. 다시 만든 파일은 따로 고르고, 대소문자만 바꾼 이름은 Windows에서 옛 이름으로도 보인다.
  const out = [...old, ...picks.filter(gone).map((pick) => pick.file)], here = picks.filter((pick) => !gone(pick)).map((pick) => pick.file);
  if (out.length) await gitText(repo.root, ["update-index", "-z", "--force-remove", "--stdin"], { ...call, input: out.join("\0") });
  if (here.length) try { await gitText(repo.root, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], { ...call, long: true, ms: COMMIT_MS, input: here.join("\0") }); } catch (error) {
    // git은 읽지 못하는 파일을 처음 만나면 멈춘다. 하나씩 알게 되지 않도록 모두 찾아 알린다.
    const { code, details } = error as RelayError, stuck = code !== "GIT_LOCKED" ? [] : (await Promise.all(here.map(async (file) => { const at = path.join(repo.root, file); return (await lstat(at).catch(() => null))?.isFile() && !await readable(at) ? [file] : []; }))).flat();
    throw stuck.length ? gitFail("GIT_LOCKED", { ...details, files: stuck.slice(0, 20) }) : error;
  }

  // 고르지 않은 것은 지금 커밋의 것으로 돌려놓는다. 고른 것을 올리며 함께 바뀐 이름(폴더가 된 파일, 대소문자가 다른 폴더의 새 파일)은 고른 것이다.
  const now = await stagedOf(repo, head, call), rows: string[] = [];
  for (const [file, [theirs, ours]] of now) if (mine.has(file) || was.get(file)?.[1] !== ours) mine.add(file); else rows.push(`${theirs}\t${file}\0`);
  // Windows의 작업 폴더에는 실행 권한이 없다. 스테이징하지 않고 옮긴 파일은 옛 이름의 것을 잇는다.
  if (process.platform === "win32") for (const { file, oldFile } of picks) {
    const ours = now.get(file)?.[1];
    if (oldFile && !was.has(file) && ours?.startsWith("100644") && now.get(oldFile)?.[0].startsWith("100755")) rows.push(`${ours.replace("100644", "100755")}\t${file}\0`);
  }
  if (rows.length) await gitText(repo.root, ["update-index", "-z", "--index-info"], { ...call, input: rows.join("") });
  return mine;
}

/** 고르지 않은 변경을 남겨 두는 부분(discard.ts의 hold). 돌려받은 것을 부르면 그 사이 달라진 파일을 id로 되살릴 수 있게 기억하고 그 이름을 준다. */
export interface Undo { id: string; hold(names: readonly string[]): Promise<() => Promise<string[]>> }
type Made = Pick<GitRun, "discard" | "note"> & { commit: string };

export async function commitPicks(repo: Repo, action: Extract<GitAction, { do: "commit" }>, { signal, say, ask }: Job = {}, undo?: Undo): Promise<Made> {
  if (stateOf(repo)) throw gitFail("GIT_CONFLICT");
  const { amend, files, message } = action, before = await headOf(repo), whole = files.filter((pick) => !pick.lines);
  if (before !== action.head || (amend && !before)) throw gitFail("GIT_CHANGED");
  const unusable = devices(files.flatMap((pick) => (pick.stamp === "-" ? [] : [pick.file])));
  if (unusable.length) throw new RelayError("INVALID_ARGUMENT", `Windows에서 쓸 수 없는 이름이라 Git이 커밋하지 못하는 파일이 있습니다: ${listOf(unusable)}. 고른 것에서 빼고 다시 커밋해 주세요.`, 2, 400);
  const unchanged = async (picks: readonly GitPick[]) => {
    const moved = (await Promise.all(picks.map(async (pick) => ((await stampOf(repo, pick.file)) === pick.stamp ? [] : [pick.file])))).flat();
    if (moved.length) throw gitFail("GIT_CHANGED", { files: moved.slice(0, 20) });
  };
  await unchanged(files);
  // 스태시를 꺼내다 난 충돌은 하던 일 없이 색인에만 남는다. 풀지 않은 파일은 충돌 표시째 커밋되므로 막는다.
  const torn = new Set((await gitText(repo.root, ["diff", "--name-only", "--diff-filter=U", "-z"], { env: LITERAL, signal })).split("\0")), stuck = files.map((pick) => pick.file).filter((file) => torn.has(file));
  if (stuck.length) throw gitFail("GIT_CONFLICT", { files: stuck.slice(0, 20) });

  const index = path.join(repo.dir, `relay-index-${crypto.randomUUID()}`), env = { GIT_INDEX_FILE: index }, call = { env: { ...LITERAL, ...env }, signal };
  try {
    if (existsSync(repo.index)) await copyFile(repo.index, index);
    const mine = await takeWhole(repo, before, whole, env, signal), rows: string[] = [];
    for (const pick of files) if (pick.lines) {
      const pair = await readContent(repo, { file: pick.file, oldFile: pick.oldFile, before: before!, after: WORK }, signal);
      const text = pair.whole === null && pair.digest === pick.lines.digest && pair.before.kind === "text" && pair.after.kind === "text" ? applySelection(pair.before.text, pair.after.text, pick.lines.ranges) : null;
      if (text === null) throw gitFail("GIT_CHANGED", { files: [pick.file] });
      // 저장소에 든 글의 줄바꿈으로 되돌려 필터 없이 넣는다. 작업 파일의 줄바꿈(CRLF)이 저장소에 섞이지 않는다.
      const eol = pair.before.kind === "text" && pair.before.eol === "crlf" ? "\r\n" : "\n";
      const blob = (await gitText(repo.root, ["hash-object", "-w", "--stdin", "--no-filters"], { signal, input: text.replaceAll("\n", eol) })).trim();
      if (pick.oldFile && !mine.has(pick.oldFile)) { mine.add(pick.oldFile); rows.push(`0 ${"0".repeat(blob.length)}\t${pick.oldFile}\0`); }
      mine.add(pick.file); rows.push(`${pair.mode ?? "100644"} ${blob}\t${pick.file}\0`);
    }
    if (rows.length) await gitText(repo.root, ["update-index", "-z", "--index-info"], { ...call, input: rows.join("") });
    // 처음 확인한 뒤 색인에 올리기까지 사이에 바뀐 파일은 화면에서 보지 못한 내용이다. 줄을 고른 파일은 읽은 글을 견주었다.
    await unchanged(whole);
    // 고르지 않은 것이 하나라도 남았으면 커밋하지 않는다.
    const staged = [...(await stagedOf(repo, before, call)).keys()], extra = staged.filter((file) => !mine.has(file));
    if (extra.length) throw gitFail("GIT_FAILED", { detail: `고르지 않은 파일을 빼지 못해 커밋하지 않았습니다: ${listOf(extra)}` });
    if (!amend && !staged.length) throw gitFail("GIT_NOTHING");

    await say?.("커밋을 만듭니다.\n");
    await indexFree(repo, signal);
    // 남기지 못해도 커밋은 한다. 훅이 도는 동안 멈췄을 때 되살릴 길이 없을 뿐이다.
    const lost = undo && await hasHook(repo, HOOKS) ? await looseOf(repo, call).then(undo.hold).catch(() => null) : null, parents = amend ? await parentsOf(repo, before!) : before ?? "";
    if (await headOf(repo) !== before) throw gitFail("GIT_CHANGED");
    let text = "", failure: RelayError | null = null;
    try {
      const reply = await git(repo.root, ["commit", "--cleanup=whitespace", "-F", "-", ...(amend ? ["--amend"] : [])], { env, signal, ask, long: true, ms: COMMIT_MS, input: message, onText: say });
      text = reply.out.toString("utf8");
      if (reply.code !== 0) failure = gitError(reply);
    } catch (error) { failure = error as RelayError; }
    const stopped = failure?.code === "GIT_CANCELLED" || failure?.code === "GIT_TIMEOUT", away = stopped ? await lost?.() ?? [] : [], notes = away.length ? [`훅이 잠깐 치워 둔 변경이 제자리로 돌아오지 않았습니다: ${listOf(away)}`] : [];
    const left = () => ({ ...(away.length ? { discard: undo!.id } : {}), ...(notes.length ? { note: notes.join("\n") } : {}) });

    const commit = await madeOf(repo, text, env, before, parents);
    if (!commit) {
      const error = failure ?? gitFail("GIT_FAILED");
      throw error.code === "GIT_FAILED" && await hasHook(repo, HOOKS) ? gitFail("GIT_HOOK", error.details) : telling(error, left());
    }
    const yielded = await yieldTo(repo, commit, parents, amend);
    if (yielded) throw gitFail("GIT_CHANGED");
    if (yielded === null) notes.push("커밋하는 사이에 다른 커밋이 끼어들었습니다. 그 커밋의 내용이 되돌려졌을 수 있으니 이력을 확인해 주세요.");
    if (failure) notes.push(stopped ? "멈추기 전에 커밋이 만들어졌습니다. 커밋한 뒤에 도는 훅은 끝까지 돌지 않았습니다." : `커밋은 만들어졌지만 뒤처리를 끝내지 못했습니다. ${failure.message}`);
    if (!await settleIndex(repo, before, commit, signal)) notes.push("다른 Git 작업이 끝나지 않아 스테이징 상태가 앞 커밋에 머물러 있습니다. 그 작업이 끝난 뒤 터미널에서 git reset을 한 번 해 주세요.");
    return { commit, ...left() };
  } finally { await rm(index, { force: true }); await rm(`${index}.lock`, { force: true }); }
}

const pause = (ms: number) => new Promise((go) => setTimeout(go, ms));
/** 다른 git이 색인을 잡고 있으면 잠깐 기다린다. 잡힌 채로 커밋하면 끝난 뒤에 색인을 맞추지 못한다. */
async function indexFree({ index }: Repo, signal?: AbortSignal): Promise<void> {
  for (let tried = 1; existsSync(`${index}.lock`); tried++) {
    if (tried > 6) throw gitFail("GIT_BUSY", { detail: `Unable to create '${index}.lock': File exists.` });
    await pause(250 * tried);
    if (signal?.aborted) throw gitFail("GIT_CANCELLED");
  }
}
/** 훅이 부르는 도구(pre-commit, lint-staged 등)가 잠깐 치웠다가 되돌려 놓을, 고르지 않은 변경. 아주 크거나 다른 프로그램이 잡고 있어 읽을 수 없는 파일은 뺀다. */
async function looseOf({ root }: Repo, call: GitCall): Promise<string[]> {
  const names = (await gitText(root, ["diff", "--name-only", "-z", "--ignore-submodules"], call)).split("\0").filter(Boolean).slice(0, HOLD_FILES), out: string[] = [];
  let room = HOLD_BYTES;
  for (const file of names) {
    const at = path.join(root, file), found = await lstat(at).catch(() => null);
    if (!found || found.isDirectory() || found.size > room || (found.isFile() && !await readable(at))) continue;
    room -= found.size; out.push(file);
  }
  return out;
}
const parentsOf = async ({ root }: Repo, commit: string) => (await gitText(root, ["rev-list", "--parents", "-n", "1", commit, "--"])).trim().split(" ").slice(1).join(" ");
/** 방금 만든 커밋. 커밋한 뒤에 도는 훅이 그 위에 더 커밋하거나 그 훅이 도는 동안 멈췄을 수 있어, 지금 커밋(HEAD)이라고 여기지 않는다. 만들지 못했으면 null이다. */
async function madeOf({ root }: Repo, text: string, index: { GIT_INDEX_FILE: string }, before: string | null, parents: string): Promise<string | null> {
  const ask = async (args: string[], env = {}) => { const reply = await git(root, args, { env }); return reply.code === 0 ? reply.out.toString("utf8").trim() : ""; };
  // 끝까지 갔으면 git이 적어 준다: [main 1a2b3c4] 제목
  const short = /^\[(?:detached HEAD|\S+)(?: \(root-commit\))? ([0-9a-f]{4,64})\] /m.exec(text)?.[1];
  if (short) return await ask(["rev-parse", "-q", "--verify", `${short}^{commit}`]) || null;
  // 아니면 올린 그대로를 담은 커밋이 있는지 본다.
  const tree = await ask(["write-tree"], index), recent = tree ? await ask(["log", "-n", "20", "--no-show-signature", "--format=%H %T %P", "HEAD", "--"]) : "";
  return recent.split("\n").map((row) => row.split(" ")).find(([id, at, ...up]) => id !== before && at === tree && up.join(" ") === parents)?.[0] || null;
}

/**
 * 마지막 확인과 커밋 사이의 짧은 틈에 다른 커밋이 끼어들었는지 본다. 끼어들었으면 우리 커밋(ours)은 그 전의 내용으로 만든 것이라 끼어든 것을 되돌려 버린다. parents는 우리 커밋에 있어야 할 부모다.
 * 이때는 HEAD를 끼어든 커밋으로 돌려놓고 true를 준다. 우리 커밋은 다시 만들면 된다. 이미 그 뒤로 더 나아갔으면 건드리지 않고 null을 준다.
 */
export async function yieldTo(repo: Repo, ours: string, parents: string, amend: boolean): Promise<boolean | null> {
  const found = await parentsOf(repo, ours);
  if (found === parents) return false;
  if (await headOf(repo) !== ours) return null;
  const other = amend ? (await gitText(repo.root, ["rev-parse", "--verify", "HEAD@{1}"])).trim() : found.split(" ")[0]!;
  await gitText(repo.root, ["update-ref", "-m", "relay: keep the commit made in between", "HEAD", other, ours], { long: true });
  return true;
}

/** 진짜 색인에서 커밋한 경로만 새 커밋에 맞춘다. 맞추지 않으면 다음에 터미널에서 하는 커밋이 이 커밋을 되돌린다. 다른 git이 색인을 잡고 있으면 놓을 때까지 1분쯤 기다리고, 사람이 멈췄으면 조금만 기다린다. */
async function settleIndex(repo: Repo, before: string | null, commit: string, signal?: AbortSignal): Promise<boolean> {
  const paths = await gitText(repo.root, before ? ["diff-tree", "-r", "-z", "--name-only", "--no-renames", before, commit] : ["ls-tree", "-r", "-z", "--name-only", "--full-tree", commit]);
  for (let tried = 1; paths; tried++) {
    const reply = await git(repo.root, ["reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"], { env: LITERAL, long: true, input: paths });
    if (reply.code === 0) break;
    if (gitError(reply).code !== "GIT_BUSY" || tried > (signal?.aborted ? 6 : 34)) return false;
    await pause(Math.min(250 * tried, 2_000));
  }
  return true;
}
