/*
 * 채팅에서 쓰는 가벼운 서식. 입력창과 보낸 말풍선이 같은 규칙으로 글을 읽는다.
 * 글은 언제나 Markdown 원문이고(봇에게도 원문이 간다), 여기서는 어디를 어떻게 보일지만 정한다.
 */

export type ChatLineKind = "text" | "bullet" | "number" | "quote" | "heading" | "rule" | "fence" | "code";
export type ChatLine = {
  kind: ChatLineKind;
  /** 원문에서 이 줄의 자리. end는 줄바꿈 글자의 자리(글의 끝이면 글의 길이)다. */
  start: number;
  end: number;
  /** 글머리 기호까지 뺀 본문이 시작하는 자리. 기호가 없으면 start와 같다. */
  body: number;
  /** 글머리 기호의 글자(`-`, `3.`, `>`, `##`, 여는 ```` ``` ````). */
  marker: string;
  /** 앞 공백이 나타내는 단계(두 칸에 하나). */
  depth: number;
  /** 할 일 목록이면 체크했는지. */
  checked?: boolean;
  /** 코드 울타리를 닫는 줄. */
  closes?: boolean;
};
export type ChatSpanKind = "code" | "bold" | "italic" | "strike";
/** 글 안의 서식 하나. mark는 앞뒤 기호의 길이다. */
export type ChatSpan = { kind: ChatSpanKind; start: number; end: number; mark: number };

