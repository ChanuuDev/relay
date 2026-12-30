import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronLeft, ExternalLink, File, Folder, FolderOpen } from "lucide-react";
import { iconUrl } from "../../lib/dock-pins";
import type { DockSide } from "../../lib/dock-look";
import { appIconOf, pinName } from "./pins";
import { tellApp, usePanel, useTheme } from "./panel";

/* 독바의 폴더를 누르면 아이콘 옆에 펼쳐지는 창(/dock-stack). 무엇이 들었는지는 앱이 알려 주고, 화면은 몇 번째를 눌렀는지만 알린다. */

type Entry = { name: string; kind: "app" | "file" | "folder" | "group"; app?: string };
type Stack = { turn: number; side: DockSide; layout: "grid" | "list"; title: string; group: boolean; back: boolean; anchor: { x: number; y: number }; entries: Entry[]; more: number };
const EDGES = ["n", "s", "w", "e", "nw", "ne", "sw", "se"] as const;

export function DockStackPage() {
  const [stack, setStack] = useState<Stack | null>(null);
  const [icons, setIcons] = useState<Record<number, string>>({});
  /** 새로 펼칠 때마다 바뀌어, 나타나는 움직임을 다시 건다. */
  const [appeared, setAppeared] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const turn = useRef(0);
  const dragId = useRef(0);
  useTheme();
  usePanel((message) => {
    if (message.type === "fold") { setStack(null); return; }
    if (message.type === "icon") { if (message.turn === turn.current && typeof message.png === "string") setIcons((all) => ({ ...all, [message.index as number]: message.png as string })); return; }
    if (message.type !== "stack") return;
    const next = message as unknown as Stack & { appear: boolean };
    turn.current = next.turn;
    setIcons({});
    setStack(next);
    if (next.appear) setAppeared((count) => count + 1);
  });
  useEffect(() => {
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) tellApp({ type: "fold" });
      if ((event.key === "Backspace" || (event.altKey && event.key === "ArrowLeft")) && !(event.target instanceof HTMLInputElement)) tellApp({ type: "back" });
    };
    const noMenu = (event: Event) => event.preventDefault();
    window.addEventListener("keydown", key);
    document.addEventListener("contextmenu", noMenu);
    return () => { window.removeEventListener("keydown", key); document.removeEventListener("contextmenu", noMenu); };
  }, []);
  // 자판으로 바로 옮겨 다닐 수 있게 창에 초점을 둔다. 첫 항목에 두면 쓰지도 않은 초점 테가 보인다.
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, [stack?.turn, appeared]);
  if (!stack) return null;

  /** 화살표로 옆 항목으로 옮긴다. */
  const move = (event: KeyboardEvent<HTMLElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(".stack-item")), at = items.indexOf(document.activeElement as HTMLElement);
    if (!items.length || event.target instanceof HTMLInputElement || event.altKey || !event.key.startsWith("Arrow")) return;
    if (at < 0) { event.preventDefault(); items[0]!.focus(); return; }
    const columns = stack.layout === "list" ? 1 : items.filter((item) => item.offsetTop === items[0]!.offsetTop).length;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key];
    if (!step || (stack.layout === "list" && /Left|Right/.test(event.key))) return;
    event.preventDefault();
    items[Math.max(0, Math.min(items.length - 1, at + step))]?.focus();
  };
  const startResize = (edge: (typeof EDGES)[number]) => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const id = ++dragId.current;
    const startX = event.screenX, startY = event.screenY;
    let raf = 0, moved = false, pending: { dx: number; dy: number } | null = null;
    const send = (dx: number, dy: number, commit: boolean) => {
      tellApp({ type: "resize", edge, drag: id, dx, dy, commit });
    };
    const move = (ev: PointerEvent) => {
      const dx = ev.screenX - startX, dy = ev.screenY - startY;
      if (!moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      moved = true;
      pending = { dx, dy };
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        if (pending) { send(pending.dx, pending.dy, false); pending = null; }
      });
    };
    const end = (ev: PointerEvent) => {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      pending = null;
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
      if (target.hasPointerCapture(ev.pointerId)) target.releasePointerCapture(ev.pointerId);
      if (moved) send(ev.screenX - startX, ev.screenY - startY, true);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  };
  const origin = { left: `0 ${stack.anchor.y}px`, right: `100% ${stack.anchor.y}px`, top: `${stack.anchor.x}px 0`, bottom: `${stack.anchor.x}px 100%` }[stack.side];
  return <>
    <div className="dock-stack" key={appeared} ref={panel} tabIndex={-1} onKeyDown={move} data-side={stack.side} style={{ transformOrigin: origin }} role="dialog" aria-label={stack.title}>
      <header className="stack-head">
        {stack.back && <button type="button" className="stack-tool" aria-label="뒤로" onClick={() => tellApp({ type: "back" })}><ChevronLeft aria-hidden="true" /></button>}
        {stack.group ? <Title key={stack.title} title={stack.title} /> : <h1>{stack.title}</h1>}
        {!stack.group && <button type="button" className="stack-tool" aria-label="탐색기에서 열기" data-tooltip="탐색기에서 열기" onClick={() => tellApp({ type: "explore" })}><ExternalLink aria-hidden="true" /></button>}
      </header>
      {stack.entries.length === 0 ? <div className="stack-empty"><FolderOpen aria-hidden="true" /><p>{stack.group ? <>비어 있습니다.<br />독바의 아이콘이나 파일을 이 폴더 위에 놓아 보세요.</> : "비어 있는 폴더입니다."}</p></div>
        : <div className="stack-items" data-layout={stack.layout}>
          {stack.entries.map((entry, index) => {
            const name = entry.app ? pinName({ id: "", kind: "app", app: entry.app }) : entry.name, icon = icons[index];
            const url = entry.app ? appIconOf(entry.app) : icon ? iconUrl(icon) : null;
            return <button type="button" key={index} className="stack-item" data-tooltip={name} onClick={() => tellApp({ type: "open", index })}
              onContextMenu={(event) => { event.preventDefault(); tellApp({ type: "menu", index }); }}>
              <span className="stack-icon">{url ? <img src={url} alt="" draggable={false} /> : entry.kind === "group" ? <FolderOpen aria-hidden="true" /> : entry.kind === "folder" ? <Folder aria-hidden="true" /> : <File aria-hidden="true" />}</span>
              <span className="stack-name">{name}</span>
            </button>;
          })}
          {stack.more > 0 && <button type="button" className="stack-more" onClick={() => tellApp({ type: "explore" })}>{stack.more}개 더 있음 · 탐색기에서 보기</button>}
        </div>}
    </div>
    {EDGES.map((edge) => <div key={edge} className="stack-resize" data-edge={edge} aria-hidden="true"
      onPointerDown={startResize(edge)} onDoubleClick={() => tellApp({ type: "resize", reset: true })} />)}
  </>;
}

/** 폴더 이름. 눌러서 바로 고친다. */
function Title({ title }: { title: string }) {
  const [draft, setDraft] = useState(title);
  const cancelled = useRef(false);
  const save = () => {
    const name = draft.trim();
    if (!cancelled.current && name && name !== title) tellApp({ type: "rename", name }); else setDraft(title);
    cancelled.current = false;
  };
  return <input className="stack-title" aria-label="폴더 이름" value={draft} maxLength={60} spellCheck={false} onChange={(event) => setDraft(event.target.value)} onBlur={save}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Enter") event.currentTarget.blur();
      if (event.key === "Escape") { event.preventDefault(); cancelled.current = true; event.currentTarget.blur(); }
    }} />;
}
