import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp, Columns2, Ellipsis, FileQuestion, FileWarning, FolderGit2, ImageOff, Rows2, SlidersHorizontal, SquareMinus, SquarePlus } from "lucide-react";
import { GIT_MAX_TEXT, type GitEncoding, type GitEol, type GitPick, type GitSide, type GitWhole } from "@relay/core";
import { contentUrl, fileType, formatSize } from "../../lib/files";
import { blobUrl, endsOf, fileAt, folderOf, nameOf, useGit, useGitContent, WORK, type GitContent, type GitFile, type Versions } from "../../lib/git";
import type { Change, Picks, PickState } from "../../lib/git-picks";
import { CHANGES } from "../../lib/git-rows";
import type { LinePick } from "../../lib/git-work";
import { useDarkScreen } from "../../lib/theme";
import { GitFileInfo } from "../../mobile/screens/git";
import { DesktopMenu, type MenuEntry } from "../desktop/menu";
import { Button } from "../ui/button";
import { DiffView, type DiffHandle, type DiffLook, type PickMenu } from "./git-diff";
import { useItemMenu } from "./git-files";
import { GitNotice, GitTrouble, GitWait, PathText } from "./git-repos";

/* 고른 파일 하나. 머리줄에 경로와 보기 도구를, 아래에 비교나 비교할 수 없는 까닭을 둔다. */

/** 이보다 좁으면 두 칸이 너무 좁아 통합 보기로 보인다. 사람이 고른 설정은 바꾸지 않는다. */
const NARROW = 720;
/** 여러 칸을 나란히 두기에 좁은지. 아직 재지 않았으면 null이다. */
export function useNarrow(box: RefObject<HTMLElement | null>): boolean | null {
  const [narrow, setNarrow] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const el = box.current!, measure = () => setNarrow(el.clientWidth < NARROW), watch = new ResizeObserver(measure);
    watch.observe(el); measure();
    return () => watch.disconnect();
  }, [box]);
  return narrow;
}
export const ENCODINGS: Record<GitEncoding, string> = { "utf-8": "UTF-8", "utf-8-bom": "UTF-8 BOM", "utf-16le": "UTF-16 LE", "utf-16be": "UTF-16 BE", "euc-kr": "CP949" };
const EOLS: Record<GitEol, string> = { lf: "LF", crlf: "CRLF", mixed: "LF와 CRLF 섞임", none: "줄바꿈 없음" };

/** step은 옮겼으면 true, 이 파일에서 더 갈 곳이 없으면 false다. */
export type FilePaneHandle = { step(to: 1 | -1): boolean; focus(): void; /** 글을 비교하고 있을 때만 찾기를 열고 true */ find(): boolean };

/** 나란히 견주는 것들의 이름. 비교는 앞이 왼쪽(옛것)이고, 충돌은 내 것과 받은 것이다. */
type Names = readonly [before: string, after: string];
/** 파일의 이름과 그 정보. 나머지 도구는 뒤에 둔다. */
export function FileHead({ file, encoding, count, before, children }: { file: GitFile; encoding?: GitEncoding; count?: ReactNode; before?: ReactNode; children?: ReactNode }) {
  const name = nameOf(file.file), folder = folderOf(file.file), type = typeOf(file);
  return <header className="git-file-head">
    {before}
    <type.icon className="files-icon" data-tone={type.tone} aria-hidden="true" />
    <span className="git-file-name" data-tooltip={file.oldFile ? `${file.oldFile} → ${file.file}` : file.file}><strong>{name}</strong>{folder && <small><PathText path={folder} /></small>}</span>
    {encoding && encoding !== "utf-8" && <span className="git-tag" data-tooltip="파일의 글자 인코딩">{ENCODINGS[encoding]}</span>}
    <span className="git-file-count" aria-live="polite">{count}</span>
    {children}
  </header>;
}
export const typeOf = (file: GitFile) => fileType({ name: nameOf(file.file), kind: file.special ? "directory" : "file" });
/** 앞·뒤 변경으로 가는 단추 */
export const StepButtons = ({ what = "변경", onStep }: { what?: string; onStep: (to: 1 | -1) => void }) => <>
  <Button type="button" variant="ghost" size="icon-xs" aria-label={`이전 ${what}`} title={`이전 ${what} (Shift+F7)`} onClick={() => onStep(-1)}><ChevronUp aria-hidden="true" /></Button>
  <Button type="button" variant="ghost" size="icon-xs" aria-label={`다음 ${what}`} title={`다음 ${what} (F7)`} onClick={() => onStep(1)}><ChevronDown aria-hidden="true" /></Button>
