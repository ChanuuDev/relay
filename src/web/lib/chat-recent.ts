import { useCallback, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { ChatMessage, ChatStep } from "@relay/core";
import { chatProgress, type RoomLine, type Segment } from "./chat-progress";

/*
 * 긴 대화는 최근 것부터 그린다. 서식 있는 글은 저마다 편집기를 띄우므로(한 편에 5ms 남짓) 한꺼번에 그리면 채팅을 여는 동안 화면이 멈춘다.
 * 열 때는 FIRST만큼 그려 바로 보이고, 쉬는 틈마다 MORE씩 BASE까지 채운다. 웬만한 대화는 여기서 다 그려진다.
 * 그보다 앞은 위로 올라가 그려 둔 것이 모자랄 때 이어 그린다(chat-stage.ts). 답 하나가 아주 길 수 있어 진행 과정의 중간에서도 나눈다.
 */

/** 무게 1은 서식 있는 짧은 글 한 편이다. */
const FIRST = 30, BASE = 160, MORE = 8;

/** 서식이나 경로가 없는 한 줄짜리 설명. 편집기 없이 글로만 그린다. */
export const plainNote = (text: string) => /^\p{L}[\p{L}\p{N} ,.!?·“”‘’()%-]*$/u.test(text) && !text.includes("www.");
const LIGHT = .2, LINE = .5;
const formatted = (text: string) => 1 + text.length / 2_000;

/** 그리기 시작할 수 있는 자리. step은 그 줄에서 처음 보일 걸음의 번호이고, null이면 줄을 처음부터 그린다. weight는 다음 자리까지의 무게다. */
export type Piece = { row: string; step: number | null; weight: number };

/** 채팅: 말마다 하나, 진행 과정이 있으면 걸음 묶음마다 하나씩 더. 잇달아 쓴 도구는 한 묶음이라 그 사이에서는 나누지 않는다. */
export function chatPieces(messages: readonly ChatMessage[], segments: ReadonlyMap<string, Segment>): Piece[] {
  const pieces: Piece[] = [];
  for (const message of messages) {
    const segment = segments.get(message.id), reply = message.role === "assistant";
    const { steps, saved } = segment ?? (reply ? chatProgress(message.activity) : { steps: [], saved: undefined });
    const from = segment?.from ?? message.activity?.stepOffset ?? 0, at = (index: number) => steps[index]?.index ?? from + index;
    let piece: Piece = { row: message.id, step: null, weight: saved?.length ?? 0 };
    pieces.push(piece);
    steps.forEach((step: ChatStep, index) => {
      if (index && (step.kind !== "tool" || steps[index - 1]!.kind !== "tool")) pieces.push(piece = { row: message.id, step: at(index), weight: 0 });
      if (step.kind === "note") piece.weight += plainNote(step.text) ? LIGHT : formatted(step.text);
      else if (!piece.weight) piece.weight = LIGHT;
    });
    const answer = reply && message.state !== "working" ? message.text.slice(message.activity?.shownReplyChars ?? 0) : "";
    const body = answer ? formatted(answer) : LINE;
    if (steps.length) pieces.push({ row: message.id, step: at(steps.length - 1) + 1, weight: body });
    else piece.weight += body;
  }
  return pieces;
}

/** 대화방: 줄마다 하나. 진행 과정은 접혀 있어 펼치기 전에는 그리지 않는다. */
export const roomPieces = (lines: readonly RoomLine[]): Piece[] => lines.map(({ key, message, history }) =>
  ({ row: key, step: null, weight: message.role === "bot" && !history && message.text ? formatted(message.text) : LINE }));

/** end 앞으로 무게가 want만큼 찰 때까지 물러난 자리. */
export function reach(pieces: readonly Piece[], end: number, want: number): number {
  let at = end;
  for (let sum = 0; at > 0 && sum < want;) sum += pieces[--at]!.weight;
  return at;
}
const weigh = (pieces: readonly Piece[], from: number) => pieces.slice(from).reduce((sum, piece) => sum + piece.weight, 0);

type Mark = { scope: string; asked: string | undefined; row: string; step: number | null; at: number };
/** 기억한 자리를 지금 목록에서 찾는다. 앞쪽 걸음이 보관 범위에서 밀려났거나 줄이 사라졌으면 가장 가까운 자리다. */
export function locate(pieces: readonly Piece[], mark: Pick<Mark, "row" | "step" | "at">): number {
  const first = pieces.findIndex((piece) => piece.row === mark.row);
  if (first < 0) return Math.min(mark.at, Math.max(0, pieces.length - 1));
  let at = first;
  while (mark.step !== null && pieces[at + 1]?.row === mark.row && pieces[at + 1]!.step! <= mark.step) at++;
  return at;
}

/** 아직 그리지 않은 말로 가기 전에 그 말까지 그린다. 부른 뒤에는 화면에 있으므로 바로 찾아갈 수 있다. */
const revealers = new Set<(row: string) => void>();
export const revealMessage = (id: string) => flushSync(() => { for (const reveal of revealers) reveal(id); });

export type Recent = {
  /** 처음 그릴 줄. 그 앞의 줄은 그리지 않는다. */
  row: string | undefined;
  /** 처음 그릴 줄에서 처음 보일 걸음의 번호. */
  since: number | undefined;
  /** 그린 범위가 바뀌었음을 알리는 값. */
  drawn: string;
  /** 앞을 조금 더 그린다. 다 그렸으면 null이다. */
  more: (() => void) | null;
  /** 아직 기본으로 보일 만큼 그리지 않았다. */
  filling: boolean;
};

/** scope가 바뀌면 다른 대화로 보고 끝에서부터 다시 그린다. asked는 마지막으로 내가 보낸 말이다. */
export function useRecent(pieces: readonly Piece[], scope: string, asked: string | undefined): Recent {
  const [mark, setMark] = useState<Mark | null>(null);
  const markAt = (at: number): Mark => ({ scope, asked, at, row: pieces[at]!.row, step: pieces[at]!.step });
  let at = 0;
  if (pieces.length) {
    if (mark?.scope !== scope) setMark(markAt(at = reach(pieces, pieces.length, FIRST)));
    else {
      at = locate(pieces, mark);
      // 말을 보내면 끝으로 간다. 위를 읽느라 많이 그려 둔 것은 이때 덜어 낸다.
      if (mark.asked !== asked) setMark(markAt(at = weigh(pieces, at) > BASE * 2 ? reach(pieces, pieces.length, BASE) : at));
    }
  }
  const more = useCallback(() => setMark(markAt(reach(pieces, at, MORE))), [pieces, scope, asked, at]);
  useEffect(() => {
    if (!at) return;
    const reveal = (row: string) => { const found = pieces.findIndex((piece) => piece.row === row); if (found >= 0 && found < at) setMark(markAt(found)); };
    revealers.add(reveal);
    return () => { revealers.delete(reveal); };
  }, [pieces, scope, asked, at]);
  const start = pieces[at];
  return { row: start?.row, since: start?.step ?? undefined, drawn: `${start?.row}:${start?.step}`, more: at ? more : null, filling: at > 0 && weigh(pieces, at) < BASE };
}
