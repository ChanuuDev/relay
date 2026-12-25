import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { GitCommitHorizontal, History, SearchX, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { GitCommit, GitCommitDetail } from "@relay/core";
import { say } from "../../lib/feedback";
import { formatDate } from "../../lib/files";
import { nameOf, useGit, useGitBranches, useGitCommit, useGitLog, useGitStashes, type GitFile, type GitStatus, type RepoRef } from "../../lib/git";
import { graphOf, graphWidth, paintGraph, type GraphShape, type LaidOutGraph } from "../../lib/git-graph";
import { labelsOf, matching, reachOf, shortId, whenOf, type Label } from "../../lib/git-log";
import { stepFile } from "../../lib/git-rows";
import { useGoing } from "../../lib/git-run";
import { useSync } from "../../lib/git-sync";
import { stepBack } from "../../lib/step-back";
import { useDarkScreen } from "../../lib/theme";
import { GitCommitInfo, GitRepoInfo, GitScreens, type GitPhone } from "../../mobile/screens/git";
import { SplitView } from "../desktop/split-view";
import { GitBranches, stashItems } from "./git-branches";
import { commitItems, CommitPane, RefLabels } from "./git-commit";
import { GitFilePane, type FilePaneHandle } from "./git-file";
import { FindBox, pastItems, useCompareKeys, useFileRows, useItemMenu, useLines, useListFocus } from "./git-files";
import { GitNotice, GitTrouble, GitWait } from "./git-repos";

/* 이력 보기. 데스크톱은 브랜치 | 그래프 표 | 고른 커밋의 세 칸이고, 파일을 고르면 비교가 앞의 두 칸을 덮는다. 휴대폰은 목록 → 커밋 → 비교로 들어간다.
   파일 하나의 이력이면 왼쪽은 그 파일을 고친 커밋, 오른쪽은 비교다. */

/** 처음에 읽는 커밋의 수. 「더 보기」마다 두 배로 늘린다. */
const FIRST = { desktop: 5_000, phone: 1_000 }, MOST = 50_000;
const NOBODY: readonly Label[] = [], NO_FILES: readonly GitFile[] = [];

/** 화살표로 빠르게 지나가는 커밋마다 묻지 않는다. 처음 고른 것은 바로, 잇달아 고르면 멈춘 것만 읽는다. */
function useSettled(value: string): string {
  const [shown, setShown] = useState(value), last = useRef(0);
  useEffect(() => {
    if (value === shown) return;
    const quick = Date.now() - last.current < 300;
    last.current = Date.now();
    if (!quick) { setShown(value); return; }
    const timer = setTimeout(() => setShown(value), 120);
    return () => clearTimeout(timer);
  }, [value, shown]);
  return shown;
}

export function GitLog({ repo, status, focused, live, phone }: { repo: RepoRef; status: GitStatus; focused: boolean; live: boolean; phone: GitPhone | null }) {
  const mobile = phone !== null, { trace, origin, tip, commit, base, target } = useGit(useShallow(({ trace, origin, tip, commit, base, target }) => ({ trace, origin, tip, commit, base, target })));
  const [max, setMax] = useState(mobile ? FIRST.phone : FIRST.desktop), [find, setFind] = useState(""), words = useDeferredValue(find.trim());
  const table = useRef<HTMLDivElement>(null), box = useRef<HTMLInputElement>(null), pane = useRef<FilePaneHandle>(null);
  const branches = useGitBranches(repo.path, live), stashes = useGitStashes(repo.path, live);

  // 브랜치 하나만 볼 때는 그 브랜치의 끝에서부터 읽는다. 커밋이 쌓이면 끝도 따라 옮긴다.
  const tipAt = trace === null && tip ? branches.data?.refs.find((ref) => ref.kind === tip.kind && ref.name === tip.name)?.commit ?? null : null, known = trace !== null || tip === null || tipAt !== null;
  const lost = tip !== null && branches.data !== undefined && !branches.isFetching && !known;
  useEffect(() => { if (lost) { useGit.getState().narrow(null); say(`${tip!.name}: 이제 없는 ${tip!.kind === "tag" ? "태그" : "브랜치"}입니다.`); } }, [lost]);
  const log = useGitLog(repo.path, { max, file: trace, tip: trace === null ? tipAt : origin }, live && known), { data, isPlaceholderData } = log;

  // 되풀이해 읽지 않는다. 커밋·브랜치·원격과의 차이가 달라졌거나 창을 다시 앞으로 가져왔을 때만 새로 읽는다. 그대로면 서버가 짧게 답한다.
  const { repo: { head, branch }, upstream } = status, mark = [head, branch, upstream?.name, upstream?.ahead, upstream?.behind, status.stashes].join(" ");
  const refresh = useRef(() => {});
  refresh.current = () => { for (const { refetch } of known ? [log, branches, stashes] : [branches, stashes]) void refetch({ cancelRefetch: false }); };
  useEffect(() => { if (live) refresh.current(); }, [live, mark]);
  useEffect(() => { if (focused) refresh.current(); }, [focused]);

  const labels = useMemo(() => (data ? labelsOf(data) : new Map<string, Label[]>()), [data]);
  const found = useMemo(() => (data ? matching(data.commits, labels, words) : null), [data, labels, words]);
  const graph = useMemo(() => (data && trace === null ? graphOf(data, found ?? undefined) : null), [data, trace, found]);
  // 표의 n번째 줄은 graph.commitAt(n)번 커밋이다. 그래프가 줄의 차례를 바꾼다.
  const rows = useMemo(() => (!data ? [] : graph ? Array.from({ length: graph.rowCount }, (_, row) => data.commits[graph.commitAt(row)]!) : found ? data.commits.filter((item) => found.has(item.id)) : data.commits), [data, graph, found]);
  const byId = useMemo(() => new Map(data?.commits.map((item) => [item.id, item])), [data]);

  // 고르지 않았으면 맨 앞의 커밋(보고 있는 브랜치나 지금 커밋)을 보인다. 휴대폰은 목록이 첫 화면이다.
  // 파일의 이력은 고르지 않아도 비교가 열려 있다. 새 커밋이 와도 읽던 비교가 바뀌지 않게, 저절로 보인 커밋(auto)을 붙잡는다.
  const auto = useRef<{ of: string; id: string } | null>(null), of = `${trace}|${origin}`;
  if (trace !== null && rows[0] && !isPlaceholderData && (auto.current?.of !== of || !rows.some((item) => item.id === auto.current!.id))) auto.current = { of, id: rows[0].id };
  const id = commit ?? (mobile || !data ? null : trace !== null ? (auto.current?.of === of ? auto.current.id : rows[0]?.id ?? null) : tipAt ?? data.head ?? rows[0]?.id ?? null);
  const settled = useSettled(id ?? ""), reading = useGitCommit(repo.path, trace === null && settled ? settled : null, base);
  const fresh = reading.data && reading.data.commit.id === id ? reading.data : null, last = useRef<GitCommitDetail | null>(null);
  if (fresh) last.current = fresh;
  const detail = fresh ?? (mobile || reading.error ? null : last.current);

  // 비교할 파일. 파일의 이력에서는 그때의 이름으로, 커밋에서는 바뀐 파일 가운데 고른 것이다.
  const files = useMemo((): readonly GitFile[] => detail?.files.map((file) => ({ ...file, stamp: "" })) ?? NO_FILES, [detail]), past = useFileRows(files, { groups: false });
  // 스태시와 아직 읽지 않은 옛 커밋은 표에 없다. 그때는 읽은 내용에서 얻는다.
  const commitOf = (id: string | null) => (id === null ? null : byId.get(id) ?? (fresh?.commit.id === id ? fresh.commit : null)), chosen = commitOf(id), older = commitOf(base);
  const stash = stashes.data?.find((item) => item.id === id) ?? null, sync = useSync(repo.path), able = status.remotes !== undefined, hold = useGoing(repo.path) !== null || status.repo.state !== null;
  const traced = useMemo((): GitFile | null => {
    if (trace === null || !chosen?.touched) return null;
    const { file, change, oldFile } = chosen.touched, before = older?.touched?.file ?? oldFile;
    return { ...chosen.touched, stamp: "", file, change, ...(before && before !== file ? { oldFile: before } : {}) };
  }, [trace, chosen, older]);
  const file = trace !== null ? traced : target !== null && fresh ? files.find((item) => item.file === target) ?? null : null;
  const against = trace !== null ? base ?? chosen?.parents[0] ?? null : fresh?.base ?? null;
  const [start, setStart] = useState<{ at: 0 | -1; focus: boolean }>({ at: 0, focus: false });
  /** 비교를 연다. 저절로 보이던 커밋이면 고른 것으로 적어, 새 커밋이 와도 읽던 비교가 바뀌지 않게 한다. */
  const inspect = (next: string, from: { at: 0 | -1; focus: boolean } = { at: 0, focus: false }) => { setStart(from); if (commit === null && id) useGit.getState().pick(id); useGit.getState().inspect(next); };
  // 새로 읽은 커밋에 그 파일이 없으면(주소로 들어왔거나 저장소가 바뀜) 목록으로 돌아간다.
  const missing = target !== null && fresh !== null && !file;
  useEffect(() => { if (missing) stepBack(() => useGit.getState().inspect(null)); }, [missing]);

  const between = (one: string, other: string) => {
    const at = (id: string) => rows.findIndex((item) => item.id === id), [a, b] = [at(one), at(other)];
    // 목록에서 아래에 있는 것이 오래된 쪽이다.
    const [older, newer] = a >= 0 && b >= 0 ? (a > b ? [one, other] : [other, one]) : (commitOf(one)?.time ?? 0) <= (commitOf(other)?.time ?? 0) ? [one, other] : [other, one];
    useGit.getState().pick(newer, older);
  };
  const pick = (next: GitCommit, both = false) => { if (both && id && id !== next.id && !mobile) between(id, next.id); else useGit.getState().pick(next.id); };
  /** 다음·이전 변경. 파일의 끝이면 다음·이전 파일로 이어지고, 비교를 열지 않았으면 첫 파일부터 연다. */
  const step = (to: 1 | -1) => {
    if (pane.current?.step(to)) return;
    const next = trace !== null ? null : stepFile(past.rows, file?.file ?? null, to);
    if (next !== null) inspect(next, { at: to === 1 ? 0 : -1, focus: !mobile });
    else if (file) say(to === 1 ? "마지막 변경입니다." : "첫 변경입니다.");
  };
  useCompareKeys(focused, step, () => pane.current?.find() ?? (box.current?.focus(), box.current?.select(), true));
  useListFocus(table, focused && !mobile);

  // 비교를 덮어 연 화면에서 Esc로 돌아온다.
  const covered = trace === null && !mobile && file !== null, back = () => useGit.getState().inspect(null);
  useEffect(() => {
    if (!covered) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !focused || document.querySelector("[role=dialog], [role=alertdialog], [role=menu]")) return;
      event.preventDefault(); back();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [covered, focused]);
  // 비교를 닫거나 파일의 이력에 들어가고 나오면 누르던 자리가 없어진다. 표가 그려지는 대로 초점을 옮겨 화살표로 이어서 고르게 한다.
  const stood = useRef({ covered, trace }), aim = useRef(false), ready = data !== undefined;
  useEffect(() => {
    if ((stood.current.covered && !covered) || stood.current.trace !== trace) aim.current = !mobile;
    stood.current = { covered, trace };
    if (aim.current && table.current) { aim.current = false; table.current.focus({ preventScroll: true }); }
  }, [covered, trace, ready, mobile]);

  // 파일의 이력은 그 파일을 고친 커밋만 있어 이어지지 않는다.
  const reach = useMemo(() => reachOf(trace === null ? byId : new Map(), status.repo.head), [byId, trace, status.repo.head]);
  const items = (item: GitCommit) => commitItems(repo, item, {
    chosen: mobile ? null : id, head: status.repo.head, between, branch: able ? () => sync.ask({ kind: "new", start: item.id, from: `커밋 ${shortId(item.id)}` }) : null,
    carry: status.doing !== undefined && status.repo.branch && item.id !== stash?.id ? { sync, inside: reach(item.id), off: hold } : null,
  }), menu = useItemMenu(items);
  const kept = stash && able ? stashItems(stash, sync, hold) : null;
  const findIn = () => requestAnimationFrame(() => pane.current?.find()), fileItems = (item: GitFile) => pastItems(repo.path, item, !mobile && file ? findIn : null, trace === null && id ? () => useGit.getState().follow(item.file, id, mobile ? null : id) : null), fileMenu = useItemMenu(fileItems);
  // 목록의 자리는 보이는 글이 바뀐 때만 새로 잡는다. 브랜치에 커밋이 쌓여 새로 읽는 동안에는 읽던 자리를 지킨다.
  const scope = `${trace ?? ""}|${tip ? `${tip.kind}:${tip.name}` : ""}`, shown = useRef(scope);
  if (!isPlaceholderData) shown.current = scope;

  const more = data?.more && max < MOST ? () => setMax((now) => Math.min(MOST, now * 2)) : null;
  const search = <div className="git-side-head git-log-head">
    {trace !== null && <span className="git-chip" data-kind="trace" data-tooltip={trace}><History aria-hidden="true" /><span>{nameOf(trace)}</span><button type="button" aria-label="파일 이력 닫기" data-tooltip="모든 커밋 보기" onClick={() => useGit.getState().follow(null)}><X aria-hidden="true" /></button></span>}
    {trace === null && tip && <span className="git-chip" data-kind="tip" data-tooltip={`${tip.name}에서 닿는 커밋만 보고 있습니다`}><span>{tip.name}</span><button type="button" aria-label="브랜치 거르기 끄기" data-tooltip="모든 브랜치 보기" onClick={() => useGit.getState().narrow(null)}><X aria-hidden="true" /></button></span>}
    <FindBox ref={box} value={find} label="커밋 찾기" placeholder="커밋 찾기: 제목, 쓴 사람, 해시" onChange={setFind} onDown={() => table.current?.focus()} />
  </div>;
  const list = <div className="git-side git-log">
    {search}
    {!data ? log.error ? <GitTrouble known error={log.error} path={repo.path} onRetry={() => void log.refetch()} /> : <GitWait>이력을 읽고 있습니다</GitWait>
      : !data.commits.length ? <GitNotice icon={<GitCommitHorizontal />} title={trace !== null ? "이 파일이 든 커밋이 없습니다" : "아직 커밋이 없습니다"}><p>{trace !== null ? "커밋하지 않은 새 파일이거나, 다른 이름으로 커밋했을 수 있습니다." : "커밋하면 여기에 이력이 쌓입니다."}</p></GitNotice>
      : <CommitTable ref={table} rows={rows} graph={graph} labels={labels} current={id} base={base} picked={commit} lit={menu.item?.id ?? null} mobile={mobile} busy={isPlaceholderData || words !== find.trim()} scope={`${shown.current}|${words}`}
          foot={rows.length === 0 ? <p className="git-list-empty">찾는 커밋이 없습니다.</p> : null} more={more && { count: data.commits.length, searching: words !== "", busy: log.isFetching, go: more }}
          onPick={pick} onMenu={menu.open} onEnter={() => { if (trace !== null) pane.current?.focus(); else past.list.current?.focus(); }} />}
    {log.error && data && <p className="git-side-note" role="status" data-tone="error">새로 읽지 못했습니다. {log.error.message}</p>}
  </div>;

  const compare = file && id && <GitFilePane ref={pane} repo={repo.path} file={file} versions={{ before: against, after: id }} names={[against ? `이전 ${shortId(against)}` : "이전", `커밋 ${shortId(id)}`]} start={start} onStep={step} onMenu={fileMenu.open}
    actions={phone && fileItems(file)} {...(trace === null ? { onBack: back } : {})} />;
  const about = id && trace === null && <CommitPane repo={repo.path} now={{ id, commit: chosen }} base={base ? { id: base, commit: older } : null} stash={stash !== null} tools={kept} detail={detail} stale={detail !== null && detail !== fresh} error={reading.error} labels={labels.get(id) ?? NOBODY}
    files={past} current={file?.file ?? null} mobile={mobile} onRetry={() => void reading.refetch()} onFile={(next) => inspect(next)} onOpenMenu={fileMenu.open} onEnter={() => { if (file) pane.current?.focus(); else { const first = stepFile(past.rows, null, 1); if (first !== null) inspect(first, { at: 0, focus: true }); } }}
    onCommit={(next) => useGit.getState().pick(next)} />;

  // 휴대폰: 파일의 이력은 목록 → 비교, 커밋은 목록 → 커밋 → 비교.
  const screens = phone && (trace !== null ? <GitScreens list={<>{phone.tools}{list}</>} compare={compare} />
    : <GitScreens list={<>{phone.tools}{list}</>} compare={about ? <GitScreens list={about} compare={compare} /> : null} />);
  return <>
    {screens ?? (trace !== null
      ? <SplitView name="git-trace" label="파일의 이력" className="git-layout" defaultWidth={400} minWidth={260} maxWidth={720} minMain={320} side={list} main={compare ?? (rows.length ? <GitNotice icon={<SearchX />} title="비교할 커밋을 골라 주세요" /> : null)} />
      : <SplitView name="git-commit" label="고른 커밋" className="git-layout" position="end" defaultWidth={320} minWidth={240} maxWidth={560} minMain={360} side={about || <div className="git-commit" />}
          main={<GitScreens list={<SplitView name="git-branches" label="브랜치 목록" className="git-layout" defaultWidth={190} minWidth={130} maxWidth={380} minMain={220} side={<GitBranches repo={repo.path} status={status} live={live} />} main={list} />} compare={compare} />} />)}
    {phone && !file && (chosen && trace === null ? <GitCommitInfo commit={chosen} stash={stash !== null} items={[...(kept ? [...kept, { kind: "separator" as const, id: "stash" }] : []), ...items(chosen)]} /> : <GitRepoInfo repo={repo} status={status} phone={phone} />)}
    {menu.node}{fileMenu.node}
  </>;
}

/** 밑에 깔린 바탕색. 그래프에서 지금 커밋을 두르는 고리를 이 색으로 칠한다. */
function backgroundOf(el: Element): string {
  for (let at: Element | null = el; at; at = at.parentElement) { const color = getComputedStyle(at).backgroundColor; if (color && color !== "transparent" && !/[,/]\s*0\)$/.test(color)) return color; }
  return "#ffffff";
}