</>;
export const MoreButton = ({ onOpen }: { onOpen: (anchor: HTMLElement, x: number, y: number) => void }) => <Button type="button" variant="ghost" size="icon-xs" aria-label="파일 메뉴" title="더 보기" aria-haspopup="menu"
  onClick={(event) => { const at = event.currentTarget.getBoundingClientRect(); onOpen(event.currentTarget, at.right - 220, at.bottom + 4); }}><Ellipsis aria-hidden="true" /></Button>;

/** 줄 번호가 맞는 글. 고른 줄과 늘 함께 보내, 그 사이 글이 바뀌었으면 서버가 거절하게 한다. */
type Seen = Pick<LinePick, "stamp" | "digest">;
/** 커밋에 넣을 줄 고르기. 여기서 커밋할 수 있는 변경에만 있다. */
export type LinePicking = {
  /** 파일이 커밋에 들어 있는지와, 일부 줄만 골랐으면 그 줄 */
  state: PickState; part: LinePick | undefined;
  onPick: (picks: Picks, changes: readonly Change[], seen: Seen) => void;
  /** 변경 하나만 되돌린다. 지금 되돌릴 수 없으면 null이다. */
  onDiscard: ((what: Required<Pick<GitPick, "stamp" | "lines">>) => void) | null;
};
/** 줄마다 고르지 못하는 까닭 */
const WHOLE: Record<GitWhole, string> = {
  new: "새 파일은 통째로만 커밋할 수 있습니다", deleted: "지운 파일은 통째로만 커밋할 수 있습니다", binary: "글이 아닌 파일은 통째로만 커밋할 수 있습니다", encoding: "UTF-8로 적은 파일이 아니어서 통째로만 커밋할 수 있습니다",
  eol: "줄바꿈이 섞여 있어 통째로만 커밋할 수 있습니다", filter: "저장할 때 Git이 내용을 바꾸는 파일이라 통째로만 커밋할 수 있습니다", state: "하던 일을 마쳐야 줄마다 고를 수 있습니다",
};

