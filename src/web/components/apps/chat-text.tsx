import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, Copy, File, Folder } from "lucide-react";
import { chatCommandName, chatCommandTokens, chatMentionTokens } from "@relay/core";
import { Button } from "../ui/button";
import { useChat, type ChatAttachment } from "../../lib/chat";
import type { DroppedPath } from "../../lib/chat-drafts";
import { barePath } from "../../lib/files";
import { commandsKey, useChatCommands, type CommandOwner } from "../../lib/chat-commands";
import { chatFormatted, chatLines, chatSpans, type ChatLine } from "../../lib/chat-format";
import { useNativeBots } from "../../lib/native-bots";
import { useMessageMenu } from "./chat-link-menu";

/* 사람이 쓴 말을 그린다. 입력창과 같은 규칙(lib/chat-format.ts)으로 서식을 읽고, 봇이 알아듣는 `/스킬`과 `@파일`을 표시한다. */

export type PathToken = DroppedPath & { path: string };
export type TextToken = { start: number; end: number; kind: "command" } | PathToken;
export const pathName = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/** 글 가운데 봇이 알아듣는 `/스킬`과 붙인 파일을 가리키는 `@경로`의 자리. */
export function tokensOf(text: string, attachments: readonly ChatAttachment[], known: (name: string) => boolean, paths: readonly DroppedPath[] = []): TextToken[] {
  const commands = chatCommandTokens(text).flatMap(({ start, value }) => {
    const name = chatCommandName(value, known);
    return name ? [{ start, end: start + 1 + name.length, kind: "command" as const }] : [];
  });
  const files = paths.map((p) => ({ ...p, path: text.slice(p.start, p.end) }));
  for (const { start, end, value } of chatMentionTokens(text)) {
    const at = value.replaceAll("\\", "/").replace(/\/+$/, "");
    const item = attachments.find((entry) => {
      if (!entry.path || (entry.kind !== "file" && entry.kind !== "directory")) return false;
      const path = barePath(entry.path).replaceAll("\\", "/").replace(/\/+$/, "");
      return path === at || path.endsWith("/" + at);
    });
    if (item?.path && (item.kind === "file" || item.kind === "directory")) files.push({ start, end, kind: item.kind, path: barePath(item.path) });
  }
  return [...commands, ...files].sort((a, b) => a.start - b.start);
}

type Piece = { start: number; end: number; inner?: [number, number]; draw: (children: ReactNode, key: number) => ReactNode };

/** from부터 to까지를 그린다. 서식과 토막은 서로 품거나 떨어져 있다(걸친 것은 안쪽만 그린다). */
function drawn(text: string, from: number, to: number, pieces: readonly Piece[]): ReactNode[] {
  const out: ReactNode[] = [];
  let at = from;
  pieces.forEach((piece, index) => {
    if (piece.start < at || piece.end > to) return;
    if (piece.start > at) out.push(text.slice(at, piece.start));
    const [start, end] = piece.inner ?? [piece.start, piece.end];
    out.push(piece.draw(drawn(text, start, end, pieces.slice(index + 1)), piece.start));
    at = piece.end;
  });
  if (at < to) out.push(text.slice(at, to));
  return out;
}

const TAGS = { code: "code", bold: "strong", italic: "em", strike: "s" } as const;
function tokenPiece(token: TextToken): Piece {
  const { start, end, kind } = token;
  if (token.kind === "command") return { start, end, draw: (children, key) => <mark key={key} className="chat-token" data-kind={kind}>{children}</mark> };
  const Icon = kind === "directory" ? Folder : File;
  return { start, end, draw: (_, key) => <mark key={key} className="chat-token chat-path" data-kind={kind} data-tooltip={token.path}><Icon aria-hidden="true" /><span>{pathName(token.path)}</span></mark> };
}

/** 한 줄의 글. */
function inline(text: string, line: Pick<ChatLine, "start" | "end" | "body">, tokens: readonly TextToken[]): ReactNode {
  const spans = chatSpans(text, line.body, line.end).map(({ kind, start, end, mark }): Piece => { const Tag = TAGS[kind]; return { start, end, inner: [start + mark, end - mark], draw: (children, key) => <Tag key={key}>{children}</Tag> }; });
  const pieces = [...spans, ...tokens.filter((token) => token.start >= line.body && token.end <= line.end).map(tokenPiece)].sort((a, b) => a.start - b.start || b.end - a.end);
  return drawn(text, line.body, line.end, pieces);
}

