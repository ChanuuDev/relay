import { existsSync } from "node:fs";
import path from "node:path";
import { hasMarks, RelayError, type GitAction, type GitConflict, type GitRun, type GitSide } from "@relay/core";
import type { Job } from "./commit";
import { decodeText, encodeText, readText, storedSide, SUBMODULE, workingSide } from "./content";
import { listOf, type Discards } from "./discard";
import { git, gitFail, gitText, LITERAL, telling } from "./git";
import { between, changedIn, ensureClear, ensureWritable, incoming, inTheWay, noted, warned } from "./guard";
import { branchOf, doingOf, hasHook, headOf, restOf, startOf, stateOf, toolOf, type Repo } from "./repo";
import { stampOf } from "./status";

/* 브랜치를 합치거나 다시 얹고, 커밋을 가져오거나 되돌린다. 그러다 충돌하면 파일마다 풀어 이어 가거나, 건너뛰거나, 그만둔다.
   멈춘 자리는 저장소에 남는다. 화면을 닫거나 Relay를 다시 켜도 거기서 이어진다. 작업 파일을 바꾸는 일이라 시작하면 도중에 끊지 않는다.
   그래서 바꿀 파일이 잡혀 있거나 덮이면 안 되는지는 시작하기 전에 본다(guard.ts). */

export type MergeAction = Extract<GitAction, { do: "merge" | "rebase" | "cherry-pick" | "revert" | "resolve" | "unresolve" | "continue" | "skip" | "abort" }>;
type Done = Pick<GitRun, "commit" | "count" | "note" | "discard">;

/** 시간이 다 되면 반쯤 바뀐 채 끊기므로 넉넉히 준다. */
const SLOW_MS = 60 * 60_000, HOOKS = ["pre-merge-commit", "pre-commit", "prepare-commit-msg", "commit-msg"];
const codeOf = (error: unknown) => (error instanceof RelayError ? error.code : null);
/** 이름이 NUL로 나뉘어 나오는 목록 */
const listed = async ({ root }: Repo, [name, ...rest]: [string, ...string[]], signal?: AbortSignal) => (await gitText(root, [name, "-z", ...rest], { env: LITERAL, signal })).split("\0").filter(Boolean);
/** `ls-files -u`와 `--resolve-undo`가 적는 줄: 모드, 해시, 번호, 이름 */
const entry = (row: string) => { const [, mode, id, at, file] = /^(\d+) (\w+) (\d)\t([^]*)$/.exec(row)!; return { mode: mode!, id: id!, at: at!, file: file! }; };
/** 아직 풀지 않은 파일 */
const tornOf = async (repo: Repo) => [...new Set((await listed(repo, ["ls-files", "-u"])).map((row) => entry(row).file))];