const BULLET = /^([ \t]*)([-*+•])([ \t]+)(?:\[([ xX])\][ \t]+)?/;
const NUMBER = /^([ \t]*)(\d{1,4}[.)])([ \t]+)/;
const QUOTE = /^([ \t]*)(>)([ \t]?)/;
const HEADING = /^(#{1,6})([ \t]+)(?=\S)/;
const RULE = /^[ \t]*(?:-[ \t]*){3,}$|^[ \t]*(?:\*[ \t]*){3,}$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})([^`]*)$/;

const depthOf = (space: string) => Math.min(6, Math.floor(space.replaceAll("\t", "    ").length / 2));

/** 글을 줄마다 읽는다. 코드 울타리 안의 줄은 다른 서식으로 읽지 않는다. */
export function chatLines(text: string): ChatLine[] {
  const lines: ChatLine[] = [];
  let fence: { sign: string; size: number } | null = null;
  for (let start = 0; start <= text.length;) {
    const found = text.indexOf("\n", start), end = found < 0 ? text.length : found, line = text.slice(start, end);
    const row = (kind: ChatLineKind, marker = "", body = 0, depth = 0): ChatLine => ({ kind, start, end, body: start + body, marker, depth });
    const open = FENCE.exec(line);
    if (fence) {
      const closes = Boolean(open && open[1]![0] === fence.sign && open[1]!.length >= fence.size && !open[2]!.trim());
      lines.push(closes ? { ...row("fence", open![1]!), closes: true } : row("code"));
      if (closes) fence = null;
    } else if (open) {
      fence = { sign: open[1]![0]!, size: open[1]!.length };
      lines.push(row("fence", open[1]!));
    } else {
      const bullet = RULE.test(line) ? null : BULLET.exec(line), number = NUMBER.exec(line), quote = QUOTE.exec(line), heading = HEADING.exec(line);
      if (RULE.test(line)) lines.push(row("rule", line.trim(), line.length));
      else if (bullet) lines.push({ ...row("bullet", bullet[2]!, bullet[0].length, depthOf(bullet[1]!)), ...(bullet[4] === undefined ? {} : { checked: bullet[4] !== " " }) });
      else if (number) lines.push(row("number", number[2]!, number[0].length, depthOf(number[1]!)));
      else if (quote) lines.push(row("quote", ">", quote[0].length));
      else if (heading) lines.push(row("heading", heading[1]!, heading[0].length));
      else lines.push(row("text"));
    }
    start = end + 1;
    if (found < 0) break;
  }
  return lines;
}

/** 캐럿이 아직 닫지 않은 코드 울타리 안에 있는지. 그 안에서는 Enter가 보내기 대신 줄을 바꾼다. */
export function inOpenFence(text: string, caret: number): boolean {
  let open = false, inside = false;
  for (const line of chatLines(text)) {
    if (line.kind === "fence") open = !line.closes;
    if (caret >= line.start && caret <= line.end) inside = open;
  }
  return open && inside;
}

const WORD = /[\p{L}\p{N}_]/u;
const MARKS: Array<{ kind: ChatSpanKind; sign: string }> = [{ kind: "bold", sign: "**" }, { kind: "strike", sign: "~~" }, { kind: "italic", sign: "*" }, { kind: "italic", sign: "_" }];

/** 백틱으로 시작하는 코드. 같은 수의 백틱으로 닫혀야 코드이고, 아니면 백틱만 지나간다. */
function codeAt(text: string, start: number, limit: number): { size: number; end: number; closed: boolean } {
  const run = (at: number) => { let size = 1; while (at + size < limit && text[at + size] === "`") size += 1; return size; };
  const size = run(start);
  for (let seek = start + size; seek < limit;) {
    if (text[seek] !== "`") { seek += 1; continue; }
    const next = run(seek);
    if (next === size) return { size, end: seek + size, closed: true };
    seek += next;
  }
  return { size, end: start + size, closed: false };
}

/** 한 줄 안의 서식. 코드 안에서는 다른 서식을 읽지 않고, 겹치면 바깥 것이 먼저 온다. */
export function chatSpans(text: string, from: number, to: number): ChatSpan[] {
  const spans: ChatSpan[] = [];
  const walk = (start: number, end: number) => {
    for (let at = start; at < end;) {
      const char = text[at]!;
      if (char === "\\") { at += 2; continue; }
      if (char === "`") {
        const code = codeAt(text, at, end);
        if (code.closed) spans.push({ kind: "code", start: at, end: code.end, mark: code.size });
        at = code.end;
        continue;
      }
      const mark = MARKS.find(({ sign }) => text.startsWith(sign, at) && at + sign.length < end);
      if (!mark) { at += 1; continue; }
      const { kind, sign } = mark, size = sign.length, inner = at + size;
      // `2 * 3`, `snake_case`처럼 서식이 아닌 기호는 지나간다.
      const opens = !/\s/.test(text[inner]!) && text[inner] !== sign[0] && !(size === 1 && at > 0 && WORD.test(text[at - 1]!));
      let close = -1;
      if (opens) for (let seek = inner; seek + size <= end; seek += 1) {
        // 안에 든 코드는 통째로 건너뛴다(코드 안의 기호로 닫히지 않는다).
        if (text[seek] === "`") { seek = codeAt(text, seek, end).end - 1; continue; }
        if (seek === inner || !text.startsWith(sign, seek) || /\s/.test(text[seek - 1]!)) continue;
        if (size === 1 && (text[seek + 1] === sign || text[seek - 1] === sign || (sign === "_" && WORD.test(text[seek + 1] ?? " ")))) continue;
        close = seek;
        break;
      }
      if (close < 0) { at = inner; while (at < end && text[at] === sign[0]) at += 1; continue; }
      spans.push({ kind, start: at, end: close + size, mark: size });
      walk(inner, close);
      at = close + size;
    }
  };
  walk(from, to);
  return spans;
}

/** 서식으로 보일 것이 하나라도 있는지. 없으면 글 그대로 그린다. */
export const chatFormatted = (text: string, lines = chatLines(text)) => lines.some((line) => line.kind !== "text" || chatSpans(text, line.start, line.end).length > 0);

export type ChatEdit = { text: string; from: number; to: number };
const edit = (text: string, start: number, end: number, next: string, from: number, to = from): ChatEdit => ({ text: text.slice(0, start) + next + text.slice(end), from, to });

/**
 * 줄 바꾸기. 목록과 인용에서는 다음 줄에 같은 기호를 이어 쓰고, 기호만 남은 줄에서는 기호를 지워 목록을 끝낸다.
 * 이어 쓸 것이 없으면 null이다(그냥 줄을 바꾼다).
 */
export function continueLine(text: string, from: number, to = from): ChatEdit | null {
  const line = chatLines(text).find((item) => from >= item.start && from <= item.end);
  if (!line || from < line.body || !(line.kind === "bullet" || line.kind === "number" || line.kind === "quote")) return null;
  if (to <= line.end && !text.slice(line.body, line.end).trim()) return edit(text, line.start, line.end, "", line.start);
  const head = text.slice(line.start, line.body);
  const next = line.kind === "number" ? head.replace(/\d+/, (value) => String(Number(value) + 1)) : line.checked === undefined ? head : head.replace(/\[[ xX]\]/, "[ ]");
  return edit(text, from, to, `\n${next}`, from + 1 + next.length);
}

/** 고른 줄들의 목록 단계를 한 칸 들이거나 낸다. 목록이 아니면 null이다. */
export function indentLines(text: string, from: number, to: number, out: boolean): ChatEdit | null {
  const lines = chatLines(text).filter((line) => line.end >= from && line.start <= to);
  if (!lines.some((line) => line.kind === "bullet" || line.kind === "number")) return null;
  let next = text, start = from, end = to;
  for (const line of lines.reverse()) {
    const spaces = /^[ \t]*/.exec(text.slice(line.start, line.end))![0];
    const cut = out ? (spaces.startsWith("\t") ? 1 : Math.min(2, spaces.length)) : 0;
    if (out && !cut) continue;
    next = out ? next.slice(0, line.start) + next.slice(line.start + cut) : `${next.slice(0, line.start)}  ${next.slice(line.start)}`;
    const delta = out ? -cut : 2;
    if (line.start <= from) start = Math.max(line.start, start + delta);
    end = Math.max(line.start, end + delta);
  }
  return next === text ? null : { text: next, from: start, to: Math.max(start, end) };
}

/** 고른 글을 기호로 감싸거나, 이미 감쌌으면 벗긴다. 고른 글이 없으면 기호 한 쌍을 넣고 그 사이에 캐럿을 둔다. */
export function toggleMark(text: string, from: number, to: number, sign: string): ChatEdit {
  const size = sign.length, body = text.slice(from, to);
  if (text.slice(from - size, from) === sign && text.slice(to, to + size) === sign) return edit(text, from - size, to + size, body, from - size, to - size);
  if (body.length > size * 2 && body.startsWith(sign) && body.endsWith(sign)) return edit(text, from, to, body.slice(size, -size), from, to - size * 2);
  return edit(text, from, to, `${sign}${body}${sign}`, from + size, to + size);
}

/** 고른 줄들을 글머리 목록이나 번호 목록으로 바꾸거나, 이미 그 목록이면 되돌린다. */
export function toggleList(text: string, from: number, to: number, kind: "bullet" | "number" | "quote"): ChatEdit {
  const lines = chatLines(text).filter((line) => line.end >= from && line.start <= to), first = lines[0]!, last = lines[lines.length - 1]!;
  const off = lines.every((line) => line.kind === kind || line.start === line.end) && lines.some((line) => line.kind === kind);
  const rows = lines.map((line, index) => {
    const space = line.kind === "bullet" || line.kind === "number" ? /^[ \t]*/.exec(text.slice(line.start, line.end))![0] : "";
    const body = text.slice(line.body, line.end);
    return off ? body : `${space}${kind === "bullet" ? "- " : kind === "quote" ? "> " : `${index + 1}. `}${body}`;
  });
  const next = rows.join("\n");
  return edit(text, first.start, last.end, next, from === to ? Math.max(first.start, from + next.length - (last.end - first.start)) : first.start, first.start + next.length);
}
