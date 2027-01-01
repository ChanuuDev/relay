import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AtSign, ChevronRight, CornerDownLeft, FolderOpen, Plug, Slash, Sparkles, SquareTerminal, type LucideIcon } from "lucide-react";
import type { ChatCommand, ChatCommandKind, ChatFileHit, ChatTrigger } from "@relay/core";
import { COMMAND_LABELS, commandSections, matchRange, recentCommands } from "../../lib/chat-complete";
import { commandsKey, findFiles, useChatCommands, type FileResult } from "../../lib/chat-commands";
import { fileType } from "../../lib/files";
import { canConfigureBots, type NativeBotView } from "../../lib/native-bots";
import { touchScreen } from "../../lib/touch";

/*
 * 입력창의 `/`·`@` 팝오버: 입력창과 같은 폭으로 그 위에 뜬다. `/`는 봇이 쓸 수 있는 스킬·MCP 서버·명령을,
 * `@`는 작업 폴더의 파일과 폴더를 보인다. 초점은 늘 입력 칸에 있고, 화살표와 Enter는 입력 칸이 받아 여기로 넘긴다.
 */

export type CompletePick =
  | { kind: "command"; item: ChatCommand }
  /** into면 폴더 안으로 들어간다(붙이지 않는다). */
  | { kind: "file"; hit: ChatFileHit; into: boolean };
export type CompleteHandle = {
  /** 입력 칸이 받은 글쇠를 넘긴다. 여기서 썼으면 true다. */
  onKey(event: globalThis.KeyboardEvent): boolean;
};

const KIND_ICONS: Record<ChatCommandKind, LucideIcon> = { skill: Sparkles, mcp: Plug, command: SquareTerminal };
const FILTERS = [null, "skill", "mcp", "command"] as const;
const FILE_WAIT_MS = 110;
/** 팝오버가 차지할 수 있는 가장 큰 높이와, 자리가 없어도 지키는 높이. */
const TALL = 388;
const SHORT = 148;

type Row = { id: string; pick: CompletePick; section?: string; icon: ReactNode; name: ReactNode; detail: string; tag?: string; off?: boolean; folder?: boolean; here?: boolean };

/** 친 글자와 맞은 부분을 도드라지게 쓴다. */
function Matched({ text, query, lead = "" }: { text: string; query: string; lead?: string }) {
  const range = matchRange(text, query);
  return <>{lead && <i>{lead}</i>}{range ? <>{text.slice(0, range[0])}<mark>{text.slice(range[0], range[1])}</mark>{text.slice(range[1])}</> : text}</>;
}