/** id는 이 실행의 번호다. 지워지는 변경을 남기면 이 번호로 되살린다. */
export async function combine(repo: Repo, id: string, action: MergeAction, job: Required<Omit<Job, "ask">> & Pick<Job, "ask">, discards: Discards): Promise<Done> {
  let told = "";
  const run = async (...args: string[]) => {
    try { return await gitText(repo.root, args, { long: true, ms: SLOW_MS, onText: (text) => { told += text; job.say(text); }, ask: job.ask }); } catch (error) {
      // 훅이 막으면 git은 커밋하지 않았다고만 하고 하던 자리에 멈춘다.
      const { details } = error as RelayError;
      if (codeOf(error) === "GIT_FAILED" && (/hook refused/.test(String(details?.detail)) || (stateOf(repo) && !(await tornOf(repo)).length && await hasHook(repo, HOOKS)))) throw gitFail("GIT_HOOK", details);
      throw codeOf(error) === "GIT_LOCKED" ? error : telling(error, noted(warned(told)));
    }
  };
  /** 남는 변경이 없는 커밋은 건너뛰며 끝까지 간다. 건너뛴 수를 돌려준다. */
  const through = async (tool: string, ...args: string[]): Promise<number> => {
    try { await run(tool, ...args); return 0; } catch (error) {
      if (codeOf(error) !== "GIT_NOTHING") throw error;
      return 1 + (toolOf(repo) ? await through(tool, "--skip") : 0);
    }
  };
  const count = async (...args: string[]) => Number(await gitText(repo.root, ["rev-list", "--count", ...args]));

  switch (action.do) {
    case "merge": {
      const { full, short } = await refOf(repo, action), before = await headOf(repo), fresh = await count(full, ...(before ? [`^${before}`] : []));
      if (!fresh) return { count: 0 };
      await ensureClear(repo, before ? await incoming(repo, full) : await between(repo, null, full));
      await run("merge", "--no-edit", short);
      return { count: fresh, commit: (await headOf(repo))!, ...noted(warned(told)) };
    }
    case "rebase": {
      const { full } = await refOf(repo, action), own = ["--no-merges", "HEAD", `^${full}`];
      // 이미 그 브랜치 위에 있으면 할 일이 없다.
      if (!await count(full, "^HEAD")) return { count: 0 };
      // 이미 보낸 커밋을 새로 만들면 원격과 갈라져 다음에 보낼 때 거절된다. 알고 하는 것인지 화면이 묻는다.
      if (!action.force && await count(...own, "--not", "--remotes") < await count(...own)) throw gitFail("GIT_PUSHED");
      await ensureClear(repo, await between(repo, "HEAD", full));
      await run("rebase", full);
      return { count: await count("HEAD", `^${full}`), commit: (await headOf(repo))!, ...noted(warned(told)) };
    }
    case "cherry-pick": case "revert": {
      const back = action.do === "revert";
      await ensureClear(repo, await changedIn(repo, action.commits, back));
      const empty = await through(action.do, ...(back ? ["--no-edit"] : []), ...action.commits), made = action.commits.length - empty;
      if (!made) throw gitFail("GIT_NOTHING");
      return { count: made, commit: (await headOf(repo))!, ...noted([...(empty ? [`이미 들어 있는 커밋 ${empty.toLocaleString()}개는 건너뛰었습니다.`] : []), ...warned(told)]) };
    }
    case "resolve": await solve(repo, action); solved.set(spotOf(repo, action.file), await laidOf(repo, action.file)); return {};
    case "unresolve": await reopen(repo, action.file); solved.delete(spotOf(repo, action.file)); return {};
    case "continue": case "skip": case "abort": {
      const tool = toolOf(repo), torn = await tornOf(repo), going = action.do === "continue", notes: string[] = [];
      if (!tool || stateOf(repo) !== action.state) throw gitFail("GIT_CHANGED");
      if (going && torn.length) throw gitFail("GIT_CONFLICT", { files: torn.slice(0, 20) });
      if (tool === "merge" && action.do === "skip") throw new RelayError("INVALID_ARGUMENT", "합치기에는 건너뛸 커밋이 없습니다.", 2, 400);
      const quit = action.do === "abort";
      if (!quit) await ensureClear(repo, await changedIn(repo, await restOf(repo), tool === "revert"));
      const swept = going ? await gather(repo, tool === "rebase") : [], settle = going ? null : await letGo(repo, id, { to: quit ? startOf(repo) : "HEAD", all: tool === "rebase", torn }, job, discards);
      let failure: unknown = null;
      try { if (await through(tool, `--${action.do}`) && going) notes.push("남은 변경이 없는 커밋은 만들지 않았습니다."); } catch (error) {
        // 충돌이면 이 커밋은 끝났고 다음 커밋에서 멈춘 것이다.
        if (codeOf(error) === "GIT_CONFLICT") notes.push("다음 커밋에서도 충돌했습니다. 이어서 풀어 주세요."); else failure = error;
      }
      const left = stateOf(repo), lost = await settle?.() ?? [], undo = lost.length ? { discard: id } : {};
      if (left && !notes.length) notes.push("다음 자리에서 다시 멈췄습니다.");
      if (swept.length) notes.push(`멈춘 동안 고친 다른 파일도 커밋에 들어갔습니다: ${listOf(swept)}`);
      if (lost.length) notes.push(`${quit ? "시작하기 전으로 돌아가면서" : "건너뛰면서"} 멈춘 동안 고친 다른 파일의 변경도 지워졌습니다: ${listOf(lost)}`);
      if (failure) throw telling(failure, lost.length ? { ...undo, ...noted(notes.slice(-1)) } : {});
      return { ...(left || quit ? {} : { commit: (await headOf(repo))! }), ...undo, ...noted([...notes, ...warned(told)]) };
    }
  }
}

