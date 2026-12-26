/*
 * Git 앱의 요청과 응답. 화면(src/web)·로컬 서버(src/vcs)·다른 PC 중계(src/remote, server/src/pcs)가 함께 쓴다.
 *
 * 이름 규칙: 다른 PC가 답한 글자 값은 키가 path·paths·parent·from·to·home·target·destination·sources·done이면 앞에 `peer:<기기>/`가 붙는다(src/remote/paths.ts).
 * 그래서 저장소의 절대 경로만 path에 담는다. 저장소 안의 상대 경로는 file·oldFile에 두고, 그 밖의 글자 값에는 위 이름을 쓰지 않는다(수는 괜찮다).
 */
import type { LineRange } from "./git-lines.js";

/** 한 번에 보내는 변경 파일, 글 하나의 크기, 한 번에 읽는 커밋, 저장소를 찾아 볼 폴더의 한도 */
export const GIT_MAX_FILES = 5_000;
export const GIT_MAX_TEXT = 5 * 1024 * 1024;
export const GIT_MAX_COMMITS = 50_000;
export const GIT_MAX_FOLDERS = 200;

/** 하다가 멈춰 있는 일. 이 동안에는 「계속·건너뛰기·그만두기」와 충돌 풀기만 한다. */
export type GitState = "merge" | "rebase" | "cherry-pick" | "revert";
/** 하다가 멈춘 일의 두 쪽을 부르는 말. 합치기는 두 브랜치, 리베이스는 옮기던 내 커밋(mine)과 얹을 곳(theirs), 커밋을 가져오거나 되돌리던 것은 지금 브랜치와 그 커밋의 제목이다. 부를 이름이 없으면 빈 글이다. */
export interface GitDoing { mine: string; theirs: string; /** 리베이스에서 모두 몇 개 가운데 몇 번째 커밋인지 */ step?: number; steps?: number }
export interface GitRepo {
  /** 작업 폴더의 절대 경로 */
  path: string;
  name: string;
  /** 지금 브랜치. 브랜치를 벗어나 있으면 null */
  branch: string | null;
  /** 지금 커밋. 첫 커밋 전이면 null */
  head: string | null;
  state: GitState | null;
}

// ── 변경 ──
export type GitChange = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
export interface GitFile {
  /** 저장소 기준 상대 경로(`/`로 나눔) */
  file: string;
  /** 이름을 바꿨으면 옛 경로 */
  oldFile?: string;
  change: GitChange;
  /** 작업 파일의 크기와 고친 시각. 커밋·되돌리기를 부탁할 때 그대로 돌려보내, 그 사이에 바뀌었으면 서버가 거절한다. */
  stamp: string;
  /** 하위 모듈, 안에 든 다른 저장소. 비교를 열지 않고 이름만 보인다. repo는 커밋에 넣지 못한다. */
  special?: "submodule" | "repo";
}
export interface GitStatus {
  repo: GitRepo;
  upstream: { name: string; ahead: number; behind: number; gone?: true } | null;
  files: GitFile[];
  /** 자르기 전의 수. files보다 크면 앞부분만 온 것이다. */
  total: number;
  stashes: number;
  /** 원격의 이름. 브랜치와 원격을 다루기 전의 Relay(3.29까지)는 보내지 않는다. */
  remotes?: string[];
  /** 하다가 멈춘 일. 없으면 null이고, 충돌을 풀기 전의 Relay(3.30까지)는 보내지 않는다. */
  doing?: GitDoing | null;
  /** 이 저장소의 폴더에서 지금 일하고 있는 봇의 이름. 작업 파일을 바꾸거나 커밋하기 전에 한 번 묻는다. */
  bots: string[];
  /** git이 걸린 시간(ms). 화면이 다음에 물을 때를 정한다. ETag에는 넣지 않는다. */
  took: number;
}

// ── 내용 ──
export type GitEncoding = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "euc-kr";
export type GitEol = "lf" | "crlf" | "mixed" | "none";
/** 비교의 한쪽. 글은 줄바꿈을 LF로 맞춰 보내고 원래 줄바꿈과 인코딩을 따로 알린다. */
export type GitSide =
  | { kind: "text"; text: string; eol: GitEol; encoding: GitEncoding }
  | { kind: "none" }
  /** blob이 null이면 작업 파일이라 파일 API로 읽는다. */
  | { kind: "image"; size: number; type: string; blob: string | null }
  | { kind: "binary" | "large" | "lfs"; size: number }
  | { kind: "link"; text: string }
  | { kind: "submodule"; commit: string | null };
