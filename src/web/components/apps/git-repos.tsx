import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQueries } from "@tanstack/react-query";
import { Popover } from "radix-ui";
import { Check, ChevronDown, CircleAlert, FolderGit2, FolderOpen, GitBranch, LoaderCircle, X } from "lucide-react";
import type { ChatSpacesResponse } from "@relay/core";
import { browserMode } from "../../lib/browser-mode";
import { useSpaces } from "../../lib/chat-spaces";
import { barePath, getJson, peerPath, peerRef } from "../../lib/files";
import { copyText } from "../../lib/feedback";
import { GitError, samePath, useGit, useReposAt, useReposIn, type RepoRef } from "../../lib/git";
import { awaySpace, foldersOf, knownFolder, usePcOf, usePcs, type PcOf } from "../../lib/pcs";
import { closePanel, openPanel } from "../../mobile/nav";
import { PanelSlot, useMobileApp } from "../../mobile/slots";
import { Button } from "../ui/button";
import { FolderPickerDialog } from "./folder-picker";
import { sizable } from "../desktop/panel-size";

/* 볼 저장소를 고르는 화면과, 저장소를 열지 못했을 때의 안내. */

type Found = RepoRef & { branch: string | null; recent?: true; /** 최근에 열었는데 지금은 찾을 수 없다 */ lost?: true; /** 그 저장소가 있는 PC에 묻지 못한 까닭 */ error?: Error };

/** 스페이스의 작업 폴더. 다른 PC의 스페이스면 실제 경로를 그 PC에 묻는다. 꺼진 PC의 것은 알 수 없어 뺀다. */
function useSpaceFolders(): string[] {
  const spaces = useSpaces((state) => state.items);
  useEffect(() => { void useSpaces.getState().refresh(); }, []);
  const away = useMemo(() => [...new Set(spaces.filter(awaySpace).map((space) => space.deviceId))], [spaces]), { data: pcs } = usePcs(away.length > 0, 60_000);
  const theirs = useQueries({
    queries: away.map((id) => ({
      queryKey: ["relay", "spaces-of", id], enabled: pcs?.some((pc) => pc.id === id && pc.online) ?? false, retry: false, staleTime: 60_000,
      queryFn: ({ signal }: { signal: AbortSignal }) => getJson<ChatSpacesResponse>(`/api/v1/pcs/${encodeURIComponent(id)}/chats/spaces`, signal),
    })),
    combine: (answers) => answers.flatMap(({ data }, i) => (data?.items ?? []).filter(knownFolder).map((space) => peerRef(away[i]!, space.workDir!))),
  });
  return useMemo(() => [...new Set([...foldersOf(spaces), ...theirs])], [spaces, theirs]);
}

/** 최근에 연 저장소와 스페이스의 폴더에서 찾은 저장소. 같은 저장소는 한 번만 보인다. */
function useKnownRepos() {
  const recent = useGit((state) => state.recent), folders = useSpaceFolders();
  const paths = useMemo(() => [...new Set([...recent.map((item) => item.path), ...folders])].slice(0, 200), [recent, folders]);
  const { reposAt, errorAt, loading, retry } = useReposIn(paths);
  const mine: Found[] = recent.map((item) => {
    const repos = reposAt(item.path), repo = repos?.find((one) => samePath(one.path, item.path)), error = peerPath(item.path) ? errorAt(item.path) : null;
    return { ...item, branch: repo?.branch ?? null, recent: true, ...(repos && !repo ? { lost: true as const } : {}), ...(error ? { error } : {}) };
  });
  const others: Found[] = [];
  for (const folder of folders) for (const { path, name, branch } of reposAt(folder) ?? []) if (![...mine, ...others].some((item) => samePath(item.path, path))) others.push({ path, name, branch });
  // 다른 PC의 까닭은 그 저장소의 줄에 적는다. 여기서는 이 PC의 것만 알린다.
  const here = paths.find((path) => !peerPath(path));
  return { mine, others, loading, error: here === undefined ? null : errorAt(here), retry };
}

/** 한 줄에 둘 경로. 길면 가운데를 줄여 마지막 폴더를 남긴다. */
export function PathText({ path }: { path: string }) {
  const cut = Math.max(0, path.lastIndexOf("/"), path.lastIndexOf("\\"));
  // 빈 칸을 남기면 옆 글과 밑줄이 맞지 않는다.
  return <span className="git-path">{cut > 0 && <span>{path.slice(0, cut)}</span>}<span>{path.slice(cut)}</span></span>;
}