/** 브랜치의 온전한 이름과, 다른 태그나 브랜치와 헷갈리지 않는 가장 짧은 이름. 합치는 커밋의 글에는 짧은 이름이 적힌다. */
async function refOf(repo: Repo, { branch, remote }: { branch: string; remote?: boolean }): Promise<{ full: string; short: string }> {
  const full = `refs/${remote ? "remotes" : "heads"}/${branch}`, rows = (await gitText(repo.root, ["for-each-ref", "--format=%(refname)%00%(refname:short)", full])).split("\n").map((row) => row.split("\0"));
  const short = rows.find(([name]) => name === full)?.[1];
  if (!short) throw gitFail("GIT_FAILED", { detail: `${branch} 브랜치가 없습니다.` });
  return { full, short };
}

/** 작업 폴더(--cached면 색인)와 to의 차이. to가 없으면 작업 폴더와 색인의 차이다. */
const changed = (repo: Repo, ...args: string[]) => listed(repo, ["diff", "--name-only", "--no-renames", "--ignore-submodules", ...args]);
const stage = (repo: Repo, files: readonly string[]) => (files.length ? order(repo, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], files.join("\0")) : null);
/** 하던 일이 바꾼 파일(own)과 그 일이 남긴 그대로의 모습(base). git은 합친 그대로를 AUTO_MERGE에 남긴다. 옛 git이거나 그 사이 커밋해 없으면 지금 커밋과 견주고, 스테이징된 것은 모두 하던 일의 것으로 본다. */
async function workOf(repo: Repo, torn: readonly string[] = []): Promise<{ base: string; own: ReadonlySet<string>; /** 충돌했다가 푼 파일 */ solved: readonly string[] }> {
  const kept = (await git(repo.root, ["rev-parse", "-q", "--verify", "AUTO_MERGE"])).code === 0;
  const [made, solved] = await Promise.all([kept ? between(repo, "HEAD", "AUTO_MERGE").then((rows) => [...rows.keys()]) : changed(repo, "--cached"), listed(repo, ["ls-files", "--resolve-undo"]).then((rows) => rows.map((row) => entry(row).file))]);
  return { base: kept ? "AUTO_MERGE" : "HEAD", own: new Set([...made, ...solved, ...torn]), solved };
}
/**
 * 이어 가기 전에, 합치며 바뀐 파일을 그 뒤에 또 고쳤으면 그것까지 올린다. 화면은 올린 것과 아닌 것을 나누어 보이지 않으므로 보이는 대로 커밋돼야 한다.
 * 리베이스(all)는 변경이 없는 자리에서 시작하므로, 멈춘 동안 고친 것은 모두 이 커밋에 넣을 것으로 본다. 나머지는 시작하기 전부터 있던 변경일 수 있어, 사람이 스테이징해 둔 것만 넣는다.
 * 하던 일과 상관없는데 커밋에 들어가는 파일을 돌려준다.
 */
