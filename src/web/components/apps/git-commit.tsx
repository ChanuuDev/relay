import type { ReactNode, RefObject } from "react";
import { Cloud, Copy, GitBranch, Tag } from "lucide-react";
import type { GitCommit, GitCommitDetail } from "@relay/core";
import { openApp } from "../../lib/app-intent";
import { copyText } from "../../lib/feedback";
import { barePath, formatDate } from "../../lib/files";
import { useGit, type GitFile, type RepoRef } from "../../lib/git";
import { agoOf, shortId, type Label } from "../../lib/git-log";
import type { Sync } from "../../lib/git-sync";
import type { Row } from "../../lib/git-rows";
import type { MenuEntry } from "../desktop/menu";
import { Button } from "../ui/button";
import { FileList, type OpenMenu } from "./git-files";
import { GitTrouble, GitWait } from "./git-repos";

/* 고른 커밋 하나: 글과 쓴 사람, 바뀐 파일. 데스크톱은 이력의 오른쪽 칸, 휴대폰은 목록 위로 들어오는 화면이다. */

const dateOf = (seconds: number) => formatDate(new Date(seconds * 1000).toISOString());

/** 커밋에 붙은 브랜치·태그의 이름표. limit보다 많으면 나머지는 수로 줄인다. */
export function RefLabels({ labels, limit = Infinity }: { labels: readonly Label[]; limit?: number }) {
  const shown = labels.length > limit ? labels.slice(0, limit) : labels, rest = labels.slice(shown.length);
  return <>
    {shown.map(({ kind, name, current, synced, about }) => <span key={`${kind}:${name}`} className="git-label" data-kind={kind} data-current={current ? "" : undefined} data-tooltip={about}>
      {kind === "tag" ? <Tag aria-hidden="true" /> : kind === "remote" ? <Cloud aria-hidden="true" /> : <GitBranch aria-hidden="true" />}<span>{name}</span>{synced && <Cloud aria-label="원격에도 있음" />}
    </span>)}
    {rest.length > 0 && <span className="git-label" data-kind="more" data-tooltip={rest.map((label) => label.about).join(", ")}>+{rest.length}</span>}
  </>;
}

/** 커밋 하나를 지금 브랜치에 가져오거나 되돌리는 일. inside는 지금 브랜치에 이미 든 커밋인지로, 알 수 없으면 null이다. off면 지금은 할 수 없다. */
export type Carry = { sync: Sync; inside: boolean | null; off: boolean };
/** 커밋에 할 수 있는 일. chosen은 지금 고른 커밋이고, 다른 커밋의 메뉴에서 둘을 견줄 때 쓴다. 옛 버전의 PC면 branch와 carry가 null이다. 합치기 커밋은 어느 쪽을 기준으로 할지 정할 수 없어 가져오거나 되돌리지 않는다. */
export function commitItems(repo: RepoRef, commit: GitCommit, { chosen, head, between, branch, carry }: { chosen: string | null; head: string | null; between: (one: string, other: string) => void; branch: (() => void) | null; carry: Carry | null }): MenuEntry[] {
  const other = chosen && chosen !== commit.id ? chosen : head !== commit.id ? head : null, trace = useGit.getState().trace;
  return [
    ...(trace !== null ? [{ kind: "item" as const, id: "whole", label: "이 커밋 전체 보기", onSelect: () => useGit.getState().follow(null, null, commit.id) }] : []),
    { kind: "item", id: "between", label: other !== null && other === chosen ? "고른 커밋과 비교" : "지금 커밋과 비교", disabled: other === null, onSelect: () => between(other!, commit.id) },
    ...(branch ? [{ kind: "item" as const, id: "branch-here", label: "여기서 새 브랜치…", onSelect: branch }] : []),
    ...(carry && commit.parents.length < 2 ? [
      { kind: "item" as const, id: "cherry-pick", label: "지금 브랜치에 가져오기…", disabled: carry.off || carry.inside === true, onSelect: () => carry.sync.ask({ kind: "cherry-pick", commit }) },
      { kind: "item" as const, id: "revert", label: "이 커밋 되돌리기…", disabled: carry.off || carry.inside === false, onSelect: () => carry.sync.ask({ kind: "revert", commit }) }] : []),
    { kind: "item", id: "chat-commit", label: "채팅에 붙이기", onSelect: () => void openApp("chat", { text: `커밋 ${commit.id} 「${commit.subject}」 (저장소 ${barePath(repo.path)})` }) },
    { kind: "separator", id: "copies" },
    { kind: "item", id: "copy-hash", label: "해시 복사", onSelect: () => void copyText(commit.id) },
    { kind: "item", id: "copy-subject", label: "제목 복사", onSelect: () => void copyText(commit.subject) },
  ];
}

function Hash({ id, label, onOpen }: { id: string; label?: string; onOpen?: () => void }) {
  return onOpen ? <button type="button" className="git-hash" data-tooltip={label ?? "이 커밋 보기"} onClick={onOpen}>{shortId(id)}</button>
    : <button type="button" className="git-hash" aria-label={`해시 복사: ${shortId(id)}`} data-tooltip="전체 해시 복사" onClick={() => void copyText(id)}>{shortId(id)}<Copy aria-hidden="true" /></button>;
}

type Seen = { /** 이력에 있는 커밋. 읽지 않은 범위의 커밋이면 없다 */ commit: GitCommit | null; id: string };