export function GitFilePane({ repo, file, versions, names, start, picking = null, actions, onStep, onMenu, onBack, ref }: {
  repo: string; file: GitFile; versions: Versions; names: Names; start: { at: 0 | -1; focus: boolean }; picking?: LinePicking | null;
  /** 휴대폰의 오른쪽 패널에 둘 일. 데스크톱이면 null이고 머리줄의 단추가 대신한다. */
  actions: MenuEntry[] | null;
  onStep: (to: 1 | -1) => void; onMenu: (file: GitFile, anchor: HTMLElement, x: number, y: number) => void;
  /** 비교를 덮어 연 화면이면 그 화면으로 돌아간다. */
  onBack?: () => void; ref?: Ref<FilePaneHandle>;
}) {
  const mobile = actions !== null, saved = useGit((state) => state.look), phoneWrap = useGit((state) => state.phoneWrap), look = mobile ? { ...saved, softWraps: phoneWrap } : saved, dark = useDarkScreen(), content = useGitContent(repo, file, versions), data = content.data;
  const box = useRef<HTMLDivElement>(null), diff = useRef<DiffHandle>(null), narrow = useNarrow(box) ?? false, [count, setCount] = useState<number | null>(null);
  // 읽는 중에 거듭 누르면 파일을 건너뛰지 않게, 다 읽을 때까지는 옮긴 것으로 친다.
  const reading = content.isPending && content.fetchStatus !== "idle";
  useImperativeHandle(ref, () => ({ step: (to) => reading || ((to === 1 ? diff.current?.next() : diff.current?.previous()) ?? false), focus: () => diff.current?.focus(), find: () => { diff.current?.find(); return diff.current !== null; } }), [reading]);

  const text = data ? textsOf(data) : null, whole = text !== null && text.only;
  const shown: DiffLook = { ...look, mode: narrow || whole ? "unified" : look.mode };
  const name = nameOf(file.file), folder = folderOf(file.file), type = typeOf(file), now = data && [data.after, data.before].find((side) => side.kind === "text"), encoding = now?.encoding;
  // 지금 파일은 고치는 중에도 보던 자리를 지키며 잇고, 커밋이 다르면 처음부터 그린다.
  const [before, after] = endsOf(versions), identity = after === WORK ? file.file : `${before}:${after}:${file.file}`;
  const amount = whole ? (data!.before.kind === "none" ? "새 파일" : "지운 파일") : text && count !== null ? `변경 ${count}곳` : "";

  // 고른 줄은 그 줄을 고를 때의 글에서만 맞는다. 글이 바뀌었으면 쓰지 않는다(곧 git-work가 이어 주거나 푼다). 다시 읽는 동안에 고른 줄은 앞의 글에서 고른 것이라, 때를 비워 다시 견주게 한다.
  const lines = picking && data && text && data.whole === null ? picking : null, seen: Seen = { stamp: content.isPlaceholderData ? "" : data?.stamp ?? "", digest: data?.digest ?? "" }, [spot, setSpot] = useState<PickState | null>(null);
  const inside = lines !== null && spot === "on", barred = !picking || !text ? null : data!.whole !== null ? WHOLE[data!.whole] : look.ignorePolicy !== "DEFAULT" ? "공백까지 비교하는 보기에서 고를 수 있습니다" : spot === null ? "바뀐 줄에 커서를 두면 넣고 뺄 수 있습니다" : null;
  // 메뉴가 열린 사이 파일이 바뀔 수 있어, 되돌릴 줄은 메뉴를 연 때의 글과 묶어 둔다. 줄바꿈이 섞인 파일은 줄만 되돌릴 수 없다.
  const boxMenu = useItemMenu(({ ranges, split, onSplit, stamp, digest }: PickMenu & Seen): MenuEntry[] => [
    { kind: "radio", id: "split-lines", label: "줄마다 고르기", checked: split, onSelect: onSplit }, { kind: "separator", id: "undo" },
    { kind: "item", id: "discard-change", label: "이 변경 되돌리기…", danger: true, disabled: !lines?.onDiscard || now?.kind !== "text" || now.eol === "mixed", onSelect: () => lines?.onDiscard?.({ stamp, lines: { digest, ranges } }) },
  ]);

  return <section ref={box} className="git-file" aria-label={`${name} 비교`}>
    <FileHead file={file} encoding={encoding} count={amount} before={onBack && !mobile && <Button type="button" variant="ghost" size="icon-xs" className="git-back" aria-label="커밋 목록으로 돌아가기" title="커밋 목록으로 돌아가기 (Esc)" onClick={onBack}><ArrowLeft aria-hidden="true" /></Button>}>
      {mobile ? text && !whole && !narrow && <LookSwitch mode={shown.mode} narrow={false} /> : <div className="git-file-tools">
        {picking && text && <Button type="button" variant="ghost" size="icon-xs" className="git-pick-here" aria-label={inside ? "이 변경 빼기" : "이 변경 넣기"} aria-disabled={barred !== null || undefined} title={barred ?? (inside ? "이 변경을 커밋에서 빼기 (Space)" : "이 변경을 커밋에 넣기 (Space)")}
          onClick={() => { if (!barred) diff.current?.toggle(); }}>{inside ? <SquareMinus aria-hidden="true" /> : <SquarePlus aria-hidden="true" />}</Button>}
        <StepButtons onStep={onStep} />
        {text && !whole && <LookSwitch mode={shown.mode} narrow={narrow} />}
        {text && <LookMenu items={lookItems(look, useGit.getState().setLook)} />}
        <MoreButton onOpen={(...at) => onMenu(file, ...at)} />
      </div>}
    </FileHead>
    <div className="git-file-body">
      {file.special === "repo" ? <GitNotice icon={<FolderGit2 />} title="이 저장소 안에 든 다른 저장소입니다">
          <p>따로 관리되는 저장소라 여기서는 비교하지 않습니다.</p>
          <div className="git-notice-actions"><Button type="button" size="sm" onClick={() => useGit.getState().choose({ path: fileAt(repo, file.file), name })}>이 저장소 열기</Button></div>
        </GitNotice>
        : content.error && !data ? <GitTrouble error={content.error} path={repo} onRetry={() => void content.refetch()} />
        : !data ? <GitWait>파일을 읽고 있습니다</GitWait>
        : text ? <DiffView key={identity} ref={diff} name={file.file} names={names} before={text.before} after={text.after} look={shown} dark={dark} compact={mobile} start={start} onChanges={setCount}
            {...(lines ? { picks: lines.part ? lines.part.digest === data.digest ? lines.part.picks : "off" : lines.state === "on" ? "on" : "off", onPicks: (next, changes) => lines.onPick(next, changes, seen), onSpot: setSpot, onPickMenu: (menu) => boxMenu.open({ ...menu, ...seen }, Array.from(box.current!.querySelectorAll<HTMLElement>(".cm-content")).at(-1)!, menu.x, menu.y) } : {})}
            titles={whole || mobile ? undefined : [file.oldFile && !text.only ? `${names[0]} · ${file.oldFile}` : names[0], names[1]]} />
        : <Other key={identity} repo={repo} file={file} content={data} names={names} work={after === WORK} turn={versions.turn} />}
    </div>
    {boxMenu.node}
    {actions && <>
      <footer className="git-steps"><button type="button" onClick={() => onStep(-1)}><ChevronUp aria-hidden="true" />이전 변경</button><button type="button" onClick={() => onStep(1)}>다음 변경<ChevronDown aria-hidden="true" /></button></footer>
      <GitFileInfo icon={<type.icon />} name={name} folder={folder} actions={actions}
        facts={[["상태", CHANGES[file.change][1]], ["변경", amount.replace("변경 ", "")], ["커밋", picking && (picking.state === "on" ? "넣음" : picking.state === "off" ? "뺌" : "일부 줄만")], ["옛 이름", file.oldFile], ["줄바꿈", now && EOLS[now.eol]], ["인코딩", encoding && ENCODINGS[encoding]]]}
        look={text ? lookItems(look, ({ softWraps, ...next }) => { if (softWraps !== undefined) useGit.getState().setPhoneWrap(softWraps); else useGit.getState().setLook(next); }) : []} />
    </>}
  </section>;
}

