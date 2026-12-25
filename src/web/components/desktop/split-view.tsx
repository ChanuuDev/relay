import { useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "../ui/resizable";
import { cn } from "../../lib/utils";
import { PanelSlot, useMobileApp } from "../../mobile/slots";

const STORE_KEY = "relay-split-v1";
/** 패널 안쪽 div가 내용을 세로로 채우게 한다. 스크롤은 내용이 맡는다. */
const PANE: CSSProperties = { display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, overflow: "hidden" };

function loadWidths(): Record<string, number> {
  try {
    const value = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, number> : {};
  } catch { return {}; }
}
function saveWidth(name: string, width: number) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ ...loadWidths(), [name]: width })); }
  catch { /* 저장 공간이 없어도 끌기는 동작한다. */ }
}
/** 끌어서 정한 칸 크기(px)를 같은 자리에 기억한다. SplitView가 아닌 경계(메모 검색의 「뜻이 가까운 메모」 칸 높이)가 쓴다. 기억한 값이 없으면 undefined. */
export function savedSize(name: string): number | undefined {
  const value = loadWidths()[name];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}
/** 크기를 기억한다. null이면 지워서 기본(내용에 맞춤)으로 돌아간다. */
export function saveSize(name: string, size: number | null) {
  if (size !== null) { saveWidth(name, Math.round(size)); return; }
  try { const sizes = loadWidths(); delete sizes[name]; localStorage.setItem(STORE_KEY, JSON.stringify(sizes)); }
  catch { /* 지우지 못해도 화면은 기본으로 돌아간다. */ }
}

type SplitProps = {
  name: string; label: string; side: ReactNode; main: ReactNode; defaultWidth: number; minWidth: number; maxWidth: number; minMain?: number;
  position?: "start" | "end"; className?: string;
  /** 왼쪽 곁 칸을 접는다. 폭은 그대로 기억하고 옆으로 미끄러져 들어간다. */
  collapsed?: boolean;
  /** 모바일 화면에서 곁 칸을 둘 자리. 기본은 왼쪽 곁 칸은 왼쪽 패널, 오른쪽 곁 칸은 오른쪽 패널이다. "body"면 본문 위에 이어 보인다. */
  mobile?: { panel?: "left" | "right" | "body"; title?: string };
  [data: `data-${string}`]: string | undefined;
};

/** 모바일 화면에서는 경계를 끌지 않고 곁 칸을 패널로 옮긴다(src/web/mobile/slots.tsx). 같은 구성 요소라 검색어·펼침·스크롤이 그대로다. */
export function SplitView(props: SplitProps) {
  return useMobileApp() ? <MobileSplit {...props} /> : <DesktopSplit {...props} />;
}

function MobileSplit({ name, label, side, main, position = "start", className, mobile }: SplitProps) {
  const panel = mobile?.panel ?? (position === "end" ? "right" : "left");
  const sidePane = <div className={cn("m-side", className)} data-split={name}>{side}</div>;
  return <div className={cn("split-view m-split", className)} data-split={name}>
    {panel === "body" ? sidePane : <PanelSlot side={panel} title={mobile?.title ?? label}>{sidePane}</PanelSlot>}
    <div className="m-split-main">{main}</div>
  </div>;
}

/** 곁 패널(목록·트리·미리 보기)과 내용 사이 경계를 끌어 곁 패널 폭을 바꾼다(shadcn Resizable). 곁 패널은 기본으로 왼쪽이고 position="end"면 오른쪽이다.
 *  폭은 창마다 px로 기억하고, 창 크기를 바꿔도 곁 패널 폭은 그대로 둔다. 경계를 두 번 누르면 기본 폭으로 돌아간다.
 *  (라이브러리의 두 번 누르기는 defaultSize, 곧 기억한 폭으로 돌아가므로 끄고 직접 되돌린다.) */
function DesktopSplit({ name, label, side, main, defaultWidth, minWidth, maxWidth, minMain = 280, position = "start", className, collapsed, mobile: _mobile, ...rest }: SplitProps) {
  const panel = useRef<PanelImperativeHandle>(null);
  const initial = useMemo(() => {
    const saved = loadWidths()[name];
    return typeof saved === "number" && Number.isFinite(saved) ? Math.min(maxWidth, Math.max(minWidth, saved)) : defaultWidth;
  }, [name, defaultWidth, minWidth, maxWidth]);
  // 접고 펼치는 동안에는 곁 칸의 폭을 붙들어 둔다(--side-w). 그러지 않으면 자리가 바뀌는 동안 목록의 글줄이 함께 출렁인다.
  const group = () => document.getElementById(`${name}-side`)?.parentElement;
  const keepWidth = (width: number) => group()?.style.setProperty("--side-w", `${Math.round(width)}px`);
  const settled = useRef(false);
  useLayoutEffect(() => {
    const element = group();
    if (!element || collapsed === undefined) return;
    if (!settled.current) { settled.current = true; keepWidth(initial); return; }
    element.dataset.moving = "";
    let turned = false;
    // PC가 바쁘면 미끄러짐이 늦게 시작된다. 다 움직인 뒤에 폭을 놓는다.
    const timer = setTimeout(() => {
      const slides = element.firstElementChild?.getAnimations() ?? [];
      void Promise.allSettled(slides.map((slide) => slide.finished)).then(() => { if (!turned) delete element.dataset.moving; });
    }, 320);
    return () => { turned = true; clearTimeout(timer); };
  }, [collapsed, initial]);
  const sidePanel = <ResizablePanel key="side" id={`${name}-side`} panelRef={panel} defaultSize={initial} minSize={minWidth} maxSize={maxWidth}
    groupResizeBehavior="preserve-pixel-size" className="split-pane" style={PANE}>{side}</ResizablePanel>;
  const handle = <ResizableHandle key="handle" className="split-handle" aria-label={`${label} 너비 조절`} data-tooltip="끌어서 너비 조절 · 두 번 눌러 기본 너비"
    disableDoubleClick onDoubleClick={() => { panel.current?.resize(defaultWidth); saveWidth(name, defaultWidth); keepWidth(defaultWidth); }} />;
  const mainPanel = <ResizablePanel key="main" id={`${name}-main`} minSize={minMain} className="split-pane" style={PANE}>{main}</ResizablePanel>;
  return <ResizablePanelGroup orientation="horizontal" className={cn("split-view", className)} data-side={position} data-collapsed={collapsed ? "" : undefined} {...rest}
    onLayoutChanged={(_, meta) => {
      if (!meta.isUserInteraction) return;
      const width = panel.current?.getSize().inPixels;
      if (width) { saveWidth(name, Math.round(width)); keepWidth(width); }
    }}>
    {position === "end" ? [mainPanel, handle, sidePanel] : [sidePanel, handle, mainPanel]}
  </ResizablePanelGroup>;
}