/** 줄마다 골라 커밋하지 못하는 까닭 */
export type GitWhole = "new" | "deleted" | "binary" | "encoding" | "eol" | "filter" | "state";
export interface GitContent {
  file: string; oldFile?: string;
  before: GitSide; after: GitSide;
  stamp: string;
  /** 두 글을 함께 줄인 값. 줄을 골라 커밋할 때 돌려보내면 서버가 같은 글인지 확인한다. */
  digest: string;
  /** 줄마다 고를 수 있으면 null */
  whole: GitWhole | null;
}

// ── 이력 ──
/** 커밋이 바꾼 파일. 작업 파일이 아니므로 stamp가 없다. */
export type GitCommitFile = Omit<GitFile, "stamp">;
export interface GitCommit {
  id: string; parents: string[]; /** 커밋한 때(초) */ time: number; author: string; subject: string;
  /** 파일 하나의 이력에서만: 이 커밋이 그 파일에 한 일. 경로는 그때의 것이다. */
  touched?: GitCommitFile;
}
export interface GitRef {
  kind: "branch" | "remote" | "tag";
  name: string; commit: string;
  /** 지금 있는 브랜치 */
  current?: true;
  /** 마지막 커밋이나 태그를 만든 때(초). 원격과의 차이와 함께 브랜치 목록에서만 온다 */
  time?: number;
  upstream?: string; ahead?: number; behind?: number;
  /** 원격 브랜치가 지워졌다 */
  gone?: true;
  /** 다른 작업 폴더(worktree)에 열려 있어 여기서 옮기거나 지울 수 없다 */
  elsewhere?: true;
}
/** 커밋은 자식이 먼저 온다(date-order). 더 읽을 것이 있으면 more다. */
export interface GitLog { commits: GitCommit[]; refs: GitRef[]; head: string | null; more: boolean }
export interface GitCommitDetail {
  commit: GitCommit; email: string; /** 제목 아래의 글 */ body: string; /** 커밋 글 전체. 앞 커밋을 고칠 때 그대로 채운다. 아주 길면 오지 않는다 */ message?: string; /** 쓴 때(초). 고쳐 쓰거나 옮긴 커밋은 커밋한 때와 다르다 */ authoredAt: number; committer: string;
  /** 견준 커밋. 부르는 쪽이 고르지 않았으면 첫 부모이고, 첫 커밋이면 null이다 */
  base: string | null;
  files: GitCommitFile[]; total: number;
}
/** 브랜치·원격 브랜치·태그와 원격의 이름. fetchedAt은 원격을 마지막으로 확인한 때(ms)다. */
export interface GitBranches { refs: GitRef[]; head: string | null; remotes: string[]; fetchedAt?: number }
/** 브랜치에 쓸 수 없는 이름인지. git의 규칙(git check-ref-format)을 옮겼다. */
export const badBranchName = (name: string): boolean => !name || name.length > 250 || name === "@" || name === "HEAD" || /^[-/]|[/.]$|\/\/|\.\.|@\{|[\0-\x20\x7f~^:?*[\\]|(?:^|\/)\.|\.lock(?:\/|$)/.test(name);
export interface GitStash { /** 스태시 커밋의 해시 */ id: string; index: number; subject: string; time: number }

/** 충돌한 파일. mine은 늘 내 변경, theirs는 받은 변경이다(리베이스에서 git의 2번·3번이 뒤바뀌는 것은 서버가 바로잡는다). 한쪽이 지웠으면 그쪽은 none이다. */
export interface GitConflict {
  file: string; base: GitSide; mine: GitSide; theirs: GitSide;
  /** 충돌한 뒤에 사람이 고친 작업 파일. git이 적어 둔 그대로면 null이다 */
  edited: GitSide | null;
  names: Pick<GitDoing, "mine" | "theirs">; stamp: string;
  /** 세 쪽의 내용을 가리키는 값. 같으면 풀다 만 것을 이어 쓸 수 있다 */
  key: string;
}
const MARK = /^(?:<{7,}|>{7,})(?: .*)?$/gm;
/** 충돌 표시가 남았는지. 견준 글에 이미 있던 줄은 세지 않는다(충돌을 설명하는 문서에는 그런 줄이 있다). */
export function hasMarks(text: string, sides: readonly GitSide[]): boolean {
  const known = new Set(sides.flatMap((side) => (side.kind === "text" ? side.text.match(MARK) ?? [] : [])));
  return (text.match(MARK) ?? []).some((line) => !known.has(line));
}

// ── 봇의 차례 ──
/** 봇이 차례 하나를 도는 동안 이 저장소에서 바뀐 파일. 차례의 앞과 뒤를 견준 것이라, 그 사이에 사람이나 다른 봇이 고친 것도 들어 있다. 때는 모두 ms다. */
export interface GitTurn { bot: string; startedAt: number; endedAt: number; files: GitCommitFile[]; total: number; /** 더하고 지운 줄 */ added: number; deleted: number }

// ── 하는 일 ──
export interface GitPick {
  file: string; oldFile?: string; stamp: string;
  /** 일부 줄만. 없으면 파일 전체 */
  lines?: { digest: string; ranges: LineRange[] };
}
/** 봇이 검토할 두 브랜치와 기준 커밋. 검토 후에는 가져온 쪽의 커밋도 고정한다. */
export type GitReview = { branch: string; head: string; upstream: string };
export type GitReviewed = GitReview & { tip: string };
export type GitAction =
  | { do: "commit"; message: string; amend: boolean; /** 화면이 본 지금 커밋 */ head: string | null; files: GitPick[]; push: boolean }
  | { do: "discard"; files: GitPick[] }
  | { do: "restore"; discard: string }
  | { do: "fetch"; review?: GitReview }
  | { do: "pull"; how: "ff" | "merge" | "rebase"; reviewed?: GitReviewed }
  /** 보낼 곳은 서버가 정한다. 정할 수 없으면(GIT_TARGET) 사람이 고른 원격과 그 원격에서 쓸 브랜치 이름을 준다. */
  | { do: "push"; remote?: string; branch?: string; reviewed?: GitReviewed }
  /** start나 track을 주면 새로 만들어 옮긴다. start는 갈라질 커밋, track은 따라갈 원격 브랜치(origin/이름)다. */
  | { do: "switch"; branch: string; start?: string; track?: string }
  /** 옮기지 않고 만들기만 한다 */
  | { do: "branch"; branch: string; start: string }
  | { do: "branch-rename"; branch: string; name: string }
  | { do: "branch-delete"; branch: string; force: boolean }
  | { do: "stash"; message: string; untracked: boolean }
  | { do: "stash-apply"; stash: string; /** 꺼낸 뒤에도 스태시를 남긴다 */ keep?: boolean }
  | { do: "stash-drop"; stash: string }
  /** 그 브랜치를 지금 브랜치에 합친다. remote면 원격 브랜치의 이름(origin/이름)이다. */
  | { do: "merge"; branch: string; remote?: boolean }
  /** 지금 브랜치의 커밋을 그 브랜치 뒤에 다시 얹는다. 이미 보낸 커밋이 있으면 GIT_PUSHED로 거절하고, force를 주면 그래도 한다. */
  | { do: "rebase"; branch: string; remote?: boolean; force?: boolean }
  /** 오래된 커밋부터 하나씩 가져오거나 되돌린다 */
  | { do: "cherry-pick" | "revert"; commits: string[] }
  /** 충돌한 파일을 푼다. text는 푼 글, mine·theirs는 그쪽 그대로(그쪽이 지웠으면 지움), work는 지금 작업 파일 그대로다. */
  | { do: "resolve"; file: string; stamp: string; how: "text" | "mine" | "theirs" | "delete" | "work"; text?: string }
  /** 푼 파일을 다시 충돌한 모습으로 되돌린다 */
  | { do: "unresolve"; file: string }
  /** state는 화면이 본 하던 일이다. 그 사이 다른 일이 됐으면 하지 않는다. */
  | { do: "continue" | "skip" | "abort"; state: GitState };

export const GIT_ERRORS = {
  GIT_MISSING: "이 PC에 Git이 설치돼 있지 않습니다.", GIT_NOT_REPO: "Git 저장소가 아닙니다.", GIT_UNSAFE: "이 폴더의 소유자가 달라 Git이 열지 않습니다.",
  GIT_BUSY: "다른 Git 작업이 진행 중입니다. 끝난 뒤 다시 시도해 주세요.", GIT_CHANGED: "그 사이 내용이 바뀌었습니다. 다시 확인해 주세요.", GIT_NOTHING: "커밋할 내용이 없습니다.",
  GIT_IDENTITY: "커밋에 적을 이름과 이메일이 정해져 있지 않습니다.", GIT_HOOK: "저장소의 훅이 막았습니다.",
  GIT_AUTH: "원격 저장소에 로그인하지 못했습니다.", GIT_OFFLINE: "원격 저장소에 연결하지 못했습니다.", GIT_REFUSED: "원격 저장소가 받지 않았습니다.",
  GIT_REJECTED: "원격에 새 커밋이 있어 푸시하지 못했습니다. 먼저 가져와 주세요.", GIT_DIVERGED: "내 커밋과 원격의 커밋이 갈라졌습니다. 합칠 방법을 골라 주세요.",
  GIT_TARGET: "이 브랜치를 어디에 푸시할지 정할 수 없습니다. 푸시할 곳을 골라 주세요.",
  GIT_PUSHED: "이미 원격에 푸시한 커밋이 있습니다.", GIT_UNMERGED: "아직 합치지 않은 커밋이 있는 브랜치입니다.", GIT_EXISTS: "같은 이름의 브랜치가 이미 있습니다.",
  GIT_DIRTY: "커밋하지 않은 변경이 덮이게 됩니다. 커밋하거나 스태시에 넣은 뒤 다시 시도해 주세요.", GIT_CONFLICT: "충돌이 있습니다. 풀고 나서 계속해 주세요.",
  GIT_LOCKED: "다른 프로그램이 쓰고 있어 읽거나 바꿀 수 없는 파일이 있습니다. 그 프로그램에서 파일을 닫고 다시 시도해 주세요.", GIT_LONG_PATH: "경로가 너무 길어 Windows에서 만들 수 없는 파일이 있습니다.",
  GIT_IGNORED: "Git이 무시하는 파일이 덮이게 됩니다. 그 파일을 다른 곳으로 옮긴 뒤 다시 시도해 주세요.",
  GIT_GONE: "되살릴 내용이 남아 있지 않습니다. 되돌린 기록은 Relay를 다시 켜면 사라집니다.",
  GIT_TIMEOUT: "Git이 제때 끝나지 않아 멈췄습니다.", GIT_CANCELLED: "멈췄습니다.", GIT_FAILED: "Git이 일을 끝내지 못했습니다.",
} as const;
export type GitErrorCode = keyof typeof GIT_ERRORS;

/** code는 GitErrorCode이거나 요청을 거절한 다른 코드다. detail은 git이 낸 말 가운데 까닭이 적힌 줄, files는 그 사이 바뀌었거나 덮일 파일이다. */
export interface GitRunError { code: string; message: string; detail?: string; files?: string[] }
/** 쓰기는 모두 실행 하나로 남는다. 화면은 id를 스스로 만들어 보내고, 같은 id를 다시 보내면 같은 실행을 돌려받는다. */
export interface GitRun {
  id: string; path: string; action: GitAction["do"]; /** 무엇에 대한 일인지 한 줄로: 커밋 글의 첫 줄, 되돌린 파일, 브랜치의 이름 */ about: string;
  state: "running" | "done" | "failed" | "cancelled";
  startedAt: number; endedAt: number | null;
  /** git과 훅이 낸 글의 끝부분(64KB까지, 목록에서는 4KB까지) */
  output: string;
  error: GitRunError | null;
  /** 만든 커밋, 가져오거나 합쳐서 옮겨 간 커밋, 지운 브랜치의 마지막 커밋, 넣은 스태시, 옮기며 두고 온 커밋(어느 브랜치에도 없을 때만) */
  commit?: string;
  /** 가져오거나 보내거나 합친 커밋의 수. 리베이스는 다시 얹은 내 커밋의 수 */
  count?: number;
  /** 「커밋하고 보내기」에서 커밋은 됐지만 보내지 못한 까닭 */
  unsent?: GitRunError;
  /** 되돌리기, 그리고 그만두거나 건너뛰며 지워진 다른 변경: 다시 살릴 때 쓰는 번호. 되살리기: 모두 되살린 번호(일부만 되살렸으면 없다) */
  discard?: string;
  /** 일은 됐지만 알릴 것 */
  note?: string;
}

const READ = /^\/api\/v1\/git\/(?:repo|status|content|blob|log|commit|branches|stashes|conflict|turn|runs(?:\/[A-Za-z0-9_-]{1,64})?)$/;
const WRITE = /^\/api\/v1\/git\/(?:repos|runs(?:\/[A-Za-z0-9_-]{1,64}\/cancel)?)$/;
export const GIT_API = /^\/api\/v1\/git\//;
/** 다른 PC에 건네도 되는 Git 요청인지. 원격 서버·PC·브라우저가 같은 목록을 본다. */
export const pcGitRequest = (method: string, pathname: string): boolean => (method === "GET" ? READ : method === "POST" ? WRITE : null)?.test(pathname) ?? false;