export function CommitPane({ repo, now, base, stash, tools, detail, stale, error, labels, files, current, mobile, onRetry, onFile, onOpenMenu, onEnter, onCommit }: {
  repo: string; now: Seen; /** 커밋 둘을 견줄 때 오래된 쪽 */ base: Seen | null; /** 스태시다 */ stash: boolean; /** 고른 스태시로 할 일. 단추로 둔다 */ tools: MenuEntry[] | null;
  /** 읽은 내용. stale이면 앞 커밋의 것이라 흐리게 두고 누르지 못하게 한다 */
  detail: GitCommitDetail | null; stale: boolean; error: Error | null; labels: readonly Label[];
  files: { rows: readonly Row[]; list: RefObject<HTMLDivElement | null>; toggle: (key: string) => void; foldersButton: ReactNode };
  /** 비교를 연 파일 */
  current: string | null; mobile: boolean;
  onRetry: () => void; onFile: (file: string) => void; onOpenMenu: OpenMenu<GitFile>; onEnter: () => void; onCommit: (id: string) => void;
}) {
  const own = !stale && detail ? detail : null, commit = own?.commit ?? now.commit, merge = commit !== null && commit.parents.length > 1 && !base && !stash;
  const at = own?.authoredAt ?? commit?.time ?? 0, ago = agoOf(at);
  // 스태시도 git에서는 커밋이다. 첫 부모는 넣을 때 있던 커밋이고, 세 번째 부모가 있으면 거기에 함께 넣은 새 파일이 있다.
  const parents = stash ? commit?.parents.slice(0, 1) : commit?.parents, added = stash && !base ? commit?.parents[2] : undefined;
  const moved = own !== null && (own.committer !== own.commit.author || Math.abs(own.commit.time - own.authoredAt) > 60);
  return <section className="git-commit" aria-label={base ? "두 커밋의 차이" : "고른 커밋"}>
    <header className="git-commit-head" key={`${now.id}:${base?.id ?? ""}`}>
      {base ? <>
        <h3>두 커밋의 차이</h3>
        <dl className="git-commit-facts">
          {[["오래된 쪽", base], ["새로운 쪽", now]].map(([name, one]) => { const { id, commit } = one as Seen; return <div key={name as string}><dt>{name as string}</dt><dd><Hash id={id} onOpen={() => onCommit(id)} /> {commit?.subject}</dd></div>; })}
        </dl>
        <Button type="button" size="sm" variant="secondary" onClick={() => onCommit(now.id)}>새로운 쪽 커밋만 보기</Button>
      </> : <>
        <h3>{commit?.subject || (commit ? "제목 없는 커밋" : "커밋을 읽고 있습니다")}</h3>
        {tools && <div className="git-commit-tools">{tools.map((tool) => tool.kind === "item" && <Button key={tool.id} type="button" size="xs" variant="secondary" disabled={tool.disabled} data-danger={tool.danger ? "" : undefined} onClick={tool.onSelect}>{tool.label}</Button>)}</div>}
        {labels.length > 0 && <div className="git-commit-labels"><RefLabels labels={labels} /></div>}
        {own?.body && <p className="git-commit-body">{own.body}</p>}
        {commit && <dl className="git-commit-facts">
          <div><dt>쓴 사람</dt><dd data-tooltip={own?.email || undefined}>{commit.author}</dd></div>
          <div><dt>{moved ? "쓴 때" : "때"}</dt><dd>{dateOf(at)}{ago && ` · ${ago}`}</dd></div>
          {moved && <div><dt>커밋한 사람</dt><dd>{own.committer} · {dateOf(own.commit.time)}</dd></div>}
          <div><dt>해시</dt><dd><Hash id={now.id} /></dd></div>
          {parents!.length > 0 && <div><dt>{stash ? "기준 커밋" : "부모"}</dt><dd>{parents!.map((id) => <Hash key={id} id={id} onOpen={() => onCommit(id)} />)}</dd></div>}
        </dl>}
      </>}
    </header>
    <div className="git-side-head git-commit-files">
      <h4>바뀐 파일{own && <b>{own.total.toLocaleString()}</b>}</h4>
      {files.foldersButton}
    </div>
    {error && !detail ? <GitTrouble known error={error} path={repo} onRetry={onRetry} />
      : !detail ? <GitWait>커밋을 읽고 있습니다</GitWait>
      : own && own.total === 0 ? <p className="git-list-empty">{merge ? "합치기 커밋입니다. 첫 부모와 견주어 바뀐 파일이 없습니다." : "바뀐 파일이 없습니다."}</p>
      : <div className="git-commit-list" data-stale={stale ? "" : undefined} inert={stale}>
          <FileList ref={files.list} rows={files.rows} label="커밋이 바꾼 파일" current={current} mobile={mobile} onSelect={onFile} onToggle={files.toggle} onMenu={onOpenMenu} onEnter={onEnter} />
        </div>}
    {merge && own && own.total > 0 && <p className="git-side-note">합치기 커밋이라 첫 부모와 견준 파일입니다.</p>}
    {added && <p className="git-side-note">추적하지 않던 새 파일은 <Hash id={added} label="새 파일 보기" onOpen={() => onCommit(added)} />에 따로 있습니다.</p>}
    {own && own.total > own.files.length && <p className="git-side-note">파일이 많아 앞의 {own.files.length.toLocaleString()}개만 보입니다.</p>}
  </section>;
}