/** 글로 비교할 수 있으면 두 글. 한쪽이 없으면(새 파일·지운 파일) only다. 글이 같으면 비교할 것이 없으므로 null이다. */
function textsOf({ before, after }: GitContent): { before: string; after: string; only: boolean } | null {
  if (before.kind === "text" && after.kind === "text") return before.text === after.text ? null : { before: before.text, after: after.text, only: false };
  if (before.kind === "none" && after.kind === "text") return { before: "", after: after.text, only: true };
  if (before.kind === "text" && after.kind === "none") return { before: before.text, after: "", only: true };
  return null;
}

function LookSwitch({ mode, narrow }: { mode: DiffLook["mode"]; narrow: boolean }) {
  const one = (value: DiffLook["mode"], label: string, icon: ReactNode) => <button type="button" role="radio" aria-checked={mode === value} aria-label={label} data-tooltip={narrow && value === "side-by-side" ? "창이 좁아 한 칸으로 보입니다" : label} aria-disabled={narrow && value === "side-by-side" || undefined}
    onClick={() => { if (!narrow) useGit.getState().setLook({ mode: value }); }}>{icon}</button>;
  return <div className="files-segment" role="radiogroup" aria-label="비교 모양">{one("side-by-side", "좌우로 나란히", <Columns2 aria-hidden="true" />)}{one("unified", "한 칸에 이어서", <Rows2 aria-hidden="true" />)}</div>;
}

