import { text } from "./validation.js";

export const SUMMARY_LIMIT = 4000;

/**
 * A summary as it is stored: one newline style, no trailing blanks, no runs of empty lines.
 * Shells and here-strings differ in what they append, and the text is shown line for line.
 */
export function tidySummary(value: string): string {
  return value.replace(/\r\n?/g, "\n").split("\n").map(line => line.replace(/[ \t]+$/, "")).join("\n")
    .replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
}

/** A summary accepted for storage. Anything but text fails here exactly as it did before. */
export function summaryText(value: unknown): string {
  return text(typeof value === "string" ? tidySummary(value) : value, "summary", SUMMARY_LIMIT, true);
}

export interface SummaryItem { label: string | null; text: string; depth: 0 | 1 }
export type SummaryBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: SummaryItem[] };

const BULLET = /^([ \t]*)(?:[-*•]|(\d+)[.)])[ \t]+(\S.*)$/;
// A short heading before a colon: "검증: …", "완료(12-09 22시): …". A clock time or a URL never matches,
// because the colon must be followed by a space and the heading holds no colon of its own.
const LABEL = /^([\p{L}\p{N}][\p{L}\p{N} ·/()_.+-]{0,19})[:：][ \t]+(?=\S)/u;

function item(body: string, depth: 0 | 1 = 0): SummaryItem {
  const label = LABEL.exec(body);
  return label ? { label: label[1]!.trimEnd(), text: body.slice(label[0].length), depth } : { label: null, text: body, depth };
}

/**
 * A record written before summaries had a shape: one long line of "라벨: 내용." sentences.
 * Each sentence that opens with a label starts an item and the sentences after it stay with it,
 * so the reader sees the list the writer had in mind. A line without such labels is left alone.
 */
function fromOneLine(line: string): SummaryBlock[] | null {
  if (Array.from(line).length < 80) return null;
  const lead: string[] = [];
  const items: SummaryItem[] = [];
  for (const sentence of line.split(/(?<=[.!?。])[ \t]+/)) {
    if (LABEL.test(sentence)) items.push(item(sentence));
    else if (items.length) items[items.length - 1]!.text += ` ${sentence}`;
    else lead.push(sentence);
  }
  if (items.length < 2 && !(items.length === 1 && lead.length)) return null;
  return [...(lead.length ? [{ kind: "paragraph" as const, text: lead.join(" ") }] : []), { kind: "list", ordered: false, items }];
}

/**
 * The summary as the blocks a reader sees: paragraphs, and lists whose items may open with a label.
 * It only reads the text. Nothing is interpreted as markup, so any text is safe to pass.
 */
export function summaryBlocks(value: string): SummaryBlock[] {
  const source = tidySummary(value);
  if (!source.includes("\n")) return fromOneLine(source) ?? (source ? [{ kind: "paragraph", text: source }] : []);
  const blocks: SummaryBlock[] = [];
  let lines: string[] = [];
  let list: Extract<SummaryBlock, { kind: "list" }> | null = null;
  const closeParagraph = () => {
    if (!lines.length) return;
    // Lines that each open with a label are a list the writer did not mark.
    if (lines.length > 1 && lines.every(line => LABEL.test(line))) blocks.push({ kind: "list", ordered: false, items: lines.map(line => item(line)) });
    else blocks.push({ kind: "paragraph", text: lines.join("\n") });
    lines = [];
  };
  for (const line of source.split("\n")) {
    const bullet = BULLET.exec(line);
    if (bullet) {
      closeParagraph();
      const ordered = bullet[2] !== undefined;
      const depth = list && bullet[1]!.replace(/\t/g, "  ").length >= 2 ? 1 : 0;
      if (!list || (depth === 0 && list.ordered !== ordered)) { list = { kind: "list", ordered, items: [] }; blocks.push(list); }
      list.items.push(item(bullet[3]!, depth));
    } else if (!line) {
      closeParagraph();
      list = null;
    } else if (list && /^[ \t]/.test(line)) {
      list.items[list.items.length - 1]!.text += ` ${line.trim()}`;
    } else {
      list = null;
      lines.push(line.trim());
    }
  }
  closeParagraph();
  return blocks;
}

const itemText = (entry: SummaryItem) => entry.label ? `${entry.label}: ${entry.text}` : entry.text;

/** The whole summary on one line, for a list row or a table cell: paragraphs and items joined by a middle dot. */
export function summaryLine(value: string): string {
  return summaryBlocks(value)
    .flatMap(block => block.kind === "paragraph" ? [block.text.replace(/\s+/g, " ")] : block.items.map(itemText))
    .join(" · ");
}

/** The summary as plain lines for a terminal: `indent` is the item's depth, `hang` the width of its marker for wrapped rows. */
export function summaryLines(value: string): { text: string; indent: number; hang: number }[] {
  const lines: { text: string; indent: number; hang: number }[] = [];
  for (const [index, block] of summaryBlocks(value).entries()) {
    if (index) lines.push({ text: "", indent: 0, hang: 0 });
    if (block.kind === "paragraph") for (const text of block.text.split("\n")) lines.push({ text, indent: 0, hang: 0 });
    else for (const [order, entry] of block.items.entries()) {
      const marker = block.ordered ? `${order + 1}. ` : "- ";
      lines.push({ text: marker + itemText(entry), indent: entry.depth * 2, hang: marker.length });
    }
  }
  return lines;
}

/**
 * What to tell the writer about the shape of a summary just stored. The record is kept as written;
 * these are notes for the next one, so an agent that never read the guidance still learns the form.
 */
export function summaryAdvice(value: string): string[] {
  const source = tidySummary(value);
  const size = Array.from(source).length;
  const notes: string[] = [];
  if (!source.includes("\n")) {
    if (/\\n(?=\\n|[-*•] |\d+[.)] )/.test(source)) {
      notes.push("요약에 글자 그대로의 \\n이 들어 있습니다. 따옴표 안에서 실제로 줄을 바꾸거나 --summary-file <파일>을 쓰세요.");
    } else if (size > 160) {
      notes.push(`요약이 한 줄 ${size}자입니다. 다음 기록부터 첫 줄에 한두 문장으로 결론을 쓰고, 빈 줄 뒤에 "- 항목: 내용" 개조식으로 나누세요. 여러 줄은 따옴표 안에서 줄을 바꾸거나 --summary-file <파일>로 넘깁니다.`);
    }
  }
  if (size > 900) notes.push(`요약이 ${size}자로 깁니다. 다음 대화에 바로 쓸 사실만 남겨 600자 안팎으로 줄이세요.`);
  return notes;
}
