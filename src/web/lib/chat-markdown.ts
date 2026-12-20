/* 봇의 답(Markdown)에 든 이 PC의 절대 경로를 화면이 읽을 수 있는 주소로 바꾼다.
   봇은 만든 그림과 파일을 `![결과](C:\작업\out.png)`처럼 경로로 알려 준다. 그대로는 브라우저가 읽지 못하므로
   파일 내용 API(`/api/v1/files/content?path=…`)의 주소로 바꾸고, 링크는 누르면 뷰어 창으로 연다. */

import { noteId } from "@relay/core";

const CONTENT_PATH = "/api/v1/files/content";

/** 브라우저가 절대 주소로 바꾸기 전의 마크다운 목적지만 받는다. 제목·부분 ID 조회는 하지 않는다. */
export function memoLinkOf(url: string) {
  const match = /^relay\/(memo|folder)\/(.*)$/.exec(url);
  if (!match) return null;
  try {
    const kind = match[1] === "memo" ? "note" as const : "folder" as const;
    return { kind, id: noteId(match[2], "id") };
  } catch { return null; }
}

/** 잘못된 내부 주소도 절대 경로나 외부 주소로 다시 해석하지 않는다. */
export const reservedMemoLink = (url: string) => /^\/*relay\/(?:memo|folder)(?:[/?#]|$)/i.test(url);

/** Markdown 주소 자리에 그대로 넣을 수 있게 괄호까지 바꾼다. */
const encode = (value: string) => encodeURIComponent(value).replace(/\(/g, "%28").replace(/\)/g, "%29");

/** 파일 내용 주소. */
export const localFileUrl = (filePath: string) => `${CONTENT_PATH}?path=${encode(filePath)}`;

/** 이 PC의 절대 경로이면 그 경로를, 아니면 null을 돌려준다(`C:\…`, `C:/…`, `\\서버\…`, `/home/…`, `file:///…`). */
export function localPathOf(target: string): string | null {
  let value = target.trim();
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1).trim();
  if (!value) return null;
  if (/^file:\/\//i.test(value)) {
    value = value.replace(/^file:\/\/(?:localhost)?/i, "");
    try { value = decodeURIComponent(value); } catch { return null; }
    if (/^\/[a-z]:[\\/]/i.test(value)) value = value.slice(1);
  } else if (/%[0-9a-f]{2}/i.test(value) && !/\s/.test(value)) {
    try { value = decodeURIComponent(value); } catch { /* 글자 그대로 쓴 % */ }
  }
  if (/^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\]/.test(value)) return value;
  if (value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/api/") && !reservedMemoLink(value)) return value;
  return null;
}

/** 파일 내용 주소이면 그 파일의 경로를 돌려준다(링크를 눌렀을 때 뷰어로 열 파일). */
export function localPathOfUrl(url: string): string | null {
  if (!url.startsWith(`${CONTENT_PATH}?`)) return localPathOf(url);
  try { return new URLSearchParams(url.slice(CONTENT_PATH.length + 1)).get("path"); } catch { return null; }
}

// 주소 자리는 한 겹의 괄호까지 받는다(`C:\Program Files (x86)\…`).
const TARGET = String.raw`(<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+?)`;
const TITLE = String.raw`(\s+"[^"\n]*"|\s+'[^'\n]*')?`;
const IMAGE = new RegExp(String.raw`!\[([^\]\n]*)\]\(\s*${TARGET}${TITLE}\s*\)`, "g");
const LINK = new RegExp(String.raw`(?<!!)\[([^\]\n]+)\]\(\s*${TARGET}${TITLE}\s*\)`, "g");
const HTML_IMAGE = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])(.*?)\2/gi;

function rewrite(part: string, deviceId?: string): string {
  const imageUrl = (file: string) => localFileUrl(file) + (deviceId ? `&device=${encode(deviceId)}` : "");
  const swap = (bang: string) => (whole: string, label: string, target: string, title?: string) => {
    const filePath = localPathOf(target);
    return filePath ? `${bang}[${label}](${bang ? imageUrl(filePath) : localFileUrl(filePath)}${title ?? ""})` : whole;
  };
  return part
    .replace(IMAGE, swap("!"))
    .replace(LINK, swap(""))
    .replace(HTML_IMAGE, (whole, head: string, quote: string, source: string) => {
      const filePath = localPathOf(source);
      return filePath ? `${head}${quote}${imageUrl(filePath)}${quote}` : whole;
    });
}

/** 답의 Markdown에서 이 PC 절대 경로의 그림·링크를 파일 내용 주소로 바꾼다. 코드 블록과 `코드` 안은 건드리지 않는다. */
export function resolveLocalPaths(markdown: string, deviceId?: string): string {
  if (!/[\\/]/.test(markdown)) return markdown;
  let fence: string | null = null;
  return markdown.split("\n").map((line) => {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
      return line;
    }
    if (mark) { fence = mark; return line; }
    if (!line.includes("](") && !/<img\b/i.test(line)) return line;
    // 홀수 번째 조각이 `코드`다.
    return line.split(/(`+[^`]*`+)/).map((part, index) => (index % 2 ? part : rewrite(part, deviceId))).join("");
  }).join("\n");
}
