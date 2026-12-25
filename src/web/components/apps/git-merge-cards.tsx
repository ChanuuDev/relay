import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { Check, ChevronRight, PencilLine, RotateCcw, WandSparkles } from "lucide-react";
import { codeLanguage } from "../../lib/files";
import { renderCode } from "../../lib/highlight";
import type { MergeBoard, MergeDraft, MergeSpot, MergeWay } from "../../lib/merge-model";
import { collapseHeight, dur, expandHeight, glideScroll, stopGlide } from "../../lib/motion";
import { usePresence } from "../../lib/presence";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import type { MergeStart, SolveHandle } from "./git-merge";

/* 충돌마다 카드 하나. 휴대폰과 좁은 창에서 세 칸을 대신한다. 어느 쪽을 쓸지 고르면 그 자리가 결과로 접히고 다음 충돌로 넘어간다. */

/** 이보다 긴 조각은 앞만 보이고, 누르면 모두 편다. */
const LONG = 14, SHOWN = 10;
/** 카드를 목록의 맨 위에 둘 때 남기는 틈 */
const GAP = 8;

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((line, i) => line === b[i]);
/** 무엇으로 정했는지. 결과를 양쪽의 글과 견줘 말하므로 세 칸에서 정한 것도 맞게 나온다. */
const chosenOf = ({ now, mine, theirs, base }: MergeSpot) => (same(now, mine) ? "내 것" : same(now, theirs) ? "받은 것" : same(now, [...mine, ...theirs]) ? "둘 다" : same(now, base) ? "원래 글" : "합친 글");
/** 모두 지웠으면 빈 줄 하나가 아니라 아무 줄도 없는 것이다. */
const linesOf = (text: string) => (text ? text.split("\n") : []);
/** 직접 고칠 때 처음 채워 두는 글 */
const firstText = ({ done, now, mine, theirs }: MergeSpot) => (done ? now : [...mine, ...theirs]).join("\n");
/** 카드마다 직접 고치고 있는 글. 여러 카드를 함께 고칠 수 있다. */
type Writing = Readonly<Record<number, string>>;

