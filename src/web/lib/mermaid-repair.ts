/* mermaid가 못 읽는 원문에서 흔한 실수만 바로잡는다. 봇이 쓴 다이어그램은 이름표에 괄호·빗금·따옴표를 그냥 적는 일이 많은데,
   mermaid는 그런 이름표를 따옴표로 감싸야 읽는다. 그대로 그리지 못했을 때만 부르며, 저장된 원문은 바꾸지 않는다. */

/** 흐름도의 도형. 긴 것부터 맞춰 본다. */
const SHAPES = [["(((", ")))"], ["([", "])"], ["[[", "]]"], ["[(", ")]"], ["((", "))"], ["{{", "}}"], ["[", "]"], ["(", ")"], ["{", "}"]] as const;
/** 도형이 닫힌 뒤에 올 수 있는 것: 줄 끝, 화살표, `&`, `;`, `:::class`, 주석. 이름표 안의 괄호를 닫는 괄호로 보지 않게 한다. */
const AFTER_SHAPE = /^\s*(?:$|[-=<~&;]|:::|%%|[ox]-)/;
const NODE = /^[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*/u;
/** 화살표 위의 글(`-- 글 -->`). */
const EDGE_TEXT = /^(--|==|-\.)(\s+)([^\s"|>-][^"|>]*?)(\s+)(--+[>ox]|---+|==+[>ox]|===+|\.+-[>ox]?)/;
/** 글이 없는 화살표. 통째로 넘겨 뒤쪽 `--`를 글의 시작으로 보지 않게 한다. */
const ARROW = /^(?:--+|==+|-\.+-|~~~)>?/;
/** 이름표가 없는 줄(색·링크 따위). */
const PLAIN_LINE = /^\s*(?:%%|style\s|classDef\s|class\s|linkStyle\s|click\s|accTitle|accDescr)/;

/** 글을 따옴표로 감싼다. 이미 바르게 감쌌으면 그대로 둔다. */
function quoted(label: string) {
  const text = label.trim();
  if (/^"[^"]*"$/.test(text)) return label;
  return `"${text.replace(/^"([\s\S]*)"$/, "$1").replaceAll('"', "#quot;")}"`;
}

function flowLine(line: string): string {
  if (PLAIN_LINE.test(line)) return line;
  const group = /^(\s*subgraph\s+)(?:([\p{L}\p{N}_-]+)\s*\[(.*)\]|([^"[\]]*[^\p{L}\p{N}_\s"[\]-][^"[\]]*?))\s*$/u.exec(line);
  if (group) return group[2] ? `${group[1]}${group[2]}[${quoted(group[3]!)}]` : `${group[1]}${quoted(group[4]!)}`;
  let out = "";
  let at = 0;
  while (at < line.length) {
    const rest = line.slice(at);
    if (rest[0] === "|") {
      const end = line.indexOf("|", at + 1);
      if (end > 0) { out += `|${quoted(line.slice(at + 1, end))}|`; at = end + 1; continue; }
    }
    const edge = EDGE_TEXT.exec(rest);
    if (edge) { out += `${edge[1]}${edge[2]}${quoted(edge[3]!)}${edge[4]}${edge[5]}`; at += edge[0].length; continue; }
    const arrow = ARROW.exec(rest)?.[0];
    if (arrow) { out += arrow; at += arrow.length; continue; }
    const id = NODE.exec(rest)?.[0];
    if (!id) { out += rest[0]; at += 1; continue; }
    out += id;
    at += id.length;
    for (const [open, close] of SHAPES) {
      if (!line.startsWith(open, at)) continue;
      const from = at + open.length;
      let end = line.indexOf(close, from);
      while (end >= 0 && !AFTER_SHAPE.test(line.slice(end + close.length))) end = line.indexOf(close, end + 1);
      if (end < 0) continue;
      const label = line.slice(from, end);
      // `[/…/]`·`[\…\]`는 이름표가 아니라 기운 네모다.
      const slanted = open === "[" && /^[/\\].*[/\\]$/.test(label);
      out += `${open}${slanted ? label : quoted(label)}${close}`;
      at = end + close.length;
      break;
    }
  }
  return out;
}

/** 바로잡은 원문. 고칠 것이 없으면 null. */
export function repairDiagram(code: string): string | null {
  const kind = /^\s*(?:%%[^\n]*\n\s*|---\n[\s\S]*?\n---\s*)*([A-Za-z]+)/.exec(code)?.[1]?.toLowerCase();
  let fixed = code;
  if (kind === "flowchart" || kind === "graph") {
    // `end`는 묶음을 닫는 말이라 이름으로 쓸 수 없다.
    fixed = code.split("\n").map((line) => flowLine(line.replace(/([->|]\s*)end\b/g, "$1End").replace(/^(\s*)end(?=[[({])/, "$1End"))).join("\n");
  } else if (kind === "sequencediagram") {
    // 말 속의 `;`은 줄바꿈으로 읽힌다.
    fixed = code.split("\n").map((line) => line.replace(/^([^:]*:)(.*)$/, (_all, head: string, text: string) => head + text.replace(/(?<!#\w+);/g, "#59;"))).join("\n");
  } else if (kind === "erdiagram") {
    // 열쇠는 쉼표로 나눈다(`PK_FK`·`PK/FK` → `PK, FK`).
    fixed = code.replace(/\b(PK|FK|UK)[_/](PK|FK|UK)\b/g, "$1, $2");
  }
  return fixed === code ? null : fixed;
}
