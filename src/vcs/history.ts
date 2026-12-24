import { stat } from "node:fs/promises";
import path from "node:path";
import { GIT_MAX_FILES, type GitBranches, type GitChange, type GitCommit, type GitCommitDetail, type GitLog, type GitRef, type GitStash } from "@relay/core";
import { git, gitError, gitText, LITERAL } from "./git";
import { headOf, remotesOf, type Repo } from "./repo";

/* 지난 커밋을 읽는다: 이력, 파일 하나의 이력, 커밋 하나, 브랜치와 태그, 스태시. */

type Touched = NonNullable<GitCommit["touched"]>;

// ── 브랜치와 태그 ──

const NAMES = ["%(refname)", "%(objectname)", "%(objecttype)", "%(*objectname)", "%(*objecttype)", "%(HEAD)", "%(symref)"];
/** 원격과의 차이는 브랜치마다 이력을 훑어야 알 수 있어, 브랜치 목록을 열 때만 묻는다. */
const FULL = [...NAMES, "%(creatordate:unix)", "%(upstream:short)", "%(upstream:track,nobracket)", "%(worktreepath)"];
const KINDS: readonly [prefix: string, kind: GitRef["kind"]][] = [["refs/heads/", "branch"], ["refs/remotes/", "remote"], ["refs/tags/", "tag"]];

async function readRefs(repo: Repo, fields: string[], signal?: AbortSignal): Promise<{ text: string; refs: GitRef[] }> {
  const text = await gitText(repo.root, ["for-each-ref", `--format=${fields.join("%00")}`, ...KINDS.map(([prefix]) => prefix)], { signal }), refs: GitRef[] = [];
  for (const line of text.split("\n")) {
    const [full = "", id = "", type, peeled = "", peeledType, head, symref, time, upstream, track = "", folder] = line.split("\0"), found = KINDS.find(([prefix]) => full.startsWith(prefix));
    // origin/HEAD처럼 다른 이름을 가리키는 것과, 커밋이 아닌 것을 가리키는 태그는 뺀다.
    const commit = type === "commit" ? id : peeledType === "commit" ? peeled : null;
    if (!found || symref || !commit) continue;
    const ahead = /ahead (\d+)/.exec(track), behind = /behind (\d+)/.exec(track);
    refs.push({
      kind: found[1], name: full.slice(found[0].length), commit, ...(head === "*" ? { current: true as const } : {}), ...(time ? { time: Number(time) } : {}),
      ...(upstream ? { upstream, ...(ahead ? { ahead: Number(ahead[1]) } : {}), ...(behind ? { behind: Number(behind[1]) } : {}), ...(track === "gone" ? { gone: true as const } : {}) } : {}),
      ...(folder && head !== "*" ? { elsewhere: true as const } : {}),
    });
  }
  return { text, refs };
}

export async function readBranches(repo: Repo, signal?: AbortSignal): Promise<GitBranches> {
  const fetched = stat(path.join(repo.dir, "FETCH_HEAD")).then((found) => ({ fetchedAt: Math.round(found.mtimeMs) }), () => ({}));
  const [{ refs }, head, remotes, when] = await Promise.all([readRefs(repo, FULL, signal), headOf(repo, signal), remotesOf(repo, signal), fetched]);
  return { refs, head, remotes, ...when };
}

export async function readStashes(repo: Repo, signal?: AbortSignal): Promise<GitStash[]> {
  const parts = (await gitText(repo.root, ["stash", "list", "-z", "--no-show-signature", "--format=%H%x00%ct%x00%gs"], { signal })).split("\0"), items: GitStash[] = [];
  for (let i = 0; i + 2 < parts.length; i += 3) items.push({ id: parts[i]!, index: items.length, time: Number(parts[i + 1]), subject: parts[i + 2]! });
  return items;
}

// ── 이력 ──

const COMMIT = "%H%x00%P%x00%ct%x00%an%x00%s";
const commitOf = ([id, parents, time, author, subject]: string[]): GitCommit => ({ id: id!, parents: parents!.split(" ").filter(Boolean), time: Number(time), author: author!, subject: subject! });

export interface LogAsk { max: number; /** 이 파일의 이력만. 이름을 바꾸기 전까지 따라간다 */ file?: string; /** 이 커밋에서 닿는 이력만. file이 있으면 그 이름의 파일이 든 커밋이다 */ tip?: string }

/** known은 화면이 이미 받은 답의 ETag다. 브랜치와 태그가 그대로면 이력도 그대로이므로 읽지 않고 null을 준다. */
export async function readLog(repo: Repo, { max, file, tip }: LogAsk, known: string | null, signal?: AbortSignal): Promise<{ log: GitLog | null; etag: string }> {
  const [{ text, refs }, head] = await Promise.all([readRefs(repo, NAMES, signal), headOf(repo, signal)]), etag = `"${Bun.hash(JSON.stringify([text, head, max, file, tip])).toString(36)}"`;
  if (known === etag) return { log: null, etag };
  const commits = file ? await fileCommits(repo, file, await startOf(repo, file, tip ?? null, head, signal), max + 1, signal) : await allCommits(repo, tip ? [tip] : [...(head ? ["HEAD"] : []), "--branches", "--remotes", "--tags"], max + 1, signal);
  return { log: { commits: commits.slice(0, max), refs, head, more: commits.length > max }, etag };
}

