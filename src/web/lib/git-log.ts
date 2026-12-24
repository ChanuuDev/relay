import { relativeTime, type GitCommit, type GitLog, type GitRef } from "@relay/core";

/* 이력의 표에 적을 글: 커밋에 붙는 이름표, 때, 찾기. */

/** 커밋에 붙는 브랜치·태그의 이름표 */
export type Label = {
  kind: "head" | "branch" | "remote" | "tag"; name: string;
  /** 지금 있는 브랜치 */
  current?: true;
  /** 원격의 같은 브랜치도 이 커밋에 있다. 이름표 하나로 합쳐 보인다 */
  synced?: true;
  /** 이름표를 풀어 쓴 글 */
  about: string;
};
/** 원격 브랜치(`origin/main`)에서 원격의 이름을 뺀 것 */
export const plainName = (name: string) => name.slice(name.indexOf("/") + 1);
/** 지금 커밋에서 닿는지. 표는 자식이 늘 부모보다 앞에 오므로, 지금 커밋이 표에 있으면 표에 있는 조상까지의 길도 모두 표에 있다. 지금 커밋이 표에 없으면 알 수 없어 null이다. */
export function reachOf(byId: ReadonlyMap<string, GitCommit>, head: string | null): (id: string) => boolean | null {
  let found: Set<string> | null = null;
  const walk = () => {
    const seen = new Set<string>(), next = [head!];
    for (let id = next.pop(); id !== undefined; id = next.pop()) if (!seen.has(id)) { seen.add(id); for (const parent of byId.get(id)?.parents ?? []) if (byId.has(parent)) next.push(parent); }
    return seen;
  };
  return (id) => (head === null || !byId.has(head) || !byId.has(id) ? null : (found ??= walk()).has(id));
}
export const shortId = (id: string) => id.slice(0, 7);

/** 커밋마다 붙일 이름표. 지금 브랜치, 브랜치, 원격, 태그의 차례다. */
export function labelsOf({ refs, head }: Pick<GitLog, "refs" | "head">): ReadonlyMap<string, Label[]> {
  const found = new Map<string, Label[]>(), add = (id: string, label: Label) => { const own = found.get(id); if (own) own.push(label); else found.set(id, [label]); };
  const remotes = new Set(refs.filter((ref) => ref.kind === "remote"));
  if (head && !refs.some((ref) => ref.current)) add(head, { kind: "head", name: "HEAD", about: "지금 보고 있는 커밋(브랜치를 벗어나 있습니다)" });
  for (const ref of [...refs].sort((a, b) => Number(b.current ?? false) - Number(a.current ?? false))) {
    if (ref.kind !== "branch") continue;
    const same = [...remotes].find((remote) => remote.commit === ref.commit && plainName(remote.name) === ref.name);
    if (same) remotes.delete(same);
    add(ref.commit, { kind: "branch", name: ref.name, ...(ref.current ? { current: true as const } : {}), ...(same ? { synced: true as const } : {}), about: `${ref.current ? "지금 브랜치" : "브랜치"} ${ref.name}${same ? ` · ${same.name}도 이 커밋입니다` : ""}` });
  }
  for (const ref of remotes) add(ref.commit, { kind: "remote", name: ref.name, about: `원격 브랜치 ${ref.name}` });
  for (const ref of refs) if (ref.kind === "tag") add(ref.commit, { kind: "tag", name: ref.name, about: `태그 ${ref.name}` });
  return found;
}

/** 찾는 말에 맞는 커밋. 띄어 쓴 낱말이 제목·쓴 사람·이름표에 모두 있거나 해시의 앞부분이어야 한다. 찾는 말이 없으면 null이다. */
export function matching(commits: readonly GitCommit[], labels: ReadonlyMap<string, Label[]>, text: string): ReadonlySet<string> | null {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const hashes = new Set(words.filter((word) => /^[0-9a-f]{4,64}$/.test(word)));
  return new Set(commits.filter((commit) => {
    const line = [commit.subject, commit.author, ...(labels.get(commit.id) ?? []).map((label) => label.name)].join("\n").toLowerCase();
    return words.every((word) => line.includes(word) || (hashes.has(word) && commit.id.startsWith(word)));
  }).map((commit) => commit.id));
}

const clock = new Intl.DateTimeFormat("ko-KR", { hour: "numeric", minute: "2-digit" }), day = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric" }), year = new Intl.DateTimeFormat("ko-KR", { dateStyle: "short" });
/** 표에 적는 때. 가까운 날은 시각까지, 먼 날은 날짜만 적는다. */
export function whenOf(seconds: number, now = new Date()): string {
  const at = new Date(seconds * 1000), midnight = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  if (at >= midnight(0) && at < midnight(1)) return clock.format(at);
  if (at >= midnight(-1) && at < midnight(0)) return `어제 ${clock.format(at)}`;
  return at.getFullYear() === now.getFullYear() ? day.format(at) : year.format(at);
}

/** 얼마나 지났는지. 일주일이 넘으면 날짜와 같은 말이 되므로 없다. */
export const agoOf = (seconds: number, now = Date.now()) => (now - seconds * 1000 < 7 * 24 * 60 * 60 * 1000 ? relativeTime(new Date(seconds * 1000).toISOString()) : null);

/** 브랜치가 원격과 얼마나 다른지. 목록의 말풍선에 쓴다. */
export function aboutRef({ kind, name, upstream, ahead = 0, behind = 0, gone, elsewhere }: GitRef): string {
  if (kind !== "branch") return kind === "tag" ? `태그 ${name}` : `원격 브랜치 ${name}`;
  const apart = [behind && `${behind}개 뒤`, ahead && `${ahead}개 앞`].filter(Boolean).join(", ");
  const about = !upstream ? "원격과 이어지지 않은 브랜치" : gone ? `원격 브랜치(${upstream})가 없습니다` : apart ? `${upstream}보다 ${apart}` : `${upstream}와 같습니다`;
  return elsewhere ? `${about} · 다른 작업 폴더(worktree)에 열려 있습니다` : about;
}