async function gather(repo: Repo, all: boolean): Promise<string[]> {
  const [{ own, solved }, loose, staged] = await Promise.all([workOf(repo), changed(repo), changed(repo, "--cached")]), taken = new Set([...staged, ...solved]), again = loose.filter((file) => all || taken.has(file));
  await stage(repo, again);
  return [...new Set([...staged, ...again])].filter((file) => !own.has(file));
}
/**
 * 그만두거나 건너뛰면 git이 to의 모습으로 되돌린다. 리베이스(all)는 고친 파일을 모두, 나머지는 스테이징된 파일만 되돌린다.
 * 하던 일과 상관없이 고친 것까지 지워지므로, 되돌아갈 파일 가운데 멈춘 뒤에 고친 것의 내용을 남겨 둔다. 돌려준 것을 끝난 뒤에 부르면 지워진 다른 파일의 이름을 준다. 푼 글은 해시만 적는다. 버린다고 물어보고 한 일이다.
 */
async function letGo(repo: Repo, id: string, { to, all, torn }: { to: string; all: boolean; torn: readonly string[] }, job: Required<Omit<Job, "ask">>, discards: Discards): Promise<() => Promise<string[]>> {
  const { base, own } = await workOf(repo, torn), [mine, loose, back, fresh] = await Promise.all([changed(repo, base), changed(repo), changed(repo, ...(all ? [] : ["--cached"]), to), changed(repo, "--cached", "--diff-filter=D", to)]);
  const going = new Set([...back, ...torn]);
  await ensureWritable(repo, [...going]);
  // 되돌아올 자리에 새로 만든 파일이 있으면 git이 멈추지만, 무시하는 파일이면 묻지 않고 덮는다.
  const settle = await discards.hold(repo, id, [...new Set([...mine.filter((file) => going.has(file)), ...await inTheWay(repo.root, fresh, { most: 200 })])], job, (file) => !own.has(file) || fresh.includes(file));
  // 스테이징한 뒤에 또 고친 파일이 있으면 git은 그만두지 못한다. 내용을 남겼으므로 그것까지 올린다.
  if (!all) await stage(repo, loose.filter((file) => going.has(file) && !torn.includes(file)));
  return settle;
}

// ── 충돌한 파일 ──

type Stage = ReturnType<typeof entry>;
/** 세 쪽. 그쪽이 지웠거나 처음부터 없었으면 비어 있다. */
type Sides = { base?: Stage; mine?: Stage; theirs?: Stage };
/** 충돌한 파일의 세 쪽. 이미 풀렸으면 null이다. git의 2번과 3번은 하던 일에 따라 뒤바뀐다: 리베이스는 받은 커밋 위에 내 커밋을 다시 얹는 일이라 2번이 받은 쪽, 3번이 내 커밋이다. */
async function sidesOf(repo: Repo, file: string, signal?: AbortSignal): Promise<Sides | null> {
  const rows = (await listed(repo, ["ls-files", "-u", "--", file], signal)).map(entry).filter((row) => row.file === file), [base, two, three] = ["1", "2", "3"].map((at) => rows.find((row) => row.at === at));
  return rows.length ? toolOf(repo) === "rebase" ? { base, mine: three, theirs: two } : { base, mine: two, theirs: three } : null;
}

export async function readConflict(repo: Repo, file: string, signal?: AbortSignal): Promise<GitConflict> {
  const stamp = await stampOf(repo, file), stages = await sidesOf(repo, file, signal);
  if (!stages) throw gitFail("GIT_CHANGED", { files: [file] });
  const read = async (stage?: Stage): Promise<GitSide> => (stage ? storedSide(repo, file, { ...stage, size: stage.mode === SUBMODULE ? 0 : Number(await gitText(repo.root, ["cat-file", "-s", stage.id], { signal })) }, signal) : { kind: "none" });
  const [base, mine, theirs, doing] = await Promise.all([read(stages.base), read(stages.mine), read(stages.theirs), doingOf(repo, signal)]);
  // 하던 일이 없는 충돌은 스태시를 꺼내다 난 것이 보통이지만 확실하지 않아 받은 쪽의 이름을 비워 둔다.
  const names = { mine: doing?.mine ?? await branchOf(repo, signal) ?? "", theirs: doing?.theirs ?? "" };
  const key = [stages.base, stages.mine, stages.theirs].map((stage) => (stage ? `${stage.mode}-${stage.id.slice(0, 16)}` : "")).join(".");
  return { file, base, mine, theirs, edited: await editedOf(repo, file, stages, [base, mine, theirs], signal), names, stamp, key };
}

