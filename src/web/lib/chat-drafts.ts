import type { ChatAttachment } from "@relay/core";

/* 보내지 않은 채팅 글. 휴대폰은 다른 앱을 보고 오는 사이 화면을 버리는 일이 잦으므로, 글과 첨부를 이 브라우저에 남겼다가 되살린다.
   여러 창이 같은 열쇠를 쓰므로 이 창에서 만진 채팅만 고쳐 쓴다. 파일은 경로만 남기고 내용은 담지 않는다. */

/** 첨부 없이 트리에서 넣은 경로. 원문에서의 위치만 보관한다. */
export type DroppedPath = { start: number; end: number; kind: "directory" | "file" };
export function validPaths(paths: unknown, length: number): DroppedPath[] {
  return Array.isArray(paths) ? paths.filter((p) => p && (p.kind === "directory" || p.kind === "file") && Number.isInteger(p.start) && Number.isInteger(p.end) && p.start >= 0 && p.end > p.start && p.end <= length) : [];
}
export interface ChatDraft { text: string; files: ChatAttachment[]; paths?: DroppedPath[]; /** 글에 적은 `@경로`와 그것이 붙인 파일. */ links: [string, ChatAttachment][] }
type Stored = ChatDraft & { at: number };

export const DRAFTS_KEY = "relay-chat-drafts-v1";
const SAVE_DELAY = 400;
/** 이만큼 손대지 않은 글은 되살리지 않는다. */
const KEEP_MS = 30 * 24 * 60 * 60_000;
const KEEP = 60;

const isFile = (value: unknown): value is ChatAttachment => {
  const file = value as Partial<ChatAttachment> | null;
  return Boolean(file && typeof file === "object" && typeof file.kind === "string" && typeof file.name === "string");
};
/** 저장한 글을 읽는다. 알 수 없는 꼴과 오래된 것은 버린다. */
export function parseDrafts(raw: string | null, now = Date.now()): Map<string, Stored> {
  try {
    const value = JSON.parse(raw ?? "{}") as Record<string, Partial<Stored>>;
    return new Map(Object.entries(value).flatMap(([key, item]) => {
      if (!item || typeof item.at !== "number" || now - item.at > KEEP_MS) return [];
      const text = typeof item.text === "string" ? item.text : "", files = Array.isArray(item.files) ? item.files.filter(isFile) : [];
      const links = Array.isArray(item.links) ? item.links.filter((link): link is [string, ChatAttachment] => Array.isArray(link) && typeof link[0] === "string" && isFile(link[1])) : [];
      const paths = validPaths(item.paths, text.length);
      return text || files.length ? [[key, { text, files, links, ...(paths.length ? { paths } : {}), at: item.at }] as const] : [];
    }));
  } catch { return new Map(); }
}
const stored = () => { try { return parseDrafts(localStorage.getItem(DRAFTS_KEY)); } catch { return new Map<string, Stored>(); } };

/** 시작할 때 되살릴 글. */
export const readDrafts = () => [...stored()];

const touched = new Map<string, () => ChatDraft>();
let timer: ReturnType<typeof setTimeout> | undefined;
/** 만진 채팅만 남긴다. 보냈거나 다 지운 글은 저장에서도 뺀다. */
export function saveDrafts() {
  clearTimeout(timer);
  if (!touched.size) return;
  const all = stored(), at = Date.now();
  for (const [key, make] of touched) {
    const draft = make();
    all.delete(key);
    if (draft.text || draft.files.length) all.set(key, { ...draft, at });
  }
  touched.clear();
  try {
    if (all.size) localStorage.setItem(DRAFTS_KEY, JSON.stringify(Object.fromEntries([...all].slice(-KEEP))));
    else localStorage.removeItem(DRAFTS_KEY);
  } catch { /* 남기지 못해도 이 화면에서는 계속 쓴다. */ }
}
/** 이 채팅의 글이 바뀌었다. 잠깐 모았다가 남긴다. */
export function touchDraft(key: string, make: () => ChatDraft) {
  touched.set(key, make);
  clearTimeout(timer);
  timer = setTimeout(saveDrafts, SAVE_DELAY);
}
/** 로그아웃처럼 이 브라우저에서 지울 때. 모아 둔 것도 쓰지 않는다. */
export function dropDrafts() { clearTimeout(timer); touched.clear(); try { localStorage.removeItem(DRAFTS_KEY); } catch { /* 지울 것이 없다. */ } }

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", saveDrafts);
  document.addEventListener("visibilitychange", () => { if (document.hidden) saveDrafts(); });
}
