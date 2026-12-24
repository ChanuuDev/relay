import { chmod, lstat, mkdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { applySelection, RelayError, type GitPick, type GitRun } from "@relay/core";
import type { Remover } from "../files/files.service";
import type { Job } from "./commit";
import { readContent, WORK } from "./content";
import { git, gitFail, gitText, LITERAL } from "./git";
import { stateOf, type Repo } from "./repo";
import { readStatus, stampOf } from "./status";

/* 커밋하지 않은 변경을 되돌린다. 작업한 내용을 지우는 유일한 기능이라, 지우기 전에 지금 내용을 저장소의 객체(blob)로 남겨 그대로 되살릴 수 있게 한다.
   남긴 기록은 메모리에 있어 Relay를 다시 켜면 사라진다. 객체는 git이 치울 때까지(기본 2주) 남으므로 실행의 출력에 해시를 적어 둔다. */

/** 되돌리기 전의 파일 하나. blob이 null이면 그때 없던 이름이다(지운 파일, 옮긴 파일의 옛 이름). after는 되돌린 직후의 모습이고, 그 뒤에 바뀌었으면 되살리지 않는다. */
type Kept = { file: string; blob: string | null; link: boolean; mode: number; after: string };
/** 되살릴 수 있게 기억해 두는 되돌리기의 수 */
const KEEP = 20;
const PATHS = ["--pathspec-from-file=-", "--pathspec-file-nul"], HUGE = 1024 ** 3;
/** 큰 파일을 남기거나, 되돌리면서 LFS가 파일을 받아 올 수 있다. */
const WRITE_MS = 10 * 60_000;
export const listOf = (files: readonly string[], most = 5) => files.slice(0, most).join(", ") + (files.length > most ? ` 외 ${files.length - most}개` : "");

export class Discards {
  private readonly kept = new Map<string, { dir: string; files: Kept[] }>();
  constructor(private readonly remove: Remover) {}

  /** 고른 파일이나 줄을 지금 커밋의 내용으로 되돌린다. id는 되살릴 때 쓰는 번호다. */
  async discard(repo: Repo, id: string, picks: readonly GitPick[], { signal, say }: Required<Omit<Job, "ask">>): Promise<Pick<GitRun, "discard" | "note">> {
    if (stateOf(repo)) throw gitFail("GIT_CONFLICT");
    const status = await readStatus(repo, signal), rows = new Map(status.files.map((file) => [file.file, file]));
    const changed = (list: readonly GitPick[]) => { if (list.length) throw gitFail("GIT_CHANGED", { files: list.slice(0, 20).map((pick) => pick.file) }); };
    if (picks.some((pick) => rows.get(pick.file)?.special)) throw new RelayError("INVALID_ARGUMENT", "하위 모듈과 저장소 안의 다른 저장소는 여기서 되돌릴 수 없습니다.", 2, 400);
    changed(picks.filter((pick) => { const row = rows.get(pick.file); return !row || row.stamp !== pick.stamp || row.oldFile !== pick.oldFile; }));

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

    const files = await this.keep(repo, picks.map((pick) => pick.file), whole.flatMap((pick) => pick.oldFile ?? []), signal);
    // 남기는 동안에 바뀐 파일이 있으면 그만둔다. 아직 지운 것은 없다.
    const now = await Promise.all(picks.map(async (pick) => (await stampOf(repo, pick.file)) === pick.stamp));
    changed(picks.filter((_, at) => !now[at]));
    const settle = this.remember(repo, id, files, say);

    // 여기부터는 멈추지 않는다. 반만 되돌린 채로 두지 않기 위해서다.
    const notes: string[] = [];
    try {
      if (fresh.length) {
        await gitText(repo.root, ["rm", "--cached", "-f", "-q", "--ignore-unmatch", ...PATHS], { env: LITERAL, input: fresh.join("\0") });
        const stuck: string[] = [];
        // 휴지통으로 옮기는 동안 다른 요청이 멈추지 않게 조금씩 한다.
        for (let at = 0; at < fresh.length; at += 20) {
          const some = fresh.slice(at, at + 20), { failed } = this.remove(some.map((file) => path.join(repo.root, file)));
          stuck.push(...failed.map((item) => path.relative(repo.root, item.path).replaceAll("\\", "/")));
          await new Promise((go) => setTimeout(go, 0));
        }
        if (stuck.length) notes.push(`휴지통으로 옮기지 못한 파일이 있습니다: ${listOf(stuck)}`);
      }
      if (tracked.length) await gitText(repo.root, ["restore", "--source=HEAD", "--staged", "--worktree", ...PATHS], { env: LITERAL, long: true, ms: WRITE_MS, input: tracked.join("\0") });
      for (const [file, text] of written) await writeFile(path.join(repo.root, file), text);
      const reset = [...written.keys()].filter((file) => rows.get(file)!.change === "modified");
      if (reset.length) await gitText(repo.root, ["restore", "--source=HEAD", "--staged", ...PATHS], { env: LITERAL, input: reset.join("\0") });
    } catch (error) { notes.push(`모두 되돌리지는 못했습니다. ${error instanceof Error ? error.message : ""}`.trim()); }
    await settle();
    return { discard: id, ...(notes.length ? { note: notes.join("\n") } : {}) };
  }

  /** 다른 일이 곧 지울 파일을 남긴다(그만두는 리베이스). 돌려준 것을 지운 뒤에 불러야 되살릴 수 있다. */
  async hold(repo: Repo, id: string, names: readonly string[], { signal, say }: Required<Omit<Job, "ask">>): Promise<() => Promise<void>> { return this.remember(repo, id, await this.keep(repo, names, [], signal), say); }
  private remember(repo: Repo, id: string, files: Kept[], say: (text: string) => unknown): () => Promise<void> {
    this.kept.set(id, { dir: repo.dir, files });
    for (const old of this.kept.keys()) if (this.kept.size > KEEP) this.kept.delete(old); else break;
    say(files.map(({ file, blob }) => `${file} ← ${blob ?? "없던 파일"}\n`).join(""));
    return async () => { for (const item of files) item.after = await stampOf(repo, item.file); };
  }

  /** 되돌리기 전의 내용을 되살린다. 그 뒤에 바뀐 파일은 덮지 않고 알린다. 스테이징했던 상태까지 되살리지는 않는다. 모두 되살렸으면 되살린 번호를 돌려준다. */
  async restore(repo: Repo, id: string, { signal, say }: Required<Omit<Job, "ask">>): Promise<Pick<GitRun, "discard" | "note">> {
    const found = this.kept.get(id);
    if (!found || found.dir !== repo.dir) throw gitFail("GIT_GONE");
    // 이름의 크기만 바꾼 파일은 두 이름이 같은 파일이므로, 하나라도 고치기 전에 모두 확인한다.
    const same = await Promise.all(found.files.map(async (item) => (await stampOf(repo, item.file)) === item.after)), left = found.files.filter((_, at) => !same[at]), ready = found.files.filter((_, at) => same[at]);
    for (const { file } of ready.filter((item) => item.blob === null)) await rm(path.join(repo.root, file), { force: true });
    for (const item of ready) if (item.blob !== null) {
      const at = path.join(repo.root, item.file);
      try {
        const { code, out } = await git(repo.root, ["cat-file", "blob", item.blob], { signal, long: true, max: HUGE });
        if (code !== 0) throw gitFail("GIT_GONE");
        await mkdir(path.dirname(at), { recursive: true });
        if (item.link) await symlink(out.toString("utf8"), at);
        else { await writeFile(at, out); if (process.platform !== "win32") await chmod(at, item.mode); }
        say(`${item.file} ← ${item.blob}\n`);
      } catch { left.push(item); }
    }
    if (left.length) { found.files = left; return { note: `되돌린 뒤에 바뀌었거나 쓸 수 없어 그대로 둔 파일이 있습니다: ${listOf(left.map((item) => item.file))}` }; }
    this.kept.delete(id);
    return { discard: id };
  }

  /** 지금 내용을 그대로(줄바꿈까지) 저장소의 객체로 남긴다. */
  private async keep(repo: Repo, names: readonly string[], old: readonly string[], signal: AbortSignal): Promise<Kept[]> {
    // 옛 이름은 지금 없는 것이 보통이다. 이름의 크기만 바꿨으면 Windows에서는 새 이름의 파일로 보이므로 없던 것으로 친다.
    const now = new Set(names.map((file) => file.toLowerCase())), items = await Promise.all([...names, ...old].map(async (file, at): Promise<Kept> => {
      const found = at >= names.length && now.has(file.toLowerCase()) ? null : await lstat(path.join(repo.root, file)).catch(() => null);
      return { file, blob: found && !found.isDirectory() ? "" : null, link: found?.isSymbolicLink() ?? false, mode: found ? found.mode & 0o777 : 0, after: "" };
    }));
    const save = async (args: string[], input?: string) => (await gitText(repo.root, ["hash-object", "-w", ...args], { signal, long: true, ms: WRITE_MS, ...(input === undefined ? {} : { input }) })).trim().split("\n");
    // 이름을 줄마다 하나씩 넘긴다. 그렇게 넘길 수 없는 이름과 링크는 하나씩 한다.
    const plain = items.filter((item) => item.blob !== null && !item.link && !/^"|[\r\n]/.test(item.file));
    if (plain.length) { const ids = await save(["--no-filters", "--stdin-paths"], plain.map((item) => item.file).join("\n") + "\n"); if (ids.length !== plain.length) throw gitFail("GIT_FAILED"); plain.forEach((item, at) => { item.blob = ids[at]!; }); }
    for (const item of items) if (item.blob === "") item.blob = (item.link ? await save(["--stdin"], await readlink(path.join(repo.root, item.file))) : await save(["--no-filters", "--", item.file]))[0]!;
    return items;
  }
}