/** 충돌 표시 뒤에 적힌 이름은 같은 충돌이라도 다시 만들 때마다 다르다. */
const unnamed = (text: string) => text.replace(/^(<{7,}|\|{7,}|>{7,}) .*$/gm, "$1");
/** 충돌한 뒤에 사람이 고친 작업 파일. git은 적어 둔 그대로를 AUTO_MERGE에 남기므로 그것과 견준다. */
async function editedOf(repo: Repo, file: string, { mine, theirs }: Sides, sides: readonly GitSide[], signal?: AbortSignal): Promise<GitSide | null> {
  const work = await workingSide(repo, file, signal), ask = (...args: string[]) => git(repo.root, args, { signal }).catch(() => null), word = (reply: Awaited<ReturnType<typeof ask>>) => (reply?.code === 0 ? reply.out.toString("utf8").trim() : null);
  if (work.kind === "none") return null;
  if (work.kind === "link" || work.kind === "submodule") return sides.some((side) => JSON.stringify(side) === JSON.stringify(work)) ? null : work;
  const written = word(await ask("rev-parse", "-q", "--verify", `AUTO_MERGE:${file}`));
  if (work.kind !== "text") return [written, mine?.id, theirs?.id].includes(word(await ask("hash-object", `--path=${file}`, "--", file)) ?? written) ? null : work;
  const first = written === null ? null : decodeText((await ask("cat-file", "blob", written))?.out ?? Buffer.alloc(0));
  // 옛 git은 적어 둔 것을 남기지 않는다. 충돌 표시가 남았거나 한쪽 그대로면 아직 고치지 않은 것으로 본다.
  return (first ? unnamed(first.text) === unnamed(work.text) : hasMarks(work.text, sides) || sides.some((side) => side.kind === "text" && side.text === work.text)) ? null : work;
}

const order = (repo: Repo, args: string[], input?: string | Uint8Array) => gitText(repo.root, args, { env: LITERAL, long: true, ms: SLOW_MS, ...(input === undefined ? {} : { input }) });
const wrong = (message: string) => new RelayError("INVALID_ARGUMENT", message, 2, 400);

async function solve(repo: Repo, { file, stamp, how, text }: Extract<MergeAction, { do: "resolve" }>): Promise<void> {
  const sides = await sidesOf(repo, file), work = await workingSide(repo, file);
  if (!sides || await stampOf(repo, file) !== stamp) throw gitFail("GIT_CHANGED", { files: [file] });
  if (how === "text" || (how === "work" && work.kind === "text")) {
    const known = await Promise.all([sides.base, sides.mine, sides.theirs].map(async (stage): Promise<GitSide> => { const found = stage && stage.mode !== SUBMODULE ? decodeText(await bytesOf(repo, stage)) : null; return found ? { kind: "text", ...found } : { kind: "none" }; }));
    if (hasMarks(how === "text" ? text! : (work as { text: string }).text, known)) throw wrong("충돌 표시(<<<<<<<, >>>>>>>)가 남아 있습니다. 지운 뒤 다시 해 주세요.");
  }
  if (how === "work" && work.kind !== "none") { await order(repo, ["add", "--", file]); return; }
  const chosen = how === "text" ? await writtenOf(repo, text!, sides) : how === "mine" ? sides.mine : how === "theirs" ? sides.theirs : undefined;
  if (!chosen) { await order(repo, ["rm", "-q", "--", file]); return; }
  await order(repo, ["update-index", "-z", "--index-info"], `${chosen.mode} ${chosen.id}\t${file}\0`);
  // 하위 모듈은 가리키는 커밋만 정한다. 그 폴더를 옮기는 것은 하위 모듈의 일이다.
  if (chosen.mode === SUBMODULE) return;
  // 작업 파일에 쓰지 못하면(다른 프로그램이 잡고 있다) 풀지 않은 것으로 되돌린다.
  try { await order(repo, ["checkout", "-q", "--", file]); } catch (error) { await order(repo, ["update-index", "--unresolve", "--", file]); throw error; }
}