/** 위아래 화살표로 줄(rows) 사이를 옮긴다. */
export const roam = (rows: string) => (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(rows)), at = all.indexOf(document.activeElement as HTMLElement);
  event.preventDefault();
  all[Math.max(0, Math.min(all.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
};
const roamPlaces = roam(".git-place-open");

function PlaceRow({ item, current, onPick }: { item: Found; current: boolean; onPick: (repo: RepoRef) => void }) {
  const pc = usePcOf(item.path), trouble = item.error ? troubleOf(item.error, pc).title : item.lost ? "저장소를 찾을 수 없습니다" : null;
  return <div className="git-place" data-current={current ? "" : undefined} data-lost={trouble ? "" : undefined}>
    <button type="button" className="git-place-open" aria-current={current || undefined} data-tooltip={barePath(item.path)} onClick={() => onPick(item)}>
      <FolderGit2 aria-hidden="true" />
      <span className="git-place-text"><strong>{item.name}</strong><small>{pc?.name && !item.error && <b>{pc.name}</b>}{trouble ?? <PathText path={barePath(item.path)} />}</small></span>
      {item.branch && <span className="git-place-branch"><GitBranch aria-hidden="true" /><span>{item.branch}</span></span>}
      {current && <Check className="git-place-check" aria-hidden="true" />}
    </button>
    {item.recent && !current && <button type="button" className="git-place-drop" aria-label={`최근 목록에서 지우기: ${item.name}`} data-tooltip="최근 목록에서 지우기" onClick={() => useGit.getState().drop(item.path)}><X aria-hidden="true" /></button>}
  </div>;
}

function Places({ onPick }: { onPick: (repo: RepoRef) => void }) {
  const { mine, others, loading, error, retry } = useKnownRepos(), now = useGit((state) => state.repo);
  // 다른 앱이 열려던 폴더를 찾지 못해 여기서 다른 저장소를 골랐으면, 거기서 보려던 파일이나 봇의 차례를 이 저장소에서 찾지 않는다.
  const pick = (repo: RepoRef) => { useGit.setState({ wanted: null, seek: null }); onPick(repo); };
  const list = (title: string, items: Found[]) => items.length > 0 && <section className="git-places" aria-label={title}>
    <h3>{title}</h3>
    {items.map((item) => <PlaceRow key={item.path} item={item} current={now !== null && samePath(now.path, item.path)} onPick={pick} />)}
  </section>;
  return <div className="git-places-all" onKeyDown={roamPlaces}>
    {list("최근", mine)}
    {list("스페이스", others)}
    {loading && <p className="git-places-note" role="status"><LoaderCircle className="git-spin" aria-hidden="true" />저장소를 찾고 있습니다</p>}
    {error && <p className="git-places-note" role="alert">{error.message}<button type="button" onClick={retry}>다시 시도</button></p>}
  </div>;
}

/** 폴더 고르기 창과 그것을 여는 길. 저장소 안의 폴더나 저장소들이 든 폴더를 골라도 된다.
 *  브라우저로 연 화면에는 「이 PC」가 없으므로 켜져 있는 PC마다 길을 하나씩 둔다. */
function useFolderPick(back: () => void) {
  const [open, setOpen] = useState(false), [pc, setPc] = useState<{ id: string; name: string }>(), { data } = usePcs(browserMode), online = data?.filter((item) => item.online) ?? [];
  const browse = (at?: { id: string; name: string }) => { setPc(at && { id: at.id, name: at.name }); setOpen(true); };
  return {
    ways: browserMode ? online.map((item) => ({ id: item.id, label: online.length > 1 ? `${item.name}에서 폴더 고르기` : "폴더 고르기", browse: () => browse(item) })) : [{ id: "here", label: "폴더 고르기", browse: () => browse() }],
    /** 브라우저로 열었는데 켜져 있는 PC가 하나도 없다 */
    alone: browserMode && data !== undefined && !online.length,
    dialog: <FolderPickerDialog key={pc?.id} open={open} title={pc ? `${pc.name}의 Git 저장소 폴더 고르기` : "Git 저장소 폴더 고르기"} pc={pc} taken={[]}
      onPick={(path) => useGit.getState().open({ path: pc ? peerRef(pc.id, path) : path })} onClose={() => setOpen(false)} onCloseFocus={back} />,
  };
}
const Alone = () => <p className="git-places-note">연결된 PC가 없습니다. 저장소가 있는 PC에서 Relay를 켜 두면 여기에 나타납니다.</p>;

/** 도구 줄의 저장소 단추. 휴대폰에서는 왼쪽 패널을 연다. */
export function RepoPicker() {
  const mobile = useMobileApp() !== null, repo = useGit((state) => state.repo), pc = usePcOf(repo?.path ?? null), [open, setOpen] = useState(false), trigger = useRef<HTMLButtonElement>(null);
  const { ways, dialog } = useFolderPick(() => trigger.current?.focus());
  const chip = <button ref={trigger} type="button" className="git-chip" data-kind="repo" aria-label={repo ? `저장소: ${repo.name}` : "저장소 고르기"} data-tooltip={open ? undefined : repo ? barePath(repo.path) : "저장소 고르기"} onClick={mobile ? () => openPanel("left") : undefined}>
    <FolderGit2 aria-hidden="true" /><span>{repo?.name ?? "저장소 고르기"}</span>{pc?.name && <small>{pc.name}</small>}<ChevronDown className="git-chip-open" aria-hidden="true" />
  </button>;
  if (mobile) return chip;
  return <>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{chip}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content {...sizable("git-repos")} className="git-menu material-menu" align="start" sideOffset={6} collisionPadding={12} aria-label="저장소 고르기">
          <Places onPick={(picked) => { setOpen(false); useGit.getState().choose(picked); }} />
          {ways.map(({ id, label, browse }) => <button key={id} type="button" className="git-menu-foot" onClick={() => { setOpen(false); browse(); }}><FolderOpen aria-hidden="true" />{label}…</button>)}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    {dialog}
  </>;
}

/** 휴대폰의 왼쪽 패널. 저장소를 고르면 패널이 닫히고 그 저장소의 목록이 보인다. children은 저장소 위에 둔다(이력을 볼 때의 브랜치). */
export function RepoPanel({ children }: { children?: ReactNode }) {
  const { ways, alone, dialog } = useFolderPick(() => document.getElementById("m-open-left")?.focus());
  return <>
    <PanelSlot side="left" title={children ? "브랜치와 저장소" : "저장소"}><div className="m-list"><div className="m-list-scroll">
      {children}
      <Places onPick={(picked) => { useGit.getState().choose(picked); closePanel(); }} />
      {alone && <Alone />}
      {ways.map(({ id, label, browse }) => <button key={id} type="button" className="git-menu-foot" onClick={() => { closePanel(); browse(); }}><FolderOpen aria-hidden="true" />{label}</button>)}
    </div></div></PanelSlot>
    {dialog}
  </>;
}

/** 가운데에 놓는 안내. 빈 화면과 오류가 함께 쓴다. 서버의 오류 문장도 제목이 되므로 끝의 마침표는 뺀다. */
export function GitNotice({ icon, title, tone, children }: { icon: ReactNode; title: string; tone?: "error"; children?: ReactNode }) {
  return <div className="git-notice" data-tone={tone} role={tone === "error" ? "alert" : undefined}><span className="git-notice-icon" aria-hidden="true">{icon}</span><strong>{title.replace(/\.$/, "")}</strong>{children}</div>;
}
export const GitWait = ({ children }: { children: ReactNode }) => <div className="git-wait" role="status"><LoaderCircle className="git-spin" aria-hidden="true" />{children}</div>;

/** 저장소를 읽지 못한 까닭과 할 일. 다른 PC의 저장소면 어느 쪽을 고쳐야 하는지까지 알린다. known은 그 저장소를 이미 읽고 있다는 뜻이다. */
function troubleOf(error: Error, pc: PcOf | null, known = false): { title: string; about?: string } {
  const code = error instanceof GitError ? error.code : null, name = pc?.name ?? "그 PC";
  if (code === "GIT_MISSING") return { title: pc ? `${name}에서 Git을 찾을 수 없습니다` : error.message, about: `${pc ? "그 PC에 " : ""}Git을 설치한 뒤(git-scm.com) 다시 시도해 주세요. 설치하는 동안 Relay를 끄지 않아도 됩니다.` };
  if (code === "PC_OFFLINE") return pc ? { title: `${name}에 연결할 수 없습니다`, about: "그 PC가 켜져 있고 Relay가 실행 중인지 확인해 주세요. 파일과 채팅 나누기를 모두 꺼 둔 PC도 이렇게 보입니다." } : { title: "연결된 PC가 없습니다", about: "저장소가 있는 PC에서 Relay를 켜 두면 여기에서 볼 수 있습니다." };
  if (code === "PC_TIMEOUT") return { title: `${name}에서 답이 오지 않습니다`, about: "PC가 잠들었거나 연결이 끊겼을 수 있습니다. 잠시 뒤 다시 시도해 주세요." };
  if (code === "GIT_LOCKED") return { title: "다른 프로그램이 쓰고 있는 파일입니다", about: `${pc ? "그 PC의 " : "그 "}프로그램에서 파일을 닫은 뒤 다시 시도해 주세요.` };
  // 저장소는 읽히는데 이 길만 모르면, 그 뒤에 생긴 기능을 모르는 PC다.
  if (code === "PC_NO_GIT" || (code === "NOT_FOUND" && known)) return { title: `${name}의 Relay가 옛 버전입니다`, about: "그 PC에서 Relay를 업데이트하면 볼 수 있습니다." };
  if (code === "PC_NO_FILES") return { title: `${name}의 파일 나누기가 꺼져 있습니다`, about: "그 PC의 config.json에서 remote.shareFiles를 true로 바꾸고 Relay를 다시 켜면 저장소를 볼 수 있습니다." };
  // 서버가 이 길을 모르거나(옛 서버), 기기 목록에서 지워진 PC다.
  if (code === "NOT_FOUND" && pc?.missing) return { title: "이 저장소의 PC가 기기 목록에 없습니다", about: "그 PC에서 Relay에 다시 로그인하면 볼 수 있습니다." };
  if (code === "NOT_FOUND") return { title: "원격 서버를 업데이트해 주세요", about: "지금 서버는 다른 PC의 저장소를 이어 주지 못하는 옛 버전입니다." };
  return { title: error.message };
}

/** 저장소를 읽지 못했을 때의 화면. */
export function GitTrouble({ error, path, known, onRetry }: { error: Error; path: string; /** 변경 목록은 읽은 저장소다 */ known?: boolean; onRetry: () => void }) {
  const pc = usePcOf(path), { title, about } = troubleOf(error, pc, known), code = error instanceof GitError ? error.code : null, output = error instanceof GitError ? error.output : null;
  const fix = `git config --global --add safe.directory "${barePath(path).replaceAll("\\", "/")}"`;
  return <GitNotice icon={<CircleAlert />} title={title} tone="error">
    {about && <p>{about}</p>}
    {code === "GIT_NOT_REPO" && <p>{barePath(path)}</p>}
    {code === "GIT_UNSAFE" && <><p>이 저장소를 믿는다면 {pc ? "그 PC의 " : ""}터미널에서 아래 명령을 실행해 주세요. Relay가 대신 바꾸지 않습니다.</p><code className="git-fix">{fix}</code></>}
    {output && <details className="git-output"><summary>Git이 낸 글</summary><pre>{output}</pre></details>}
    <div className="git-notice-actions">
      {code === "GIT_UNSAFE" && <Button type="button" size="sm" onClick={() => void copyText(fix)}>명령 복사</Button>}
      <Button type="button" size="sm" variant="secondary" onClick={onRetry}>다시 시도</Button>
    </div>
  </GitNotice>;
}

/** 저장소를 아직 고르지 않았을 때. */
export function GitStart() {
  const button = useRef<HTMLButtonElement>(null), { ways, alone, dialog } = useFolderPick(() => button.current?.focus());
  return <div className="git-start">
    <header><FolderGit2 aria-hidden="true" /><h2>어느 저장소를 볼까요?</h2><p>에이전트가 고친 내용을 비교해 볼 수 있습니다. 저장소 안의 폴더를 골라도 됩니다.</p></header>
    <Places onPick={(picked) => useGit.getState().choose(picked)} />
    {alone && <Alone />}
    {ways.map(({ id, label, browse }, i) => <Button key={id} ref={i === 0 ? button : undefined} type="button" size="sm" onClick={browse}><FolderOpen aria-hidden="true" />{label}</Button>)}
    {dialog}
  </div>;
}

/** 고른 폴더에서 저장소를 찾는다. 하나면 바로 열고, 여럿이면 고르게 한다. */
export function GitPlace({ path }: { path: string }) {
  const found = useReposAt(path), repos = found.data?.repos, kept = useGit((state) => state.repo);
  const button = useRef<HTMLButtonElement>(null), { ways, dialog } = useFolderPick(() => button.current?.focus());
  const only = repos?.length === 1 ? repos[0]! : null;
  useEffect(() => { if (only) useGit.getState().choose(only); }, [only]);
  if (found.error) return <GitTrouble error={found.error} path={path} onRetry={() => void found.refetch()} />;
  if (!repos || only) return <GitWait>저장소를 찾고 있습니다</GitWait>;
  const back = kept && <Button type="button" size="sm" variant="secondary" onClick={() => useGit.getState().back()}>{kept.name} 저장소로 돌아가기</Button>;
  if (!repos.length) return <GitNotice icon={<FolderGit2 />} title="이 폴더에는 Git 저장소가 없습니다">
    <p>{barePath(path)}</p>
    <div className="git-notice-actions">{ways.map(({ id, label, browse }, i) => <Button key={id} ref={i === 0 ? button : undefined} type="button" size="sm" onClick={browse}><FolderOpen aria-hidden="true" />{ways.length > 1 ? label : "다른 폴더 고르기"}</Button>)}{back}</div>
    {dialog}
  </GitNotice>;
  return <div className="git-start">
    <header><FolderGit2 aria-hidden="true" /><h2>저장소 {repos.length}개를 찾았습니다</h2><p>{barePath(path)}</p></header>
    <div className="git-places-all" onKeyDown={roamPlaces}><section className="git-places" aria-label="찾은 저장소">
      {repos.map((repo) => <PlaceRow key={repo.path} item={repo} current={false} onPick={(picked) => useGit.getState().choose(picked)} />)}
    </section></div>
    {back}
  </div>;
}