export function CopyMessage({ text, kind = "reply" }: { text: string; kind?: "reply" | "sent" | "code" }) {
  const code = kind === "code";
  const label = code ? "코드 복사" : kind === "sent" ? "보낸 말 복사" : "답 복사";
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); }
    catch { useChat.getState().say("클립보드에 복사하지 못했습니다."); }
  };
  return <Button type="button" variant="ghost" size={code ? "icon-sm" : "icon-xs"} className={code ? "chat-code-copy" : "chat-copy"} aria-label={copied ? "복사했습니다" : label} title={copied ? "복사했습니다" : kind === "reply" ? "답 복사(Markdown 원문)" : label} onClick={() => void copy()}>
    {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
  </Button>;
}

/** 서식을 입힌 글. 서식이 없으면 줄바꿈까지 글 그대로다. */
export function ChatText({ text, tokens }: { text: string; tokens: readonly TextToken[] }) {
  const lines = useMemo(() => chatLines(text), [text]);
  if (!chatFormatted(text, lines)) return <>{drawn(text, 0, text.length, tokens.map(tokenPiece))}</>;
  const blocks: ReactNode[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.kind === "fence") {
      let last = index + 1;
      while (last < lines.length && lines[last]!.kind === "code") last += 1;
      const body = lines.slice(index + 1, last);
      const code = body.length ? text.slice(body[0]!.start, body[body.length - 1]!.end) : "";
      blocks.push(<div key={line.start} className="chat-code-block">
        <pre className="chat-code"><code tabIndex={0}>{code}</code></pre>
        <CopyMessage text={code} kind="code" />
      </div>);
      index = lines[last]?.closes ? last : last - 1;
      continue;
    }
    if (line.kind === "quote") {
      let last = index;
      while (lines[last + 1]?.kind === "quote") last += 1;
      blocks.push(<blockquote key={line.start} className="chat-quote">{lines.slice(index, last + 1).map((item) => <div key={item.start}>{item.body < item.end ? inline(text, item, tokens) : <br />}</div>)}</blockquote>);
      index = last;
      continue;
    }
    if (line.kind === "rule") { blocks.push(<hr key={line.start} className="chat-rule" />); continue; }
    const listed = line.kind === "bullet" || line.kind === "number";
    blocks.push(<div key={line.start} className="chat-line" data-kind={line.kind} {...(listed ? { style: { "--depth": line.depth } as React.CSSProperties } : {})} {...(line.checked === undefined ? {} : { "data-checked": String(line.checked) })}>
      {listed && <span className="chat-line-mark">{line.checked === undefined ? line.kind === "number" ? line.marker : "•" : <i role="img" aria-label={line.checked ? "끝난 일" : "할 일"} />}</span>}
      {line.body < line.end ? <span className="chat-line-body">{inline(text, line, tokens)}</span> : <br />}
    </div>);
  }
  return <div className="chat-text">{blocks}</div>;
}

const NO_COMMANDS: never[] = [];
/** 그 봇이 아는 스킬·명령의 이름인지. 목록을 아직 읽지 않았으면 모른다고 본다. */
export function useKnown(bot: CommandOwner | undefined) {
  const key = bot ? commandsKey(bot) : null;
  const items = useChatCommands((state) => (key ? state.lists[key]?.items : undefined)) ?? NO_COMMANDS;
  return useMemo(() => { const names = new Set(items.flatMap((item) => (item.off ? [] : [item.name, ...(item.aliases ?? [])]))); return (name: string) => names.has(name); }, [items]);
}

/** 이만큼을 넘는 말(블루프린트 전달 지시문 등)은 접어 두고 누르면 펼친다. */
const LONG_TEXT = 900;
const LONG_LINES = 16;

export function UserBubble({ text, attachments, relayBotId, paths, deviceId }: { text: string; attachments: readonly ChatAttachment[]; relayBotId: string | null; paths?: DroppedPath[]; deviceId?: string }) {
  const long = text.length > LONG_TEXT || text.split("\n").length > LONG_LINES;
  const context = useMessageMenu(text, deviceId);
  const [open, setOpen] = useState(false);
  const known = useKnown(useNativeBots((state) => (relayBotId ? state.items.find((item) => item.id === relayBotId) : undefined)));
  const body = useMemo(() => <ChatText text={text} tokens={tokensOf(text, attachments, known, paths)} />, [text, attachments, known, paths]);
  return <>
    <div className={long ? "chat-bubble chat-bubble-long" : "chat-bubble"} data-open={open || undefined} onContextMenu={(event) => context.openAt(event, event.currentTarget)}>
      {long ? <>
        <div className="chat-bubble-text">{body}</div>
        <button type="button" className="chat-bubble-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "접기" : "모두 보기"}<ChevronDown aria-hidden="true" /></button>
      </> : body}
    </div>
    {context.menu}
  </>;
}