const HUGE = 1024 ** 3;
const bytesOf = async (repo: Repo, { id }: { id: string }) => (await git(repo.root, ["cat-file", "blob", id], { long: true, max: HUGE })).out;
/** 푼 글을 저장소의 객체로 적는다. 인코딩과 줄바꿈, 실행 권한도 글처럼 세 쪽을 견줘, 한쪽만 바꿨으면 바꾼 것을 따른다. */
async function writtenOf(repo: Repo, text: string, { base, mine, theirs }: Sides): Promise<Pick<Stage, "mode" | "id">> {
  const look = async (stage?: Stage) => {
    const found = stage && stage.mode !== SUBMODULE ? readText(await bytesOf(repo, stage)) : null;
    if (!found) return null;
    const lines = found.text.split("\n").length - 1;
    return { mode: stage!.mode, encoding: found.encoding, crlf: lines ? (found.text.split("\r\n").length - 1) * 2 > lines : null };
  };
  const [from, left, right] = await Promise.all([look(base), look(mine), look(theirs)]);
  if (!left || !right) throw wrong("글이 아니거나 한쪽이 지운 파일은 어느 쪽을 쓸지 고르세요.");
  const pick = <Key extends keyof typeof left>(key: Key) => (left[key] === null || right[key] === null ? left[key] ?? right[key] ?? from?.[key] : left[key] === from?.[key] ? right[key] : left[key]);
  const plain = text.replaceAll("\r\n", "\n"), made = encodeText(pick("crlf") ? plain.replaceAll("\n", "\r\n") : plain, pick("encoding")!);
  if ("lost" in made) throw wrong(`이 파일의 인코딩(CP949)으로 적을 수 없는 글자가 있습니다: ${made.lost}`);
  return { mode: pick("mode")!, id: (await order(repo, ["hash-object", "-w", "--stdin", "--no-filters"], made.bytes)).trim() };
}

/** 여기서 푼 파일마다, 푼 바로 뒤의 지금 커밋과 색인의 줄 */
const solved = new Map<string, string>(), spotOf = ({ root }: Repo, file: string) => `${root}\0${file}`;
const laidOf = async (repo: Repo, file: string) => [await headOf(repo), ...await listed(repo, ["ls-files", "-s", "--", file])].join("\n");
/** 푼 것을 없던 일로 하고 충돌한 모습으로 되돌린다. git은 푼 파일의 세 쪽을 색인에 남겨 두는데(resolve-undo), 커밋한 뒤에도 그대로 남으므로 그 사이 커밋했거나 다시 올렸으면 하지 않는다. */
async function reopen(repo: Repo, file: string): Promise<void> {
  if (solved.get(spotOf(repo, file)) !== await laidOf(repo, file)) throw gitFail("GIT_CHANGED", { files: [file] });
  const kept = (await listed(repo, ["ls-files", "--", file])).includes(file);
  // 푼 뒤에 또 고쳤으면 그 내용이 사라지므로 하지 않는다.
  const touched = kept ? (await git(repo.root, ["diff", "--quiet", "--ignore-submodules", "--", file], { env: LITERAL })).code !== 0 : existsSync(path.join(repo.root, file));
  if (!touched) await order(repo, ["update-index", "--unresolve", "--", file]);
  const sides = touched ? null : await sidesOf(repo, file), one = sides?.mine ?? sides?.theirs;
  if (!sides) throw gitFail("GIT_CHANGED", { files: [file] });
  if (one && one.mode !== SUBMODULE) await order(repo, ["checkout", "-q", sides.mine && sides.theirs ? "--merge" : one.at === "2" ? "--ours" : "--theirs", "--", file]);
}