/** 공백·강조·접기 설정. 저장소와 상관없이 다음에도 그대로 쓴다. */
export function lookItems(look: DiffLook, set: (next: Partial<DiffLook>) => void): MenuEntry[] {
  return [
    { kind: "label", id: "ignore", label: "공백" },
    { kind: "radio", id: "ignore-none", label: "공백까지 비교", checked: look.ignorePolicy === "DEFAULT", onSelect: () => set({ ignorePolicy: "DEFAULT" }) },
    { kind: "radio", id: "ignore-trim", label: "줄 끝 공백 무시", checked: look.ignorePolicy === "TRIM_WHITESPACES", onSelect: () => set({ ignorePolicy: "TRIM_WHITESPACES" }) },
    { kind: "radio", id: "ignore-space", label: "공백 무시", checked: look.ignorePolicy === "IGNORE_WHITESPACES", onSelect: () => set({ ignorePolicy: "IGNORE_WHITESPACES" }) },
    { kind: "radio", id: "ignore-blank", label: "공백과 빈 줄 무시", checked: look.ignorePolicy === "IGNORE_WHITESPACES_CHUNKS", onSelect: () => set({ ignorePolicy: "IGNORE_WHITESPACES_CHUNKS" }) },
    { kind: "separator", id: "s1" },
    { kind: "label", id: "highlight", label: "달라진 곳 강조" },
    { kind: "radio", id: "highlight-line", label: "줄", checked: look.highlightPolicy === "BY_LINE", onSelect: () => set({ highlightPolicy: "BY_LINE" }) },
    { kind: "radio", id: "highlight-word", label: "낱말", checked: look.highlightPolicy === "BY_WORD", onSelect: () => set({ highlightPolicy: "BY_WORD" }) },
    { kind: "radio", id: "highlight-split", label: "낱말, 변경을 잘게 나눠서", checked: look.highlightPolicy === "BY_WORD_SPLIT", onSelect: () => set({ highlightPolicy: "BY_WORD_SPLIT" }) },
    { kind: "radio", id: "highlight-char", label: "글자", checked: look.highlightPolicy === "BY_CHAR", onSelect: () => set({ highlightPolicy: "BY_CHAR" }) },
    { kind: "separator", id: "s2" },
    { kind: "radio", id: "collapse", label: "바뀌지 않은 부분 접기", checked: look.collapseUnchanged, onSelect: () => set({ collapseUnchanged: !look.collapseUnchanged }) },
    { kind: "radio", id: "wrap", label: "긴 줄 바꿔 보이기", checked: look.softWraps, onSelect: () => set({ softWraps: !look.softWraps }) },
    { kind: "radio", id: "space-marks", label: "공백 문자 보이기", checked: look.showWhitespaces, onSelect: () => set({ showWhitespaces: !look.showWhitespaces }) },
  ];
}
export function LookMenu({ items }: { items: MenuEntry[] }) {
  const [at, setAt] = useState<{ left: number; top: number; closing?: boolean } | null>(null), button = useRef<HTMLButtonElement>(null);
  return <>
    <Button ref={button} type="button" variant="ghost" size="icon-xs" aria-label="보기 설정" title="보기 설정" aria-haspopup="menu" aria-expanded={at !== null && !at.closing}
      onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); setAt({ left: box.right - 220, top: Math.max(4, Math.min(box.bottom + 4, window.innerHeight - 470)) }); }}><SlidersHorizontal aria-hidden="true" /></Button>
    {at && <DesktopMenu className="git-look-menu" items={items} position={at} leaving={Boolean(at.closing)} onClose={(focus) => { setAt({ ...at, closing: true }); if (focus) button.current?.focus({ preventScroll: true }); }} onExited={() => setAt((now) => (now?.closing ? null : now))} />}
  </>;
}

/** 글이 아니거나 글은 그대로인 파일. 무엇이 달라졌는지 두 칸으로 견준다. work면 지금 파일과 견주는 중이다. */
function Other({ repo, file, names, work, turn, content: { before, after } }: { repo: string; file: GitFile; names: Names; work: boolean; turn: string | undefined; content: GitContent }) {
  const sides = [before, after] as const, has = (kind: GitSide["kind"]) => sides.some((side) => side.kind === kind);
  if (has("image")) return <Pictures repo={repo} file={file} sides={sides} names={names} turn={turn} />;
  if (before.kind === "text" && after.kind === "text") {
    const eol = before.eol !== after.eol, encoding = before.encoding !== after.encoding;
    if (eol || encoding) return <Pair names={names} title={`${eol && encoding ? "줄바꿈과 인코딩" : eol ? "줄바꿈" : "인코딩"}만 바뀌었습니다`} about="글은 그대로입니다." cells={sides.map((side) => side.kind === "text" ? [EOLS[side.eol], ENCODINGS[side.encoding]].join(" · ") : "")} />;
    if (file.oldFile) return <Pair names={names} title="이름만 바뀌었습니다" about="내용은 그대로입니다." cells={[file.oldFile, file.file]} />;
    return <GitNotice icon={<FileQuestion />} title="글은 그대로입니다"><p>파일 권한처럼 글이 아닌 것만 바뀌었습니다.</p></GitNotice>;
  }
  if (!has("submodule") && !has("link") && before.kind === "none" && after.kind === "none") return <GitNotice icon={<FileQuestion />} title="파일이 없습니다"><p>그 사이에 지워졌거나 옮겨졌습니다.</p></GitNotice>;
  const [title, about] = has("submodule") ? ["하위 모듈이 가리키는 커밋이 바뀌었습니다", ""]
    : has("link") ? ["링크가 가리키는 곳이 바뀌었습니다", ""]
    : has("lfs") ? ["내용을 비교할 수 없는 파일입니다", "Git LFS로 따로 보관하는 파일입니다."]
    : sides.some((side) => side.kind === "large" && side.size > GIT_MAX_TEXT) ? ["5MB가 넘어 비교를 열지 않았습니다", after.kind === "none" ? "" : work ? "파일 메뉴의 「파일 열기」로 볼 수 있습니다." : "지금의 내용은 파일 메뉴의 「지금 파일 열기」로 볼 수 있습니다."]
    // 봇의 차례를 적을 때만 생긴다(turns.ts).
    : has("large") ? ["비교할 내용이 남아 있지 않습니다", "봇이 일하던 때 다른 프로그램이 이 파일을 쓰고 있어 읽지 못했습니다."]
    : ["내용을 비교할 수 없는 파일입니다", ""];
  return <Pair names={names} title={title!} about={about!} cells={sides.map(cellOf)} />;
}

