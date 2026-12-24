import { useMemo, useState } from "react";
import { Archive, ArrowDown, ArrowUp, ChevronRight, Cloud, GitBranch as BranchIcon, Layers, Tag, type LucideIcon } from "lucide-react";
import { relativeTime, type GitRef, type GitStash } from "@relay/core";
import { useGit, useGitBranches, useGitStashes } from "../../lib/git";
import { aboutRef } from "../../lib/git-log";
import { FindBox } from "./git-files";
import { GitWait, roam } from "./git-repos";

/* 이력을 거를 브랜치·태그와 스태시의 목록. 데스크톱은 이력의 왼쪽 칸, 휴대폰은 왼쪽 패널에 둔다. */

/** 묶음마다 보일 수. 더 많으면 찾아서 좁힌다. */
const SHOWN = 200;
type Item = { key: string; name: string; about: string; icon: LucideIcon; words: string; on: boolean; ref?: GitRef; go: () => void };
type Group = { id: string; label: string; items: Item[] };

const roaming = roam(".git-ref, .git-refs-head");

/** onPick은 고른 뒤에 부른다. 휴대폰은 이때 패널을 닫는다. */
export function GitBranches({ repo, live, onPick }: { repo: string; live: boolean; onPick?: () => void }) {
  const { data, error } = useGitBranches(repo, live), stashes = useGitStashes(repo, live).data, tip = useGit((state) => state.tip), commit = useGit((state) => state.commit);
  const [find, setFind] = useState(""), [closed, setClosed] = useState<ReadonlySet<string>>(new Set(["tag"]));
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const groups = useMemo((): Group[] => {
    if (!data) return [];
    const { narrow, pick } = useGit.getState(), newest = (a: { time?: number }, b: { time?: number }) => (b.time ?? 0) - (a.time ?? 0);
    const when = (time?: number) => (time ? ` · ${relativeTime(new Date(time * 1000).toISOString())}` : "");
    const item = (ref: GitRef, name = ref.name): Item => ({
      key: `${ref.kind}:${ref.name}`, name, about: `${aboutRef(ref)}${when(ref.time)}`, icon: ref.kind === "tag" ? Tag : ref.kind === "remote" ? Cloud : BranchIcon, words: ref.name.toLowerCase(),
      on: tip?.kind === ref.kind && tip.name === ref.name, ref, go: () => narrow({ kind: ref.kind, name: ref.name }),
    });
    const of = (kind: GitRef["kind"]) => data.refs.filter((ref) => ref.kind === kind).sort(newest), remotes = of("remote");
    const owner = (name: string) => data.remotes.filter((remote) => name.startsWith(`${remote}/`)).sort((a, b) => b.length - a.length)[0] ?? name.split("/")[0]!;
    return [
      { id: "branch", label: "브랜치", items: of("branch").sort((a, b) => Number(b.current ?? false) - Number(a.current ?? false)).map((ref) => item(ref)) },
      ...[...new Set(remotes.map((ref) => owner(ref.name)))].sort().map((remote) => ({ id: `remote:${remote}`, label: `원격 · ${remote}`, items: remotes.filter((ref) => owner(ref.name) === remote).map((ref) => item(ref, ref.name.slice(remote.length + 1))) })),
      { id: "tag", label: "태그", items: of("tag").map((ref) => item(ref)) },
      { id: "stash", label: "스태시", items: (stashes ?? []).map((stash: GitStash): Item => ({ key: `stash:${stash.id}`, name: stash.subject, about: `스태시 ${stash.index + 1}${when(stash.time)}`, icon: Archive, words: stash.subject.toLowerCase(), on: commit === stash.id, go: () => pick(stash.id) })) },
    ].filter((group) => group.items.length);
  }, [data, stashes, tip, commit]);
  const toggle = (id: string) => setClosed((now) => { const next = new Set(now); if (!next.delete(id)) next.add(id); return next; });
  const shown = groups.map((group) => ({ ...group, items: words.length ? group.items.filter((item) => words.every((word) => item.words.includes(word))) : group.items })).filter((group) => group.items.length);

  return <div className="git-refs">
    <div className="git-side-head"><FindBox value={find} label="브랜치 찾기" placeholder="브랜치·태그 찾기" onChange={setFind} /></div>
    <nav className="git-refs-list" aria-label="브랜치와 태그" onKeyDown={roaming}>
      {!words.length && <button type="button" className="git-ref" aria-current={tip === null && !commit ? "true" : undefined} data-all="" onClick={() => { useGit.getState().narrow(null); onPick?.(); }}><Layers aria-hidden="true" /><span>모든 브랜치</span></button>}
      {!data && !error && <GitWait>브랜치를 읽고 있습니다</GitWait>}
      {error && !data && <p className="git-refs-note" role="alert">{error.message}</p>}
      {words.length > 0 && data && !shown.length && <p className="git-refs-note">찾는 브랜치가 없습니다.</p>}
      {shown.map(({ id, label, items }) => {
        const open = words.length > 0 || !closed.has(id);
        return <section key={id} aria-label={label}>
          <button type="button" className="git-refs-head" aria-expanded={open} onClick={() => toggle(id)}><ChevronRight aria-hidden="true" /><span>{label}</span><b>{items.length.toLocaleString()}</b></button>
          {open && items.slice(0, SHOWN).map((item) => <button key={item.key} type="button" className="git-ref" aria-current={item.on || undefined} data-current={item.ref?.current ? "" : undefined} data-tooltip={item.about} onClick={() => { item.go(); onPick?.(); }}>
            <item.icon aria-hidden="true" /><span>{item.name}</span>
            {item.ref?.gone && <small>원격 없음</small>}
            {!!item.ref?.behind && <b aria-label={`원격보다 ${item.ref.behind}개 뒤`}><ArrowDown aria-hidden="true" />{item.ref.behind}</b>}
            {!!item.ref?.ahead && <b aria-label={`원격보다 ${item.ref.ahead}개 앞`}><ArrowUp aria-hidden="true" />{item.ref.ahead}</b>}
          </button>)}
          {open && items.length > SHOWN && <p className="git-refs-note">{(items.length - SHOWN).toLocaleString()}개가 더 있습니다. 찾기로 좁혀 보세요.</p>}
        </section>;
      })}
    </nav>
  </div>;
}