export function MergeCards({ name, titles, board, draft, wrap, start, onDraft, ref }: { name: string; titles: readonly [mine: string, theirs: string]; board: MergeBoard; draft: MergeDraft; wrap: boolean; start: MergeStart; onDraft: (draft: MergeDraft) => void; ref: Ref<SolveHandle> }) {
  const list = useRef<HTMLDivElement>(null), spots = useMemo(() => board.spots(draft), [board, draft]), [writing, setWriting] = useState<Writing>({}), latest = useRef({ draft, writing, onDraft });
  latest.current = { draft, writing, onDraft };
  const write = (index: number, text: string | null) => setWriting(({ [index]: _, ...others }) => (text === null ? others : { ...others, [index]: text }));
  /** 단추로 옮겨 간 충돌. 손으로 굴리면 잊는다. */
  const here = useRef<number | null>(null), soon = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cardOf = (index: number) => list.current?.querySelector<HTMLElement>(`[data-spot="${index}"]`) ?? null;
  const reveal = (index: number, { glide = true, focus = true } = {}) => {
    const box = list.current, card = cardOf(index);
    if (!box || !card) return;
    stopGlide(box);
    const from = box.scrollTop;
    here.current = index;
    box.scrollTop = from + card.getBoundingClientRect().top - box.getBoundingClientRect().top - GAP;
    if (glide) glideScroll(box, from);
    if (focus) card.focus({ preventScroll: true });
  };
  const settle = (index: number, way: MergeWay) => {
    const next = board.settle(latest.current.draft, index, way);
    write(index, null); onDraft(next); clearTimeout(soon.current);
    if (way === "again") return;
    // 접히고 펴지는 움직임이 끝나면 다음 충돌로 간다. 그 충돌이 이미 다 보이면 굴리지 않아 방금 정한 결과도 함께 보인다.
    const open = board.spots(next).filter((spot) => !spot.done), to = open.find((spot) => spot.index > index) ?? open[0];
    if (to) soon.current = setTimeout(() => {
      const card = cardOf(to.index), box = list.current!.getBoundingClientRect(), at = card?.getBoundingClientRect();
      if (at && at.top >= box.top && at.bottom <= box.bottom) { here.current = to.index; card!.focus({ preventScroll: true }); } else reveal(to.index);
    }, dur("base") * 1000 + 40);
  };
  useLayoutEffect(() => {
    const open = spots.filter((spot) => !spot.done), to = start.at === 0 ? open[0] : open.at(-1);
    if (to) reveal(to.index, { glide: false, focus: start.focus });
    // 고치던 글을 두고 떠나면(다른 파일을 고르거나 창이 넓어짐) 그 글로 정한 것으로 남긴다. 열기만 하고 고치지 않았으면 정하지 않은 채로 둔다.
    return () => {
      clearTimeout(soon.current);
      const { draft, writing, onDraft } = latest.current, edited = board.spots(draft).filter((spot) => writing[spot.index] !== undefined && writing[spot.index] !== firstText(spot));
      if (edited.length) onDraft(edited.reduce((now, { index }) => board.settle(now, index, linesOf(writing[index]!)), draft));
    };
  }, []);
  useImperativeHandle(ref, () => ({
    now: () => latest.current.draft, find: () => false, focus: () => list.current?.focus({ preventScroll: true }),
    held: () => { const at = spots.find((spot) => latest.current.writing[spot.index] !== undefined); if (at) { reveal(at.index); cardOf(at.index)?.querySelector("textarea")?.focus({ preventScroll: true }); } return at !== undefined; },
    step: (to) => {
      // 손으로 굴렸으면 지금 맨 위에 보이는 카드에서 센다.
      const top = list.current!.getBoundingClientRect().top + GAP + 1, at = here.current ?? spots.find(({ index }) => (cardOf(index)?.getBoundingClientRect().bottom ?? 0) > top)?.index ?? -1;
      const next = to === 1 ? spots.find((spot) => !spot.done && spot.index > at) : spots.findLast((spot) => !spot.done && spot.index < at);
      if (next) reveal(next.index);
      return next !== undefined;
    },
  }), [spots]);
  const language = codeLanguage(name)?.language ?? null, moved = () => { here.current = null; clearTimeout(soon.current); };
  return <div ref={list} className="git-clashes" tabIndex={-1} onWheel={moved} onTouchMove={moved} onPointerDown={() => clearTimeout(soon.current)}>
    {spots.map((spot, i) => <Card key={spot.index} spot={spot} title={`충돌 ${i + 1}/${spots.length}`} titles={titles} language={language} wrap={wrap} text={writing[spot.index] ?? null}
      onWay={(way) => settle(spot.index, way)} onWrite={(text) => write(spot.index, text)} />)}
  </div>;
}