export function cellOf(side: GitSide): string {
  if (side.kind === "none") return "없음";
  if (side.kind === "text") return `글 · ${side.text ? side.text.replace(/\n$/, "").split("\n").length.toLocaleString() : 0}줄`;
  if (side.kind === "link") return side.text;
  if (side.kind === "submodule") return side.commit?.slice(0, 7) ?? "커밋 없음";
  return formatSize(side.size);
}

/** 앞에서 뒤로 바뀐 것이면 사이에 화살표를 둔다. apart면 둘 가운데 하나를 고를 것이라 두지 않는다. */
export function Pair({ title, about, cells, names, apart = false }: { title: string; about: string; cells: string[]; names: Names; apart?: boolean }) {
  return <GitNotice icon={<FileWarning />} title={title}>{about && <p>{about}</p>}
    <dl className="git-pair"><div><dt>{names[0]}</dt><dd>{cells[0]}</dd></div>{!apart && <ArrowRight aria-hidden="true" />}<div><dt>{names[1]}</dt><dd>{cells[1]}</dd></div></dl>
  </GitNotice>;
}

/** 두 그림을 나란히. 투명한 부분은 바둑판으로 보인다. */
export function Pictures({ repo, file, sides, names, turn }: { repo: string; file: GitFile; sides: readonly [GitSide, GitSide]; names: Names; /** 봇의 차례를 볼 때의 실행 번호 */ turn?: string }) {
  return <div className="git-pictures">{sides.map((side, i) => {
    const label = names[i]!;
    // 작업 파일은 주소가 그대로면 브라우저가 앞의 그림을 다시 쓴다. 바뀐 때를 붙여 새로 받게 한다(서버는 이 값을 보지 않는다).
    const src = side.kind !== "image" ? null : side.blob ? blobUrl(repo, side.blob, side.type, turn) : `${contentUrl(fileAt(repo, file.file))}&at=${encodeURIComponent(file.stamp)}`;
    return <Picture key={`${i}:${src}`} label={label} src={src} lack={side.kind === "none" ? "없음" : side.kind === "large" ? "내용을 남기지 않았습니다" : "그림이 아닙니다"} about={side.kind === "none" ? "" : cellOf(side)} name={i === 0 ? file.oldFile ?? file.file : file.file} />;
  })}</div>;
}
function Picture({ label, src, lack, about, name }: { label: string; src: string | null; /** src가 없는 까닭 */ lack: string; about: string; name: string }) {
  const [size, setSize] = useState<string | null>(null), [broken, setBroken] = useState(false);
  return <figure><figcaption><strong>{label}</strong><span>{[size, about].filter(Boolean).join(" · ")}</span></figcaption>
    <div className="git-picture">{src === null || broken ? <span><ImageOff aria-hidden="true" />{src === null ? lack : "그림을 열 수 없습니다"}</span>
      : <img src={src} alt={`${label}: ${name}`} decoding="async" draggable={false} onError={() => setBroken(true)} onLoad={(event) => setSize(`${event.currentTarget.naturalWidth}×${event.currentTarget.naturalHeight}`)} />}</div>
  </figure>;
}
