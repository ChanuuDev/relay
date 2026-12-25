import { chmod, lstat, mkdir, open, readlink, rename, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { applySelection, RelayError, type GitPick, type GitRun } from "@relay/core";
import type { Remover } from "../files/files.service";
import type { Job } from "./commit";
import { readContent, WORK } from "./content";
import { git, gitFail, gitText, LITERAL } from "./git";
import { above, ensureWritable, inTheWay, throughLink } from "./guard";
import { stateOf, type Repo } from "./repo";
import { readStatus, stampOf } from "./status";

/* 커밋하지 않은 변경을 되돌린다. 작업한 내용을 지우는 일이라, 지우기 전에 지금 내용을 저장소의 객체(blob)로 남겨 그대로 되살릴 수 있게 한다.
   남긴 기록은 메모리에 있어 Relay를 다시 켜면 사라진다. 객체는 git이 치울 때까지(기본 2주) 남으므로 실행의 출력에 해시를 적어 둔다. */

/** 지우기 전의 파일 하나. blob이 null이면 그때 없던 이름이다(지운 파일, 옮긴 파일의 옛 이름). was는 내용을 남길 때, after는 지운 직후의 모습이다. after와 다르면 그 뒤에 고친 것이라 되살리지 않는다. */
type Kept = { file: string; blob: string | null; link: boolean; mode: number; was: string; after: string };
/** 되살릴 수 있게 기억해 두는 일의 수 */
export const UNDOS = 200;
const PATHS = ["--pathspec-from-file=-", "--pathspec-file-nul"];
/** 큰 파일을 남기거나, 되돌리면서 LFS가 파일을 받아 올 수 있다. 시간이 다 되면 반쯤 바뀐 채 끊기므로 넉넉히 준다. */
const WRITE_MS = 60 * 60_000;
export const listOf = (files: readonly string[], most = 5) => files.slice(0, most).join(", ") + (files.length > most ? ` 외 ${files.length - most}개` : "");
const linesOf = (files: readonly Kept[]) => files.map(({ file, blob }) => `${file} ← ${blob ?? "없던 파일"}\n`).join("");

/** 작업 파일의 내용 그대로(줄바꿈까지)의 해시. write면 저장소의 객체로도 남긴다. */
async function hashes({ root }: Repo, items: readonly Kept[], write: boolean, signal?: AbortSignal): Promise<string[]> {
  const ask = async (args: string[], input?: string) => (await gitText(root, ["hash-object", ...(write ? ["-w"] : []), ...args], { signal, long: true, ms: WRITE_MS, ...(input === undefined ? {} : { input }) })).trim().split("\n");
  // 이름을 줄마다 하나씩 넘긴다. 그렇게 넘길 수 없는 이름과 링크는 하나씩 한다.
  const plain = items.filter((item) => !item.link && !/^"|[\r\n]/.test(item.file)), ids = plain.length ? await ask(["--no-filters", "--stdin-paths"], plain.map((item) => item.file).join("\n") + "\n") : [];
  if (ids.length !== plain.length) throw gitFail("GIT_FAILED");
  const out = new Map(plain.map((item, at) => [item, ids[at]!]));
  for (const item of items) if (!out.has(item)) out.set(item, (item.link ? await ask(["--stdin"], await readlink(path.join(root, item.file))) : await ask(["--no-filters", "--", item.file]))[0]!);
  return items.map((item) => out.get(item)!);
}

/** 같은 폴더의 임시 파일에 다 적은 뒤 이름을 바꿔 넣는다. 그 자리에 있던 링크를 따라가 다른 파일을 덮지 않고, 적다가 실패해도 있던 파일이 그대로다. still은 바꿔 넣기 바로 앞에서 그래도 되는지 본다. */
async function put(at: string, write: (temp: string) => Promise<unknown>, still: () => Promise<boolean>): Promise<boolean> {
  const temp = path.join(path.dirname(at), `.relay-${crypto.randomUUID()}`);
  try {
    await write(temp);
    if (!await still()) return false;
    await rename(temp, at);
    return true;
  } finally { await rm(temp, { force: true }); }
}
const posixMode = async (at: string, mode: number) => { if (process.platform !== "win32") await chmod(at, mode); };

export class Discards {
  private readonly kept = new Map<string, { dir: string; files: Kept[] }>();
  constructor(private readonly remove: Remover) {}

  /** 고른 파일이나 줄을 지금 커밋의 내용으로 되돌린다. id는 되살릴 때 쓰는 번호다. */
  async discard(repo: Repo, id: string, picks: readonly GitPick[], { signal, say }: Required<Omit<Job, "ask">>): Promise<Pick<GitRun, "discard" | "note">> {
    if (stateOf(repo)) throw gitFail("GIT_CONFLICT");
    const status = await readStatus(repo, signal), rows = new Map(status.files.map((file) => [file.file, file])), names = picks.map((pick) => pick.file);
    const changed = (list: readonly GitPick[]) => { if (list.length) throw gitFail("GIT_CHANGED", { files: list.slice(0, 20).map((pick) => pick.file) }); };
    if (picks.some((pick) => rows.get(pick.file)?.special)) throw new RelayError("INVALID_ARGUMENT", "하위 모듈과 저장소 안의 다른 저장소는 여기서 되돌릴 수 없습니다.", 2, 400);
    changed(picks.filter((pick) => { const row = rows.get(pick.file); return !row || row.stamp !== pick.stamp || row.oldFile !== pick.oldFile; }));
    const away = await throughLink(repo.root, names);
    if (away.length) throw new RelayError("INVALID_ARGUMENT", `다른 곳을 가리키는 폴더에 든 파일이라 여기서 되돌릴 수 없습니다: ${listOf(away)}`, 2, 400);

    // 줄만 되돌릴 글을 먼저 만들어 본다. 만들 수 없으면 아무것도 건드리지 않는다.
    const written = new Map<string, string>(), whole = picks.filter((pick) => !pick.lines);
    for (const pick of picks) if (pick.lines) {
      const { before, after, digest, whole: only } = await readContent(repo, { file: pick.file, oldFile: pick.oldFile, before: status.repo.head ?? "empty", after: WORK }, signal);
      const back = pick.lines.ranges.map(({ from, fromCount, to, toCount }) => ({ from: to, fromCount: toCount, to: from, toCount: fromCount }));
      const text = only === null && digest === pick.lines.digest && before.kind === "text" && after.kind === "text" && after.eol !== "mixed" ? applySelection(after.text, before.text, back) : null;
      if (text === null) changed([pick]);
      else written.set(pick.file, (after as { eol: string }).eol === "crlf" ? text.replaceAll("\n", "\r\n") : text);
    }
    // 새 파일은 색인에서 빼고 휴지통으로 보낸다. 첫 커밋 전에는 모두 새 파일이고, 충돌한 파일은 지금 커밋에 없을 수 있다(커밋에서는 지웠는데 스태시에서는 고친 파일).
    const torn = status.repo.head !== null && whole.some((pick) => rows.get(pick.file)!.change === "conflict"), inHead = torn ? new Set((await gitText(repo.root, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", "HEAD"], { signal })).split("\0")) : null;
    const isNew = (file: string) => { const { change } = rows.get(file)!; return status.repo.head === null || change === "untracked" || change === "added" || change === "renamed" || (change === "conflict" && !inHead!.has(file)); };
    const fresh = whole.filter((pick) => isNew(pick.file)).map((pick) => pick.file), tracked = whole.flatMap((pick) => [...(isNew(pick.file) ? [] : [pick.file]), ...(pick.oldFile ? [pick.oldFile] : [])]);

    // 되돌릴 자리를 막은, 고르지 않은 파일이 있으면 하지 않는다. 휴지통으로 갈 파일과, 옮긴 파일의 옛 이름이 같은 파일로 보이는 것(Windows에서 대소문자만 바꿨을 때)은 막은 것이 아니다.
    const own = new Set(names), going = new Set(fresh);
    const blocked = await inTheWay(repo.root, tracked, { spare: async (file, found) => {
      if (going.has(file) || (found && own.has(file))) return true;
      const pick = found && picks.find((one) => one.oldFile === file), now = pick && await lstat(path.join(repo.root, pick.file), { bigint: true }).catch(() => null);
      return Boolean(now && now.ino === found.ino && now.dev === found.dev);
    } });
    if (blocked.length) throw gitFail("GIT_DIRTY", { files: blocked });
    await ensureWritable(repo, [...fresh, ...tracked, ...written.keys()], tracked);
    const files = await this.keep(repo, names, whole.flatMap((pick) => pick.oldFile ?? []), signal), kept = new Map(files.map((item) => [item.file, item]));
    // 남기는 동안에 바뀐 파일이 있으면 그만둔다. 아직 지운 것은 없다.
    changed(picks.filter((pick) => kept.get(pick.file)!.was !== pick.stamp));
    say(linesOf(files));

    // 여기부터는 멈추지 않는다. 반만 되돌린 채로 두지 않기 위해서다.
    const late: string[] = [], stuck: string[] = [];
    let failure: unknown = null;
    /** 내용을 남긴 뒤에 다른 프로그램이 저장한 파일은 뺀다. 없어진 파일에는 잃을 것이 없다. */
    const ready = async (list: readonly string[]) => (await Promise.all(list.map(async (file) => { const now = await stampOf(repo, file), ok = now === "-" || now === kept.get(file)!.was; if (!ok) late.push(file); return ok ? [file] : []; }))).flat();
    try {
      if (fresh.length) {
        // rm --cached는 같은 이름의 폴더까지 가리켜, 폴더가 있던 자리에 새로 만든 파일에서 멈춘다.
        await gitText(repo.root, ["update-index", "-z", "--force-remove", "--stdin"], { long: true, input: fresh.join("\0") });
        // 휴지통으로 옮기는 동안 다른 요청이 멈추지 않게 조금씩 한다.
        for (let at = 0; at < fresh.length; at += 20) {
          const { failed } = this.remove((await ready(fresh.slice(at, at + 20))).map((file) => path.join(repo.root, file)));
          stuck.push(...failed.map((item) => path.relative(repo.root, item.path).replaceAll("\\", "/")));
          await new Promise((go) => setTimeout(go, 0));
        }
      }
      const back = await ready(tracked), reset: string[] = [];
      if (back.length) await gitText(repo.root, ["restore", "--source=HEAD", "--staged", "--worktree", ...PATHS], { env: LITERAL, long: true, ms: WRITE_MS, input: back.join("\0") });
      for (const [file, text] of written) {
        const done = await put(path.join(repo.root, file), async (temp) => { await writeFile(temp, text); await posixMode(temp, kept.get(file)!.mode); }, async () => (await ready([file])).length > 0);
        if (done && rows.get(file)!.change === "modified") reset.push(file);
      }
      if (reset.length) await gitText(repo.root, ["restore", "--source=HEAD", "--staged", ...PATHS], { env: LITERAL, long: true, input: reset.join("\0") });
    } catch (error) { failure = error; }
    // 다른 프로그램이 저장한 파일은 되살릴 것이 아니다. 되살리면 방금 저장한 것이 덮인다.
    const gone = await this.remember(repo, id, files.filter((item) => !late.includes(item.file)));
    // 하나도 바뀌지 않았으면 되돌리지 못한 것이다.
    if (!gone.length && (failure || late.length)) throw failure ?? gitFail("GIT_CHANGED", { files: late.slice(0, 20) });
    const notes = [
      failure && `모두 되돌리지는 못했습니다. ${failure instanceof Error ? failure.message : ""}`.trim(),
      late.length && `그 사이 다시 저장한 파일은 그대로 두었습니다: ${listOf(late)}`,
      stuck.length && `휴지통으로 옮기지 못한 파일이 있습니다: ${listOf(stuck)}`,
    ].filter(Boolean);
    return { ...(gone.length ? { discard: id } : {}), ...(notes.length ? { note: notes.join("\n") } : {}) };
  }

  /**
   * 다른 일이 지울지 모를 파일의 내용을 남긴다(그만두는 합치기, 훅이 도는 커밋). 돌려준 것은 그 일이 끝난 뒤에 부른다.
   * 그러면 내용이 달라진 파일의 해시를 실행의 출력에 적고, 그 가운데 offer가 참인 것을 id로 되살릴 수 있게 기억해 그 이름을 준다.
   */
  async hold(repo: Repo, id: string, names: readonly string[], { signal, say }: Required<Omit<Job, "ask">>, offer: (file: string) => boolean = () => true): Promise<() => Promise<string[]>> {
    const files = (await this.keep(repo, names, [], signal)).filter((item) => item.blob !== null);
    return async () => {
      const lost = await this.remember(repo, id, files, async (moved) => {
        // 지웠다가 같은 내용으로 되돌려 놓은 것은 잃은 것이 아니다.
        const here = moved.filter((item) => item.after !== "-" && item.after !== "dir"), ids = await hashes(repo, here, false).catch(() => []), gone = moved.filter((item) => ids[here.indexOf(item)] !== item.blob);
        if (gone.length) say(linesOf(gone));
        return gone.filter((item) => offer(item.file));
      });
      return lost.map((item) => item.file);
    };
  }
  /** 남긴 것 가운데 정말로 바뀐 파일만 기억하고 돌려준다. */
  private async remember(repo: Repo, id: string, files: readonly Kept[], sift = async (moved: Kept[]) => moved): Promise<Kept[]> {
    await Promise.all(files.map(async (item) => { item.after = await stampOf(repo, item.file); }));
    const moved = files.filter((item) => item.after !== item.was), lost = moved.length ? await sift(moved) : moved;
    if (lost.length) this.kept.set(id, { dir: repo.dir, files: lost });
    for (const old of this.kept.keys()) if (this.kept.size > UNDOS) this.kept.delete(old); else break;
    return lost;
  }

  /** 지우기 전의 내용을 되살린다. 그 뒤에 바뀐 파일은 덮지 않고 알린다. 스테이징했던 상태까지 되살리지는 않는다. 모두 되살렸으면 되살린 번호를 돌려준다. */
  async restore(repo: Repo, id: string, { signal, say }: Required<Omit<Job, "ask">>): Promise<Pick<GitRun, "discard" | "note">> {
    const found = this.kept.get(id);
    if (!found || found.dir !== repo.dir) throw gitFail("GIT_GONE");
    const away = new Set(await throughLink(repo.root, found.files.map((item) => item.file)));
    /** 그대로이거나 그 자리가 비어 있어 덮을 것이 없다. 앞의 파일을 되살리는 동안에도 저장할 수 있으므로 쓰기 바로 앞에서 다시 본다. */
    const still = async ({ file, after }: Kept) => { const now = await stampOf(repo, file); return now === "-" || now === after; };
    // 대소문자만 바꾼 파일은 두 이름이 같은 파일이므로, 하나라도 고치기 전에 모두 확인한다.
    const same = await Promise.all(found.files.map(async (item) => !away.has(item.file) && await still(item))), left = found.files.filter((_, at) => !same[at]), ready = found.files.filter((_, at) => same[at]);
    for (const item of ready.filter((one) => one.blob === null)) {
      if (!await still(item) || !await rm(path.join(repo.root, item.file), { force: true }).then(() => true, () => false)) { left.push(item); continue; }
      // 되돌리며 생긴 폴더가 비었으면 함께 치운다. 그 자리에 있던 파일을 되살릴 수 있다. 링크는 비어 보여도 두고, 빈 폴더가 아니면 여기서 멈춘다.
      for (const folder of above(item.file)) { const at = path.join(repo.root, folder); if (!(await lstat(at).catch(() => null))?.isDirectory() || !await rmdir(at).then(() => true, () => false)) break; }
    }
    /** 남긴 내용을 새 파일에 바로 적는다. 크기에 한도가 없다. */
    const write = ({ blob, link, mode }: Kept) => async (temp: string) => {
      const ask = ["cat-file", "blob", blob!], call = { signal, long: true, ms: WRITE_MS };
      if (link) { await symlink(await gitText(repo.root, ask, call), temp); return; }
      const held = await open(temp, "wx");
      try { const reply = await git(repo.root, ask, { ...call, to: held.fd }); if (reply.code !== 0) throw gitFail("GIT_GONE"); } finally { await held.close(); }
      await posixMode(temp, mode);
    };
    for (const item of ready) if (item.blob !== null) {
      const at = path.join(repo.root, item.file), done = await mkdir(path.dirname(at), { recursive: true }).then(() => put(at, write(item), () => still(item))).catch(() => false);
      if (done) say(`${item.file} ← ${item.blob}\n`); else left.push(item);
    }
    if (left.length) { found.files = left; return { note: `되돌린 뒤에 바뀌었거나 쓸 수 없어 그대로 둔 파일이 있습니다: ${listOf(left.map((item) => item.file))}` }; }
    this.kept.delete(id);
    return { discard: id };
  }

  /** 지금 내용을 그대로 저장소의 객체로 남긴다. */
  private async keep(repo: Repo, names: readonly string[], old: readonly string[], signal: AbortSignal): Promise<Kept[]> {
    // 옛 이름은 지금 없는 것이 보통이다. 대소문자만 바꿨으면 Windows에서는 새 이름의 파일로 보이므로 없던 것으로 친다. 옛 이름으로 다시 만든 파일을 함께 골랐으면 그 파일이다.
    const now = new Set(names.map((file) => file.toLowerCase())), items = await Promise.all([...new Set([...names, ...old])].map(async (file, at): Promise<Kept> => {
      const same = at >= names.length && now.has(file.toLowerCase()), found = same ? null : await lstat(path.join(repo.root, file)).catch(() => null);
      return { file, blob: found && !found.isDirectory() ? "" : null, link: found?.isSymbolicLink() ?? false, mode: found ? found.mode & 0o777 : 0, was: same ? "-" : await stampOf(repo, file), after: "" };
    }));
    const here = items.filter((item) => item.blob !== null), ids = await hashes(repo, here, true, signal);
    here.forEach((item, at) => { item.blob = ids[at]!; });
    return items;
  }
}