type Look = { language: string | null; wrap: boolean };
function Card({ spot, title, titles, text, onWay, onWrite, ...look }: Look & { spot: MergeSpot; title: string; titles: readonly [mine: string, theirs: string]; /** 직접 고치는 글. 고치는 중이 아니면 null */ text: string | null; onWay: (way: MergeWay) => void; onWrite: (text: string | null) => void }) {
  const { mine, theirs, base, simple } = spot, mode = text !== null ? "write" : spot.done ? "done" : "choose", [original, setOriginal] = useState(false);
  const choose = usePresence(mode === "choose" ? spot : null, expandHeight, collapseHeight), write = usePresence(text, expandHeight, collapseHeight), done = usePresence(mode === "done" ? spot : null, expandHeight, collapseHeight), before = usePresence(original ? base : null, expandHeight, collapseHeight);
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { if (mode === "write") field.current?.focus({ preventScroll: true }); }, [mode]);
  return <article className="git-clash" data-spot={spot.index} data-mode={mode} tabIndex={-1} aria-label={title}>
    <header><strong>{title}</strong><small>{spot.line.toLocaleString()}번째 줄</small>{mode === "done" && <span className="git-clash-chosen"><Check aria-hidden="true" />{chosenOf(spot)}</span>}</header>
    <Code lines={spot.before} near {...look} />
    {choose.value && <div ref={choose.box}><div className="git-clash-part">
      <section data-side="mine"><h4>{titles[0]}</h4><Code lines={mine} none="이 줄들을 지웠습니다." {...look} /></section>
      <section data-side="theirs"><h4>{titles[1]}</h4><Code lines={theirs} none="이 줄들을 지웠습니다." {...look} /></section>
      {base.length > 0 && <button type="button" className="git-clash-more" aria-expanded={original} onClick={() => setOriginal(!original)}><ChevronRight aria-hidden="true" />고치기 전의 글</button>}
      {before.value && <div ref={before.box}><section data-side="base"><Code lines={before.value} {...look} /></section></div>}
      <div className="git-clash-ways" role="group" aria-label="이 충돌을 푸는 방법">
        {simple && <Button type="button" size="sm" data-wide="" onClick={() => onWay("auto")}><WandSparkles aria-hidden="true" />자동으로 합치기</Button>}
        <Button type="button" size="sm" variant="secondary" onClick={() => onWay("mine")}>내 것</Button><Button type="button" size="sm" variant="secondary" onClick={() => onWay("theirs")}>받은 것</Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => onWay("both")}>둘 다</Button><Button type="button" size="sm" variant="secondary" onClick={() => onWrite(firstText(spot))}>직접 고치기</Button>
      </div>
    </div></div>}
    {write.value !== null && <div ref={write.box}><div className="git-clash-part">
      <Textarea ref={field} className="git-clash-text" value={write.value} aria-label={`${title} 직접 고치기`} wrap={look.wrap ? "soft" : "off"} spellCheck={false} autoCapitalize="none" onChange={(event) => onWrite(event.target.value)} />
      <div className="git-clash-ways" role="group" aria-label="고친 글"><Button type="button" size="sm" onClick={() => onWay(linesOf(text ?? ""))}>이대로 정하기</Button><Button type="button" size="sm" variant="secondary" onClick={() => onWrite(null)}>취소</Button></div>
    </div></div>}
    {done.value && <div ref={done.box}><div className="git-clash-part">
      <section data-side="now"><Code lines={done.value.now} none="이 자리에는 글이 남지 않습니다." {...look} /></section>
      <div className="git-clash-ways" role="group" aria-label="정한 결과"><Button type="button" size="sm" variant="secondary" onClick={() => onWay("again")}><RotateCcw aria-hidden="true" />다시 고르기</Button><Button type="button" size="sm" variant="secondary" onClick={() => onWrite(firstText(spot))}><PencilLine aria-hidden="true" />직접 고치기</Button></div>
    </div></div>}
    <Code lines={spot.after} near {...look} />
  </article>;
}

/** 코드 몇 줄. near는 충돌한 자리의 앞뒤라 흐리게 둔다. 줄이 없으면 none을 적는다. */
function Code({ lines, language, wrap, near, none }: Look & { lines: readonly string[]; near?: boolean; none?: string }) {
  const [whole, setWhole] = useState(false), long = lines.length > LONG, rest = usePresence(long && whole ? lines.slice(SHOWN) : null, expandHeight, collapseHeight);
  if (!lines.length) return none ? <p className="git-clash-none">{none}</p> : null;
  return <>
    <div className="git-clash-code viewer-code" data-wrap={wrap ? "" : undefined} data-near={near ? "" : undefined}>
      <Painted text={(long ? lines.slice(0, SHOWN) : lines).join("\n")} language={language} />
      {rest.value && <div ref={rest.box}><Painted text={rest.value.join("\n")} language={language} /></div>}
    </div>
    {long && <button type="button" className="git-clash-more" aria-expanded={whole} onClick={() => setWhole(!whole)}><ChevronRight aria-hidden="true" />{whole ? "줄이기" : `나머지 ${(lines.length - SHOWN).toLocaleString()}줄 보기`}</button>}
  </>;
}
function Painted({ text, language }: { text: string; language: string | null }) {
  const html = useMemo(() => renderCode(text, language).html, [text, language]);
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}
