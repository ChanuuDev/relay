import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Popover } from "radix-ui";
import { Check, ChevronDown, CircleAlert, FolderGit2, FolderOpen, GitBranch, LoaderCircle, X } from "lucide-react";
import { useSpaces } from "../../lib/chat-spaces";
import { barePath } from "../../lib/files";
import { copyText } from "../../lib/feedback";
import { GitError, samePath, useGit, useGitRepos, type GitRepo, type RepoRef } from "../../lib/git";
import { awaySpace } from "../../lib/pcs";
import { Button } from "../ui/button";
import { FolderPickerDialog } from "./folder-picker";

/* 볼 저장소를 고르는 화면과, 저장소를 열지 못했을 때의 안내. */

type Found = RepoRef & { branch: string | null; /** 최근에 열었는데 지금은 찾을 수 없다 */ lost?: true; recent?: true };

/** 최근에 연 저장소와 스페이스의 폴더에서 찾은 저장소. 같은 저장소는 한 번만 보인다. */
function useKnownRepos() {
  const recent = useGit((state) => state.recent), spaces = useSpaces((state) => state.items);
  useEffect(() => { void useSpaces.getState().refresh(); }, []);
  const folders = useMemo(() => [...new Set(spaces.filter((space) => space.workDir && !space.workDirIssue && !awaySpace(space)).map((space) => space.workDir!))], [spaces]);
  const paths = useMemo(() => [...new Set([...recent.map((item) => item.path), ...folders])].slice(0, 200), [recent, folders]);
  const found = useGitRepos(paths);
  const reposAt = (path: string) => found.data?.find((item) => samePath(item.path, path))?.repos;
  const mine: Found[] = recent.map((item) => {
    const repo = reposAt(item.path)?.find((one) => samePath(one.path, item.path));
    return { ...item, branch: repo?.branch ?? null, recent: true, ...(found.data && !repo ? { lost: true as const } : {}) };
  });
  const others: Found[] = [];
  for (const folder of folders) for (const { path, name, branch } of reposAt(folder) ?? []) if (![...mine, ...others].some((item) => samePath(item.path, path))) others.push({ path, name, branch });
  return { mine, others, loading: found.isLoading, error: found.error, retry: () => void found.refetch() };
}