async function allCommits(repo: Repo, from: string[], count: number, signal?: AbortSignal): Promise<GitCommit[]> {
  const parts = (await gitText(repo.root, ["log", "-z", "--no-show-signature", "--date-order", `--max-count=${count}`, `--format=${COMMIT}`, ...from, "--"], { signal })).split("\0"), commits: GitCommit[] = [];
  for (let i = 0; i + 4 < parts.length; i += 5) commits.push(commitOf(parts.slice(i, i + 5)));
  return commits;
}

/** 파일의 이력을 거슬러 읽기 시작할 커밋. 물은 커밋의 파일이 지금도 같은 이름으로 있으면 지금부터 읽는다. 그 뒤에 이름을 바꾸거나 지웠거나, 합치지 않은 브랜치의 파일이면 물은 커밋부터다. */
async function startOf({ root }: Repo, file: string, asked: string | null, head: string | null, signal?: AbortSignal): Promise<string | null> {
  if (!asked || !head || asked === head) return asked ?? head;
  const checks = await Promise.all([git(root, ["merge-base", "--is-ancestor", asked, head], { signal }), git(root, ["cat-file", "-e", `${head}:${file}`], { signal })]);
  return checks.every((reply) => reply.code === 0) ? head : asked;
}
async function fileCommits(repo: Repo, file: string, from: string | null, count: number, signal?: AbortSignal): Promise<GitCommit[]> {
  if (!from) return [];
  const text = await gitText(repo.root, ["log", "--follow", "-z", "--no-show-signature", "--name-status", `--max-count=${count}`, `--format=%x01${COMMIT}`, from, "--", file], { env: LITERAL, signal });
  // 새 커밋부터 거슬러 가며 그때의 이름을 이어받는다. 합치기 커밋에는 바뀐 파일이 적히지 않는다.
  let name = file;
  const commits: GitCommit[] = [];
  for (const row of text.split(/\x01(?=[0-9a-f]{40,64}\0)/).slice(1)) {
    const parts = row.split("\0"), names = parts.slice(5).map((part) => part.replace(/^\n/, "")).filter(Boolean), touched = changesOf(names)[1][0] ?? { file: name, change: "modified" as const };
    name = touched.oldFile ?? touched.file;
    commits.push({ ...commitOf(parts), touched });
    // 이 파일이 생긴 커밋이다. git은 비슷한 다른 파일을 원본으로 보고 더 거슬러 가지만, 거기부터는 그 파일의 이력이다.
    if (names[0]?.startsWith("C")) break;
  }
  return commits;
}

export const LETTERS: Record<string, GitChange> = { A: "added", D: "deleted", R: "renamed", C: "added" };
/** `--name-status -z`나 `--raw -z`의 조각들을 바뀐 파일로 읽는다. raw이면 앞에 모드가 있어 하위 모듈을 가린다. */
function changesOf(parts: string[]): [total: number, rows: Touched[]] {
  const rows: Touched[] = [];
  for (let i = 0; i + 1 < parts.length;) {
    const field = parts[i]!.split(" "), letter = field.at(-1)![0]!, two = letter === "R" || letter === "C", change = LETTERS[letter] ?? "modified", file = parts[i + (two ? 2 : 1)];
    if (file === undefined) break;
    const special = field[0] === ":160000" || field[1] === "160000" ? { special: "submodule" as const } : {};
    rows.push({ file, change, ...(letter === "R" ? { oldFile: parts[i + 1]! } : {}), ...special });
    i += two ? 3 : 2;
  }
  return [rows.length, rows];
}

// ── 커밋 하나 ──

const MAX_BODY = 64 * 1024;
/** 커밋 하나와 그 커밋이 바꾼 파일. base를 주면 그 커밋과 견주고, 아니면 첫 부모와 견준다. 첫 커밋은 빈 폴더와 견준다. */
export async function readCommit(repo: Repo, id: string, base: string | null, signal?: AbortSignal): Promise<GitCommitDetail> {
  const reply = await git(repo.root, ["log", "-1", "--no-show-signature", `--format=${COMMIT}%x00%ae%x00%at%x00%cn%x00%b%x00%B`, `${id}^{commit}`, "--"], { signal });
  if (reply.code !== 0) throw gitError(reply);
  const parts = reply.out.toString("utf8").split("\0"), commit = commitOf(parts), [email = "", authoredAt, committer = "", body = "", message = ""] = parts.slice(5), against = base ?? commit.parents[0] ?? null;
  const raw = await gitText(repo.root, ["diff-tree", "-r", "-z", "-M", "--raw", "--no-commit-id", ...(against ? [against, commit.id] : ["--root", commit.id])], { signal }), [total, files] = changesOf(raw.split("\0"));
  return { commit, email, body: body.trimEnd().slice(0, MAX_BODY), ...(message.length <= MAX_BODY ? { message: message.trimEnd() } : {}), authoredAt: Number(authoredAt), committer, base: against, files: files.sort((a, b) => (a.file < b.file ? -1 : 1)).slice(0, GIT_MAX_FILES), total };
}