type More = { count: number; searching: boolean; busy: boolean; go: () => void };
/** 커밋의 표. 보이는 줄만 그리고, 그래프는 그 줄들 뒤에 놓은 캔버스 하나에 칠한다. 초점은 표가 갖고 화살표로 줄을 고른다. */
function CommitTable({ rows, graph, labels, current, base, picked, lit, mobile, busy, scope, foot, more, onPick, onMenu, onEnter, ref: box }: {
  rows: readonly GitCommit[]; graph: LaidOutGraph | null; labels: ReadonlyMap<string, Label[]>;
  /** 보이고 있는 커밋과, 둘을 견줄 때 오래된 쪽 */
  current: string | null; base: string | null;
  /** 사람이 고른 커밋. 고르지 않았으면 null이고, 그동안은 새 커밋이 와도 목록을 옮기지 않는다 */
  picked: string | null; /** 메뉴를 연 커밋 */ lit: string | null; mobile: boolean; busy: boolean; /** 무엇을 거른 목록인지. 달라지면 자리를 새로 잡는다 */ scope: string;
  foot: ReactNode; more: More | null;
  onPick: (commit: GitCommit, both: boolean) => void; onMenu: (commit: GitCommit, anchor: HTMLElement, x: number, y: number) => void; onEnter: () => void; ref: RefObject<HTMLDivElement | null>;
}) {
  const { from, to, line, onScroll } = useLines(box, rows.length, ".git-commit-row", { spare: 10 }), dark = useDarkScreen(), canvas = useRef<HTMLCanvasElement>(null);
  const index = useMemo(() => new Map(rows.map((commit, at) => [commit.id, at])), [rows]), at = current === null ? -1 : index.get(current) ?? -1;
  const shape = useMemo((): GraphShape => (mobile ? { rowHeight: line, lanes: 5, lane: 13 } : { rowHeight: line, lanes: 12 }), [line, mobile]);
  // 구를 때마다 글이 옆으로 흔들리지 않게 지금까지의 가장 넓은 폭을 쓴다.
  const widest = useRef<{ graph: LaidOutGraph | null; width: number }>({ graph, width: 0 });
  if (widest.current.graph !== graph) widest.current = { graph, width: 0 };
  if (graph) widest.current.width = Math.max(widest.current.width, graphWidth(graph, from, to, shape));
  const { width } = widest.current;
  useLayoutEffect(() => { if (graph && canvas.current && box.current) paintGraph(canvas.current, graph, from, to, { width, dark, background: backgroundOf(box.current), shape }); }, [box, graph, from, to, width, dark, shape]);

  // 고른 커밋이나 거르는 말이 달라지면 고른 줄을 보이고, 저절로 새로 읽은 것이면 읽던 줄을 그 자리에 둔다. 맨 위를 보고 있었으면 새 커밋이 바로 보인다.
  const seen = useRef<{ scope: string | null; picked: string | null; line: number }>({ scope: null, picked: null, line: 0 }), kept = useRef<{ id: string; gap: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current, before = seen.current;
    seen.current = { scope, picked, line };
    if (!el) return;
    const spot = picked === null ? -1 : index.get(picked) ?? -1;
    if (before.scope !== scope || before.picked !== picked || before.line !== line) {
      const top = spot * line, bottom = top + line;
      if (spot < 0) { if (before.scope !== scope) el.scrollTop = 0; }
      else if (top < el.scrollTop) el.scrollTop = Math.max(0, top - line);
      else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom + line - el.clientHeight;
    } else if (kept.current) { const now = index.get(kept.current.id); if (now !== undefined) el.scrollTop = now * line + kept.current.gap; }
  }, [box, index, scope, picked, line]);

  const pick = (row: number) => { const commit = rows[Math.max(0, Math.min(rows.length - 1, row))]; if (commit) onPick(commit, false); };
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
    const page = Math.max(1, Math.floor((box.current?.clientHeight ?? 0) / line) - 1);
    const go: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at < 0 ? 0 : at - 1, Home: 0, End: rows.length - 1, PageDown: at + page, PageUp: at - page };
    if (event.key in go) { event.preventDefault(); if (rows.length) pick(go[event.key]!); }
    else if (event.key === "Enter") { event.preventDefault(); onEnter(); }
  }
  const under = (event: MouseEvent<HTMLElement>) => { const id = (event.target as HTMLElement).closest<HTMLElement>("[data-commit]")?.dataset.commit; return id ? rows[index.get(id) ?? -1] : undefined; };
  function onContextMenu(event: MouseEvent<HTMLDivElement>) {
    // 자판의 메뉴 키는 고른 줄의 메뉴를 연다.
    const commit = under(event) ?? (event.button !== 2 && at >= 0 ? rows[at] : undefined);
    if (!commit) return;
    event.preventDefault();
    onMenu(commit, event.currentTarget, event.clientX, event.clientY);
  }

  return <div ref={box} className="git-log-list" role="grid" aria-label="커밋" aria-multiselectable="true" aria-rowcount={rows.length} aria-busy={busy || undefined} tabIndex={0} aria-activedescendant={at >= from && at < to ? `git-commit-${at}` : undefined}
    onKeyDown={onKeyDown} onContextMenu={onContextMenu} onClick={(event) => { const commit = under(event); if (commit) onPick(commit, event.ctrlKey || event.metaKey); }}
    onScroll={(event) => { const { scrollTop } = event.currentTarget, top = rows[Math.floor(scrollTop / line)]; kept.current = scrollTop > 2 && top ? { id: top.id, gap: scrollTop % line } : null; onScroll?.(); }}>
    <div className="git-log-rows" style={{ height: rows.length * line, "--git-graph": `${width}px` } as CSSProperties}>
      {graph && <canvas ref={canvas} className="git-graph" style={{ top: from * line }} aria-hidden="true" />}
      <div style={{ position: "absolute", top: from * line, left: 0, right: 0 }}>
        {rows.slice(from, to).map((commit, i) => <CommitRow key={commit.id} id={`git-commit-${from + i}`} line={from + i + 1} commit={commit} labels={labels.get(commit.id) ?? NOBODY} selected={commit.id === current || commit.id === base} lit={commit.id === lit} mobile={mobile} />)}
      </div>
    </div>
    {foot}
    {more && <p className="git-log-more">{more.searching ? `앞의 ${more.count.toLocaleString()}개에서 찾았습니다.` : `앞의 ${more.count.toLocaleString()}개를 보고 있습니다.`}<button type="button" disabled={more.busy} onClick={more.go}>{more.busy ? "읽고 있습니다" : "더 보기"}</button></p>}
  </div>;
}

function CommitRow({ id, line, commit, labels, selected, lit, mobile }: { id: string; line: number; commit: GitCommit; labels: readonly Label[]; selected: boolean; lit: boolean; mobile: boolean }) {
  const old = commit.touched?.oldFile;
  return <div id={id} className="git-commit-row" data-commit={commit.id} data-lit={lit ? "" : undefined} role="row" aria-rowindex={line} aria-selected={selected}>
    <div role="gridcell" className="git-commit-subject"><RefLabels labels={labels} limit={mobile ? 1 : 2} /><span>{commit.subject || "제목 없는 커밋"}</span>{old && <small>{nameOf(old)}에서 이름 바꿈</small>}</div>
    <div role="gridcell" className="git-commit-author">{commit.author}</div>
    <div role="gridcell" className="git-commit-when" data-tooltip={formatDate(new Date(commit.time * 1000).toISOString())}>{whenOf(commit.time)}</div>
  </div>;
}