/** 위아래 화살표로 줄 사이를 옮긴다. */
function roam(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(".git-place-open")), at = rows.indexOf(document.activeElement as HTMLElement);
  event.preventDefault();
  rows[Math.max(0, Math.min(rows.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
}

function PlaceRow({ item, current, onPick }: { item: Found; current: boolean; onPick: (repo: RepoRef) => void }) {
  return <div className="git-place" data-current={current ? "" : undefined} data-lost={item.lost ? "" : undefined}>
    <button type="button" className="git-place-open" aria-current={current || undefined} data-tooltip={barePath(item.path)} onClick={() => onPick(item)}>
      <FolderGit2 aria-hidden="true" />
      <span className="git-place-text"><strong>{item.name}</strong><small>{item.lost ? "저장소를 찾을 수 없습니다" : barePath(item.path)}</small></span>
      {item.branch && <span className="git-place-branch"><GitBranch aria-hidden="true" /><span>{item.branch}</span></span>}
      {current && <Check className="git-place-check" aria-hidden="true" />}
    </button>
    {item.recent && !current && <button type="button" className="git-place-drop" aria-label={`최근 목록에서 지우기: ${item.name}`} data-tooltip="최근 목록에서 지우기" onClick={() => useGit.getState().drop(item.path)}><X aria-hidden="true" /></button>}
  </div>;
}

function Places({ onPick }: { onPick: (repo: RepoRef) => void }) {
  const { mine, others, loading, error, retry } = useKnownRepos(), now = useGit((state) => state.repo);
  const list = (title: string, items: Found[]) => items.length > 0 && <section className="git-places" aria-label={title}>
    <h3>{title}</h3>
    {items.map((item) => <PlaceRow key={item.path} item={item} current={now !== null && samePath(now.path, item.path)} onPick={onPick} />)}
  </section>;
  return <div className="git-places-all" onKeyDown={roam}>
    {list("최근", mine)}
    {list("스페이스", others)}
    {loading && <p className="git-places-note" role="status"><LoaderCircle className="git-spin" aria-hidden="true" />저장소를 찾고 있습니다</p>}
    {error && <p className="git-places-note" role="alert">{error.message}<button type="button" onClick={retry}>다시 시도</button></p>}
  </div>;
}

/** 폴더 고르기 창과 그것을 여는 단추. 저장소 안의 폴더나 저장소들이 든 폴더를 골라도 된다. */
function useFolderPick(back: () => void) {
  const [open, setOpen] = useState(false);
  return { browse: () => setOpen(true), dialog: <FolderPickerDialog open={open} title="Git 저장소 폴더 고르기" taken={[]} onPick={(path) => useGit.getState().open({ path })} onClose={() => setOpen(false)} onCloseFocus={back} /> };
}

/** 도구 줄의 저장소 단추. */
export function RepoPicker() {
  const repo = useGit((state) => state.repo), [open, setOpen] = useState(false), trigger = useRef<HTMLButtonElement>(null);
  const { browse, dialog } = useFolderPick(() => trigger.current?.focus());
  return <>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button ref={trigger} type="button" className="git-chip" data-kind="repo" aria-label={repo ? `저장소: ${repo.name}` : "저장소 고르기"} data-tooltip={open ? undefined : repo ? barePath(repo.path) : "저장소 고르기"}>
          <FolderGit2 aria-hidden="true" /><span>{repo?.name ?? "저장소 고르기"}</span><ChevronDown className="git-chip-open" aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="git-menu material-menu" align="start" sideOffset={6} collisionPadding={12} aria-label="저장소 고르기">
          <Places onPick={(picked) => { setOpen(false); useGit.getState().choose(picked); }} />
          <button type="button" className="git-menu-foot" onClick={() => { setOpen(false); browse(); }}><FolderOpen aria-hidden="true" />폴더 고르기…</button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    {dialog}
  </>;
}

/** 가운데에 놓는 안내. 빈 화면과 오류가 함께 쓴다. 서버의 오류 문장도 제목이 되므로 끝의 마침표는 뺀다. */
export function GitNotice({ icon, title, tone, children }: { icon: ReactNode; title: string; tone?: "error"; children?: ReactNode }) {
  return <div className="git-notice" data-tone={tone} role={tone === "error" ? "alert" : undefined}><span className="git-notice-icon" aria-hidden="true">{icon}</span><strong>{title.replace(/\.$/, "")}</strong>{children}</div>;
}
export const GitWait = ({ children }: { children: ReactNode }) => <div className="git-wait" role="status"><LoaderCircle className="git-spin" aria-hidden="true" />{children}</div>;

/** 저장소를 읽지 못한 까닭과 다음에 할 일. */
export function GitTrouble({ error, path, onRetry }: { error: Error; path: string; onRetry: () => void }) {
  const code = error instanceof GitError ? error.code : null, output = error instanceof GitError ? error.output : null;
  const fix = `git config --global --add safe.directory "${barePath(path).replaceAll("\\", "/")}"`;
  return <GitNotice icon={<CircleAlert />} title={error.message} tone="error">
    {code === "GIT_MISSING" && <p>git-scm.com에서 Git을 설치한 뒤 다시 시도해 주세요. 설치하는 동안 Relay를 끄지 않아도 됩니다.</p>}
    {code === "GIT_NOT_REPO" && <p>{barePath(path)}</p>}
    {code === "GIT_UNSAFE" && <><p>이 저장소를 믿는다면 터미널에서 아래 명령을 실행해 주세요. Relay가 대신 바꾸지 않습니다.</p><code className="git-fix">{fix}</code></>}
    {output && <details className="git-output"><summary>Git이 낸 글</summary><pre>{output}</pre></details>}
    <div className="git-notice-actions">
      {code === "GIT_UNSAFE" && <Button type="button" size="sm" onClick={() => void copyText(fix)}>명령 복사</Button>}
      <Button type="button" size="sm" variant="secondary" onClick={onRetry}>다시 시도</Button>
    </div>
  </GitNotice>;
}

/** 저장소를 아직 고르지 않았을 때. */
export function GitStart() {
  const button = useRef<HTMLButtonElement>(null), { browse, dialog } = useFolderPick(() => button.current?.focus());
  return <div className="git-start">
    <header><FolderGit2 aria-hidden="true" /><h2>어느 저장소를 볼까요?</h2><p>에이전트가 고친 내용을 비교해 볼 수 있습니다. 저장소 안의 폴더를 골라도 됩니다.</p></header>
    <Places onPick={(picked) => useGit.getState().choose(picked)} />
    <Button ref={button} type="button" size="sm" onClick={browse}><FolderOpen aria-hidden="true" />폴더 고르기</Button>
    {dialog}
  </div>;
}

/** 고른 폴더에서 저장소를 찾는다. 하나면 바로 열고, 여럿이면 고르게 한다. */
export function GitPlace({ path }: { path: string }) {
  const paths = useMemo(() => [path], [path]), found = useGitRepos(paths), repos: GitRepo[] | undefined = found.data?.[0]?.repos, kept = useGit((state) => state.repo);
  const button = useRef<HTMLButtonElement>(null), { browse, dialog } = useFolderPick(() => button.current?.focus());
  const only = repos?.length === 1 ? repos[0]! : null;
  useEffect(() => { if (only) useGit.getState().choose(only); }, [only]);
  if (found.error) return <GitTrouble error={found.error} path={path} onRetry={() => void found.refetch()} />;
  if (!repos || only) return <GitWait>저장소를 찾고 있습니다</GitWait>;
  const back = kept && <Button type="button" size="sm" variant="secondary" onClick={() => useGit.getState().back()}>{kept.name} 저장소로 돌아가기</Button>;
  if (!repos.length) return <GitNotice icon={<FolderGit2 />} title="이 폴더에는 Git 저장소가 없습니다">
    <p>{barePath(path)}</p>
    <div className="git-notice-actions"><Button ref={button} type="button" size="sm" onClick={browse}><FolderOpen aria-hidden="true" />다른 폴더 고르기</Button>{back}</div>
    {dialog}
  </GitNotice>;
  return <div className="git-start">
    <header><FolderGit2 aria-hidden="true" /><h2>저장소 {repos.length}개를 찾았습니다</h2><p>{barePath(path)}</p></header>
    <div className="git-places-all" onKeyDown={roam}><section className="git-places" aria-label="찾은 저장소">
      {repos.map((repo) => <PlaceRow key={repo.path} item={repo} current={false} onPick={(picked) => useGit.getState().choose(picked)} />)}
    </section></div>
    {back}
  </div>;
}