/** 입력창 위에 남은 자리만큼의 높이. 대화 자리 밖으로 넘치지 않는다. */
function useRoom(element: React.RefObject<HTMLElement | null>): number {
  const [room, setRoom] = useState(TALL);
  useLayoutEffect(() => {
    const input = element.current?.parentElement;
    const pane = input?.closest(".chat-main");
    if (!input || !pane) return;
    const measure = () => {
      const space = input.getBoundingClientRect().top - pane.getBoundingClientRect().top - 20;
      // 자리가 넉넉하면 대화 머리를 가리지 않는다.
      setRoom(Math.round(Math.min(TALL, Math.max(SHORT, space > 320 ? space - 48 : space))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(input);
    return () => observer.disconnect();
  }, [element]);
  return room;
}

function commandRows(items: readonly ChatCommand[], bot: NativeBotView, query: string, filter: ChatCommandKind | null): Row[] {
  return commandSections(items, query, filter, recentCommands(bot.engine)).flatMap((section) => section.items.map((item, index): Row => {
    const Icon = KIND_ICONS[item.kind];
    return {
      id: `${section.id}:${item.name}`, pick: { kind: "command", item }, ...(index === 0 && section.title ? { section: section.title } : {}),
      icon: <span className="chat-complete-icon" data-kind={item.kind}><Icon aria-hidden="true" /></span>,
      name: <><Matched lead="/" text={item.name} query={query} />{item.hint && <small>{item.hint}</small>}</>, detail: item.description, ...(item.origin ? { tag: item.origin } : {}), ...(item.off ? { off: true } : {}),
    };
  }));
}

function fileRows(result: FileResult, query: string): Row[] {
  const needle = query.slice(query.lastIndexOf("/") + 1);
  const row = (hit: ChatFileHit, id: string, spot = false): Row => {
    const type = fileType({ name: hit.name, kind: hit.kind });
    const folder = hit.kind === "directory";
    const Icon = type.icon;
    const at = hit.at.replace(/\/+$/, "");
    const parent = spot ? "" : at.slice(0, Math.max(0, at.lastIndexOf("/")));
    return { id: `${id}:${hit.path}`, pick: { kind: "file", hit, into: spot }, folder, icon: <span className="chat-complete-icon" data-tone={type.tone}><Icon aria-hidden="true" /></span>, name: <Matched text={hit.name} query={needle} />, detail: parent };
  };
  const { inside } = result;
  const rows: Row[] = [];
  if (inside && query.endsWith("/")) rows.push({ id: `here:${inside.path}`, pick: { kind: "file", hit: inside, into: false }, here: true, section: inside.at, icon: <span className="chat-complete-icon" data-tone="folder"><FolderOpen aria-hidden="true" /></span>, name: "이 폴더 붙이기", detail: inside.path });
  const list = result.items.map((hit) => row(hit, "file"));
  // 폴더 안을 볼 때는 모두 그 폴더의 것이라 어디에 있는지를 적지 않는다.
  if (inside) for (const item of list) item.detail = "";
  if (list[0] && !query && result.spots.length) list[0].section = "작업 폴더";
  const spots = result.spots.map((hit) => row(hit, "spot", true));
  if (spots[0]) spots[0].section = "이 PC";
  return [...rows, ...list, ...spots];
}

/** 파일을 찾는다. 새로 찾는 동안에는 앞서 찾은 것을 그대로 보인다. */
function useFiles(botId: string | null, query: string | null): { result: FileResult | null; query: string; error: string | null } {
  const [state, setState] = useState<{ result: FileResult | null; query: string; error: string | null }>({ result: null, query: "", error: null });
  useEffect(() => {
    if (query === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      findFiles(botId, query, controller.signal)
        .then((result) => { if (!controller.signal.aborted) setState({ result, query, error: null }); })
        .catch((error: unknown) => { if (!controller.signal.aborted) setState({ result: null, query, error: error instanceof Error ? error.message : "파일을 찾지 못했습니다." }); });
    }, query ? FILE_WAIT_MS : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [botId, query]);
  return state;
}

export const ChatComplete = forwardRef<CompleteHandle, {
  trigger: ChatTrigger;
  /** 이 채팅의 Relay 봇. 다른 봇이면 없다(`@`로 이 PC의 파일만 고른다). */
  bot?: NativeBotView;
  /** 이름을 다 쳤을 때의 Enter. 고르지 않고 바로 보낸다. */
  typed(): boolean;
  initialFilter?: ChatCommandKind | null;
  listId: string;
  onActive(id: string | null): void;
  onPick(pick: CompletePick): void;
  onClose(): void;
}>(function ChatComplete({ trigger, bot, typed, listId, onActive, onPick, onClose, initialFilter }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const room = useRoom(box);
  const rowId = useId();
  const command = trigger.kind === "command";
  const [filter, setFilter] = useState<ChatCommandKind | null>(initialFilter ?? null);
  const [at, setAt] = useState(0);
  const { query } = trigger;

  const listKey = bot ? commandsKey(bot) : null;
  const held = useChatCommands((state) => (listKey && command ? state.lists[listKey] : undefined));
  useEffect(() => { if (bot && command) void useChatCommands.getState().load(bot); }, [listKey, command]);
  const items = useMemo(() => (held?.items ?? []).filter((item) => canConfigureBots || !item.off), [held]);
  const files = useFiles(bot?.id ?? null, command ? null : query);

  const kinds = useMemo(() => FILTERS.map((kind) => ({ kind, count: kind ? items.filter((item) => item.kind === kind).length : items.length })).filter(({ kind, count }) => !kind || count > 0), [items]);
  const shownFilter = kinds.some(({ kind }) => kind === filter) ? filter : null;
  const rows = useMemo(() => (command ? (bot ? commandRows(items, bot, query, shownFilter) : []) : files.result ? fileRows(files.result, files.query) : []), [command, bot, items, query, shownFilter, files.result, files.query]);
  const loading = command ? !held || (held.loading && !items.length) : !files.result && !files.error;
  const error = command ? (items.length ? null : held?.error ?? null) : files.error;

  // 친 글자가 바뀌면 맨 위부터 다시 고른다. 이미 맨 위면 두어야 한다. 글자마다 갱신을 남기면 빠르게 칠 때 쌓여 React가 끝없이 도는 것으로 본다(오류 185).
  useEffect(() => { if (at) setAt(0); list.current?.scrollTo({ top: 0 }); }, [query, shownFilter, trigger.kind]);
  const active = rows[Math.min(at, rows.length - 1)];
  const optionId = (row: Row) => `${rowId}-${row.id}`;
  useEffect(() => { onActive(active ? optionId(active) : null); }, [active?.id]);
  useEffect(() => () => onActive(null), []);

  function move(step: number) {
    if (!rows.length) return;
    const next = (Math.min(at, rows.length - 1) + step + rows.length) % rows.length;
    setAt(next);
    // 묶음의 제목까지 보이도록, 맨 위로 돌아오면 끝까지 올린다.
    if (next === 0) list.current?.scrollTo({ top: 0 });
    else document.getElementById(optionId(rows[next]!))?.scrollIntoView({ block: "nearest" });
  }
  const pick = (row: Row) => onPick(row.pick);
  const enter = (row: Row) => { if (row.pick.kind === "file") onPick({ ...row.pick, into: true }); };

  useImperativeHandle(ref, () => ({
    onKey(event) {
      // 한글 조합 중의 글쇠는 글자를 고르는 것이다.
      if (event.isComposing) return false;
      if (event.key === "Escape") { onClose(); return true; }
      if (!rows.length || !active) return false;
      if (event.key === "ArrowDown") { move(1); return true; }
      if (event.key === "ArrowUp") { move(-1); return true; }
      const plain = !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey;
      if (!plain) return false;
      if (active.folder && (event.key === "Tab" || event.key === "ArrowRight")) { enter(active); return true; }
      if (event.key === "Tab") { pick(active); return true; }
      if (event.key === "Enter" && !touchScreen) { if (typed() && active.pick.kind === "command" && (active.pick.item.name === query || active.pick.item.aliases?.includes(query)) && !active.off) return false; pick(active); return true; }
      return false;
    },
  }));

  return <div ref={box} className="chat-complete material-menu" data-kind={trigger.kind} style={{ maxHeight: room }} onMouseDown={(event) => event.preventDefault()}>
    <div className="chat-complete-head">
      {command ? <Slash aria-hidden="true" /> : <AtSign aria-hidden="true" />}
      <strong>{command ? "스킬과 명령" : "파일과 폴더"}</strong>
      {command && kinds.length > 2 && <div className="chat-complete-tabs" role="group" aria-label="종류">
        {kinds.map(({ kind, count }) => <button key={kind ?? "all"} type="button" aria-pressed={shownFilter === kind} tabIndex={-1} onClick={() => setFilter(kind)}>{kind ? COMMAND_LABELS[kind] : "전체"}<span>{count}</span></button>)}
      </div>}
      {!command && bot && <span className="chat-complete-where" data-tooltip={bot.projectPaths.join("\n") || bot.home}>{bot.projectPaths.length === 1 ? bot.projectPaths[0] : bot.projectPaths.length ? `작업 폴더 ${bot.projectPaths.length}곳` : "봇의 집 폴더"}</span>}
    </div>
    <div ref={list} className="chat-complete-list" role="listbox" id={listId} aria-label={command ? "스킬과 명령" : "파일과 폴더"} aria-busy={loading || undefined}>
      {rows.map((row) => [
        row.section ? <div key={`${row.id}:section`} className="chat-complete-section" role="presentation">{row.section}</div> : null,
        <div key={row.id} id={optionId(row)} className="chat-complete-row" role="option" aria-selected={row === active} data-active={row === active || undefined} data-off={row.off || undefined}
          onMouseMove={() => { const index = rows.indexOf(row); if (index !== at) setAt(index); }} onClick={() => pick(row)}>
          {row.icon}
          <span className="chat-complete-text"><span className="chat-complete-name">{row.name}</span>{row.detail && <span className="chat-complete-detail" data-tooltip={row.detail}>{row.detail}</span>}</span>
          {row.off ? <span className="chat-complete-on">켜고 쓰기</span> : row.tag && <span className="chat-complete-tag">{row.tag}</span>}
          {row.folder && row.pick.kind === "file" && !row.pick.into && <button type="button" className="chat-complete-into" tabIndex={-1} aria-label={`${row.pick.hit.name} 안 보기`} data-tooltip="폴더 안 보기 (Tab)"
            onClick={(event) => { event.stopPropagation(); enter(row); }}><ChevronRight aria-hidden="true" /></button>}
          {row.pick.kind === "file" && row.pick.into && <ChevronRight className="chat-complete-go" aria-hidden="true" />}
        </div>,
      ])}
      {loading && !rows.length && <div className="chat-complete-wait" aria-hidden="true">{[58, 74, 44].map((width) => <span key={width}><i /><b style={{ width: `${width}%` }} /></span>)}</div>}
      {!loading && !rows.length && <p className="chat-complete-empty" role={error ? "alert" : "status"}>{error ?? (query ? `「${query}」에 맞는 ${command ? "스킬이나 명령이" : "파일이"} 없습니다.` : command ? "쓸 수 있는 스킬이 없습니다." : "파일이 없습니다.")}</p>}
    </div>
    {!touchScreen && <div className="chat-complete-foot" aria-hidden="true">
      <span><kbd>↑</kbd><kbd>↓</kbd>이동</span><span><kbd><CornerDownLeft /></kbd>{active?.folder && active.pick.kind === "file" && active.pick.into ? "안 보기" : "고르기"}</span>
      {active?.folder && <span><kbd>Tab</kbd>폴더 안으로</span>}<span><kbd>Esc</kbd>닫기</span>
    </div>}
  </div>;
});
