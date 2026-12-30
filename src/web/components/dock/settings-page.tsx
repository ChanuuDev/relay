import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode, type RefObject } from "react";
import { Check, Eye, FilePlus2, FolderInput, FolderPlus, LayoutGrid, Monitor, MousePointer2, Paintbrush, Pin, PanelBottom, RotateCcw, Upload, X } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Button } from "../ui/button";
import { appIcon, APPS, type AppId } from "../../lib/app-config";
import { DEFAULT_LOOK, isUpright, readLook, type DockAlign, type DockLook, type DockSide } from "../../lib/dock-look";
import { appFolders, groupedApps, readPins, type DockPin } from "../../lib/dock-pins";
import { POPOUT_APPS } from "../../lib/popout";
import { readTheme } from "../../lib/theme";
import { useAppGlass } from "../../lib/view-mode";
import { acceptDrop, isOutside, tellApp, usePanel, useTheme } from "./panel";
import { PinIcon, pinName } from "./pins";

/* 「독바 설정」 창(/dock-settings). 트레이나 독바의 오른쪽 메뉴에서 연다. 값은 앱이 쥐고 있고, 화면은 보여 주고 바꿔 달라고만 한다. */

type Settings = DockLook & { alwaysOnTop: boolean; autoHide: boolean; fullEdge: boolean; displayId: number | null };
type Display = { id: number; name: string; width: number; height: number; primary: boolean };
type Change = Partial<Settings>;
type State = { mode: "desktop" | "dock"; settings: Settings; pins: DockPin[]; displays: Display[] };

const SECTIONS = [
  { id: "place", label: "위치", Icon: PanelBottom },
  { id: "show", label: "보이기", Icon: Eye },
  { id: "look", label: "모양", Icon: Paintbrush },
  { id: "items", label: "바로 가기와 폴더", Icon: Pin },
  { id: "apps", label: "앱", Icon: LayoutGrid },
] as const;
type Section = (typeof SECTIONS)[number]["id"];
const SIDES: { value: DockSide; label: string }[] = [{ value: "bottom", label: "아래" }, { value: "top", label: "위" }, { value: "left", label: "왼쪽" }, { value: "right", label: "오른쪽" }];
const ALIGNS: DockAlign[] = ["start", "center", "end"];
const alignLabel = (side: DockSide, align: DockAlign) => (align === "center" ? "가운데" : isUpright(side) ? (align === "start" ? "위쪽" : "아래쪽") : align === "start" ? "왼쪽" : "오른쪽");
const sideLabel = (side: DockSide) => SIDES.find(({ value }) => value === side)!.label;

export function DockSettingsPage() {
  useAppGlass();
  const [state, setState] = useState<State | null>(null);
  const [section, setSection] = useState<Section>("place");
  /** 이름을 고칠 항목 */
  const [editing, setEditing] = useState<string | null>(null);
  const waiting = useRef<Change>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useTheme(() => tellApp({ type: "theme", dark: document.documentElement.classList.contains("dark"), theme: readTheme() }));
  usePanel((message) => {
    if (message.type === "glass") document.documentElement.dataset.nativeGlass = "1";
    if (message.type !== "state") return;
    const from = message.settings as Partial<Settings>;
    setState({
      mode: message.mode === "dock" ? "dock" : "desktop", pins: readPins(message.pins), displays: Array.isArray(message.displays) ? message.displays as Display[] : [],
      // 아직 보내지 않은 변경이 있으면 그것이 새롭다(끌고 있는 막대가 되돌아가지 않게).
      settings: { ...readLook(from), alwaysOnTop: from.alwaysOnTop !== false, autoHide: from.autoHide === true, fullEdge: from.fullEdge === true, displayId: from.displayId ?? null, ...waiting.current },
    });
    const focus = message.focus as { section?: string; id?: string } | undefined;
    if (SECTIONS.some(({ id }) => id === focus?.section)) { setSection(focus!.section as Section); setEditing(focus!.id ?? null); }
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) tellApp({ type: "close" }); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  if (!state) return null;

  const { settings, pins, displays, mode } = state;
  /** 화면은 바로 바꾸고, 앱에는 잠깐 모아 보낸다. */
  const set = (change: Change) => {
    waiting.current = { ...waiting.current, ...change };
    setState((now) => now && { ...now, settings: { ...now.settings, ...change } });
    timer.current ??= setTimeout(() => { timer.current = undefined; const all = waiting.current; waiting.current = {}; tellApp({ type: "set", change: all }); }, 60);
  };
  const part = { settings, set, pins };
  return <div className="dockset">
    <div className="dockset-drag" aria-hidden="true" />
    <aside className="dockset-side">
      <h1>독바 설정</h1>
      <nav aria-label="독바 설정">
        {SECTIONS.map(({ id, label, Icon }) => <button key={id} type="button" aria-current={section === id ? "page" : undefined} onClick={() => setSection(id)}><span data-section={id}><Icon aria-hidden="true" /></span>{label}</button>)}
      </nav>
      <div className="dockset-mode">
        <label htmlFor="dockset-mode">독바 분리 모드<small>{mode === "dock" ? "켜져 있습니다" : "꺼져 있습니다"}</small></label>
        <Switch id="dockset-mode" on={mode === "dock"} change={(on) => tellApp({ type: "mode", mode: on ? "dock" : "desktop" })} />
      </div>
      <button type="button" className="dockset-reset" onClick={() => tellApp({ type: "reset" })}><RotateCcw aria-hidden="true" />기본값으로 되돌리기</button>
    </aside>
    <main className="dockset-main">
      <h2>{SECTIONS.find(({ id }) => id === section)!.label}</h2>
      <div className="dockset-scroll" key={section}>
      {mode === "desktop" && <div className="dockset-hint"><Monitor aria-hidden="true" /><p>지금은 통합 화면입니다. 독바 분리 모드를 켜면 여기에서 정한 대로 독바가 바탕화면에 뜹니다.</p><Button size="sm" onClick={() => tellApp({ type: "mode", mode: "dock" })}>켜기</Button></div>}
      {section === "place" && <PlaceSection {...part} displays={displays} />}
      {section === "show" && <ShowSection {...part} />}
      {section === "look" && <LookSection {...part} />}
      {section === "items" && <ItemsSection {...part} editing={editing} />}
      {section === "apps" && <AppsSection {...part} />}
      </div>
    </main>
  </div>;
}

type Part = { settings: Settings; set: (change: Change) => void; pins: DockPin[] };

// ── 조각 ──────────────────────────────────────────────

function Switch({ id, on, change }: { id: string; on: boolean; change: (on: boolean) => void }) {
  return <label className="planner-switch"><input type="checkbox" role="switch" id={id} checked={on} onChange={(event) => change(event.target.checked)} /><span aria-hidden="true" /></label>;
}
function Row({ id, label, note, children }: { id?: string; label: string; note?: string; children: ReactNode }) {
  return <div className="dockset-row">
    <div>{id ? <label htmlFor={id}>{label}</label> : <span>{label}</span>}{note && <small>{note}</small>}</div>
    {children}
  </div>;
}
function Segment<T extends string>({ label, value, choices, change }: { label: string; value: T; choices: { value: T; label: string }[]; change: (value: T) => void }) {
  return <div className="planner-segment" role="radiogroup" aria-label={label}>
    {choices.map((choice) => <button key={choice.value} type="button" role="radio" aria-checked={value === choice.value} onClick={() => change(choice.value)}>{choice.label}</button>)}
  </div>;
}
function Slider({ id, value, low, high, step = 1, show, change }: { id: string; value: number; low: number; high: number; step?: number; show: string; change: (value: number) => void }) {
  return <div className="dockset-slider">
    <input id={id} type="range" min={low} max={high} step={step} value={value} style={{ "--at": `${(value - low) / (high - low) * 100}%` } as CSSProperties} aria-valuetext={show} onChange={(event) => change(Number(event.target.value))} />
    <output htmlFor={id}>{show}</output>
  </div>;
}

/** 작은 모니터 그림. 독바가 놓일 자리를 보인다. */
function Screen({ settings, hide = false, children }: { settings: Pick<Settings, "side" | "align" | "size" | "gap" | "fill">; hide?: boolean; children?: ReactNode }) {
  const { side, align, size, gap, fill } = settings;
  return <div className="dockset-screen">
    <img src="/wallpaper-light.jpg" alt="" data-layer="light" /><img src="/wallpaper-dark.jpg" alt="" data-layer="dark" />
    <span className="dockset-taskbar" aria-hidden="true"><i /><i /><i /><i /></span>
    <span className="dockset-mini" aria-hidden="true" data-side={side} data-align={align} data-hide={hide ? "" : undefined}
      style={{ "--mini": `${(size / 48 * 15).toFixed(1)}px`, "--mini-gap": `${(gap * 0.35).toFixed(1)}px`, "--dock-fill": `${fill}%` } as CSSProperties}>
      <span>{PREVIEW.map((app) => <img key={app} src={appIcon(app)} alt="" />)}</span>
    </span>
    {hide && <MousePointer2 className="dockset-pointer" data-side={side} aria-hidden="true" />}
    {children}
  </div>;
}
const PREVIEW: AppId[] = ["sessions", "notes", "blueprint", "chat", "tasks", "files", "settings"];

// ── 위치 ──────────────────────────────────────────────

function PlaceSection({ settings, set, displays }: Part & { displays: Display[] }) {
  const { side, align } = settings;
  return <>
    <div className="dockset-stage">
      <Screen settings={settings}>
        <div className="dockset-spots" role="radiogroup" aria-label="독바 자리">
          {SIDES.flatMap((item) => ALIGNS.map((spot) => <button key={`${item.value}-${spot}`} type="button" role="radio" aria-checked={side === item.value && align === spot} aria-label={`${item.label} ${alignLabel(item.value, spot)}`}
            data-side={item.value} data-align={spot} onClick={() => set({ side: item.value, align: spot })} />))}
        </div>
      </Screen>
      <p>그림의 가장자리를 눌러 자리를 고르세요. 지금은 <b>{sideLabel(side)} {alignLabel(side, align)}</b>입니다.</p>
    </div>
    <div className="dockset-card">
      <Row label="가장자리"><Segment label="가장자리" value={side} choices={SIDES} change={(value) => set({ side: value })} /></Row>
      <Row label="맞춤"><Segment label="맞춤" value={align} choices={ALIGNS.map((value) => ({ value, label: alignLabel(side, value) }))} change={(value) => set({ align: value })} /></Row>
      <Row id="dockset-gap" label="화면 끝과의 간격"><Slider id="dockset-gap" value={settings.gap} low={0} high={32} show={`${settings.gap}px`} change={(gap) => set({ gap })} /></Row>
      {displays.length > 1 && <Row id="dockset-display" label="모니터">
        <Select value={String(displays.some(({ id }) => id === settings.displayId) ? settings.displayId : "primary")} onValueChange={(value) => set({ displayId: value === "primary" ? null : Number(value) })}>
          <SelectTrigger id="dockset-display" size="sm"><SelectValue /></SelectTrigger>
          <SelectContent className="dockset-displays" position="popper" align="end" sideOffset={6}>
            <SelectItem value="primary">주 모니터</SelectItem>
            {displays.map((display, index) => <SelectItem key={display.id} value={String(display.id)}>{index + 1}. {display.name} ({display.width}×{display.height})</SelectItem>)}
          </SelectContent>
        </Select>
      </Row>}
    </div>
  </>;
}

// ── 보이기 ────────────────────────────────────────────

function ShowSection({ settings, set }: Part) {
  const choice = (autoHide: boolean, title: string, note: string) => <button type="button" role="radio" aria-checked={settings.autoHide === autoHide} className="dockset-choice" onClick={() => set({ autoHide })}>
    <Screen settings={settings} hide={autoHide} />
    <strong>{title}</strong><span>{note}</span>
  </button>;
  return <>
    <div className="dockset-choices" role="radiogroup" aria-label="독바 보이기">
      {choice(false, "항상 보이기", "독바를 늘 그 자리에 둡니다.")}
      {choice(true, "자동 숨기기", "쓰지 않을 때 숨고, 화면 끝에 포인터를 대면 올라옵니다.")}
    </div>
    <div className="dockset-card">
      {settings.autoHide && <Row id="dockset-full-edge" label="가장자리 전체에서 열기" note="독바가 있는 쪽의 화면 끝 어디에든 포인터를 대면 독바가 나옵니다."><Switch id="dockset-full-edge" on={settings.fullEdge} change={(fullEdge) => set({ fullEdge })} /></Row>}
      {settings.autoHide && <Row label="올라오는 빠르기"><Segment label="올라오는 빠르기" value={settings.speed} choices={[{ value: "slow", label: "느리게" }, { value: "normal", label: "보통" }, { value: "fast", label: "빠르게" }]} change={(speed) => set({ speed })} /></Row>}
      <Row id="dockset-top" label="다른 창 위에 두기" note="끄면 다른 창이 독바를 덮을 수 있습니다. 전체 화면 앱에는 늘 자리를 비켜 줍니다."><Switch id="dockset-top" on={settings.alwaysOnTop} change={(alwaysOnTop) => set({ alwaysOnTop })} /></Row>
    </div>
  </>;
}

// ── 모양 ──────────────────────────────────────────────

function LookSection({ settings, set }: Part) {
  const { size, magnify, fill } = settings;
  // 가운데 아이콘에 포인터를 올린 것처럼 그린다.
  const grown = (distance: number) => Math.round(size * (1 + (magnify / 100 - 1) * Math.max(0, 1 - distance * (size + 12) / 150)));
  return <>
    <div className="dockset-preview" aria-hidden="true">
      <img src="/wallpaper-light.jpg" alt="" data-layer="light" /><img src="/wallpaper-dark.jpg" alt="" data-layer="dark" />
      <div className="dockset-bar" style={{ height: size + 16, "--dock-fill": `${fill}%` } as CSSProperties}>
        {PREVIEW.map((app, index) => { const width = grown(Math.abs(index - 3)); return <span key={app} style={{ width }}>
          {settings.labels && index === 3 && <em>{APPS[app].title}</em>}
          <img src={appIcon(app)} alt="" />
          {settings.dots && (index === 1 || index === 3) && <i data-active={index === 3 ? "" : undefined} />}
        </span>; })}
      </div>
    </div>
    <div className="dockset-card">
      <Row id="dockset-size" label="아이콘 크기"><Slider id="dockset-size" value={size} low={32} high={64} show={`${size}px`} change={(value) => set({ size: value })} /></Row>
      <Row id="dockset-magnify" label="포인터를 올리면 커지기"><Slider id="dockset-magnify" value={magnify} low={100} high={200} show={magnify === 100 ? "끔" : `${(magnify / 100).toFixed(1)}배`} change={(value) => set({ magnify: value })} /></Row>
      <Row id="dockset-fill" label="바탕 진하기"><Slider id="dockset-fill" value={fill} low={30} high={100} show={`${fill}%`} change={(value) => set({ fill: value })} /></Row>
    </div>
    <div className="dockset-card">
      <Row id="dockset-labels" label="이름표" note="포인터를 올린 아이콘의 이름을 보입니다."><Switch id="dockset-labels" on={settings.labels} change={(labels) => set({ labels })} /></Row>
      <Row id="dockset-dots" label="열린 앱 표시" note="열려 있는 앱 아래에 점을 찍습니다."><Switch id="dockset-dots" on={settings.dots} change={(dots) => set({ dots })} /></Row>
      <Row id="dockset-bounce" label="열 때 튀기기" note="누른 아이콘이 통통 튑니다."><Switch id="dockset-bounce" on={settings.bounce} change={(bounce) => set({ bounce })} /></Row>
    </div>
  </>;
}

// ── 바로 가기와 폴더 ──────────────────────────────────

function ItemsSection({ settings, set, pins, editing }: Part & { editing: string | null }) {
  /** 끌어온 것을 놓을 폴더. ""이면 맨 바깥, null이면 끌고 있지 않다. */
  const [over, setOver] = useState<string | null>(null);
  const hover = (into: string | null) => { if (into === null) delete document.documentElement.dataset.panelDrop; else document.documentElement.dataset.panelDrop = into; setOver(into); };
  const drop = (into: string) => ({
    onDragOver: (event: DragEvent) => { if (!isOutside(event)) return; event.stopPropagation(); acceptDrop(event.nativeEvent); if (over !== into) hover(into); },
    onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hover(null); },
    // preload가 놓을 곳을 읽은 뒤에 거둔다.
    onDrop: (event: DragEvent) => { event.preventDefault(); setTimeout(() => hover(null), 0); },
  });
  return <div className="dockset-items" {...drop("")}>
    <div className="dockset-drop" data-over={over === "" ? "" : undefined}>
      <Upload aria-hidden="true" />
      <p><strong>앱·파일·폴더를 끌어다 놓으세요</strong>탐색기나 바탕화면에서 여기로, 또는 독바에 바로 놓으면 됩니다. 웹 링크도 됩니다.</p>
      <div>
        <Button size="sm" variant="outline" onClick={() => tellApp({ type: "pick", kind: "file" })}><FilePlus2 />앱·파일 고르기…</Button>
        <Button size="sm" variant="outline" onClick={() => tellApp({ type: "pick", kind: "folder" })}><FolderInput />PC 폴더 고르기…</Button>
        <Button size="sm" variant="outline" onClick={() => tellApp({ type: "group" })}><FolderPlus />새 폴더</Button>
      </div>
    </div>
    {pins.length > 0 && <ul className="dockset-card dockset-pins" aria-label="독바에 올려 둔 것">
      {pins.map((pin) => <PinRow key={pin.id} pin={pin} pins={pins} editing={editing === pin.id} over={over === pin.id} drop={pin.kind === "group" ? drop(pin.id) : undefined} />)}
    </ul>}
    <div className="dockset-card">
      <Row label="폴더 펼치기" note="독바의 폴더를 누르면 아이콘 옆에 펼쳐집니다."><Segment label="폴더 펼치기" value={settings.stack} choices={[{ value: "grid", label: "격자" }, { value: "list", label: "목록" }]} change={(stack) => set({ stack })} /></Row>
    </div>
    <p className="dockset-note">아이콘을 가장자리에 놓으면 순서가 바뀌고, 가운데에 겹쳐 놓으면 폴더로 묶입니다. 폴더 안에 다른 폴더도 넣을 수 있습니다. 독바 밖으로 완전히 끌어내면 독바에서 빠집니다.</p>
  </div>;
}

const KINDS = { app: "앱", file: "바로 가기", folder: "PC 폴더", group: "폴더" } as const;

function PinRow({ pin, pins, editing, over, drop }: { pin: DockPin; pins: DockPin[]; editing: boolean; over: boolean; drop?: Record<string, unknown> }) {
  const input = useRef<HTMLInputElement>(null), row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (editing) { row.current?.scrollIntoView({ block: "center" }); input.current?.focus(); input.current?.select(); } }, [editing]);
  const name = pinName(pin), inside = new Set<string>(groupedApps(pins));
  const free = POPOUT_APPS.filter((id) => !inside.has(id));
  return <li ref={row} data-over={over ? "" : undefined} {...drop}>
    <div className="dockset-pin">
      <PinIcon pin={pin} className="dockset-icon" />
      <NameInput key={name} inputRef={input} name={name} save={(value) => tellApp({ type: "rename", id: pin.id, name: value })} />
      <small>{KINDS[pin.kind]}{pin.kind === "group" ? ` · ${pin.items.length}개` : ""}</small>
      <button type="button" className="dockset-tool" aria-label={`${name} 빼기`} data-tooltip="독바에서 빼기" onClick={() => tellApp({ type: "remove", id: pin.id })}><X aria-hidden="true" /></button>
    </div>
    {pin.kind === "group" && <div className="dockset-inside">
      {pin.items.map((leaf) => <span key={leaf.id} className="dockset-chip"><PinIcon pin={leaf} className="dockset-icon" />{pinName(leaf)}
        <button type="button" aria-label={`${pinName(leaf)} 꺼내기`} data-tooltip="폴더에서 꺼내기" onClick={() => tellApp({ type: "put", id: leaf.id, into: null })}><X aria-hidden="true" /></button></span>)}
      {free.length > 0 && <Select value="" onValueChange={(app) => tellApp({ type: "app", app, into: pin.id })}>
        <SelectTrigger size="sm" className="dockset-put" aria-label={`${name}에 앱 넣기`}><SelectValue placeholder="＋ 앱 넣기" /></SelectTrigger>
        <SelectContent>{free.map((id) => <SelectItem key={id} value={id}>{APPS[id].title}</SelectItem>)}</SelectContent>
      </Select>}
    </div>}
  </li>;
}

function NameInput({ name, save, inputRef }: { name: string; save: (name: string) => void; inputRef: RefObject<HTMLInputElement | null> }) {
  const [draft, setDraft] = useState(name);
  const cancelled = useRef(false);
  return <input ref={inputRef} className="dockset-name" aria-label="이름" value={draft} maxLength={60} spellCheck={false} onChange={(event) => setDraft(event.target.value)}
    onBlur={() => { const next = draft.trim(); if (!cancelled.current && next && next !== name) save(next); else setDraft(name); cancelled.current = false; }}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Enter") event.currentTarget.blur();
      if (event.key === "Escape") { event.preventDefault(); cancelled.current = true; event.currentTarget.blur(); }
    }} />;
}

// ── 앱 ────────────────────────────────────────────────

function AppsSection({ settings, set, pins }: Part) {
  const hidden = new Set(settings.hidden);
  const folders = appFolders(pins);
  return <>
    <p className="dockset-note">독바에 놓을 앱을 고릅니다. 뺀 앱은 트레이의 「앱 열기」에서 열 수 있습니다.</p>
    <div className="dockset-apps">
      {POPOUT_APPS.map((id) => {
        const on = !hidden.has(id), folder = folders.get(id);
        return <button key={id} type="button" role="switch" aria-checked={on} aria-label={APPS[id].title} onClick={() => set({ hidden: on ? [...settings.hidden, id] : settings.hidden.filter((other) => other !== id) })}>
          <span className="dockset-check" aria-hidden="true"><Check /></span>
          <img src={appIcon(id)} alt="" /><strong>{APPS[id].title}</strong><small>{folder ? `「${folder}」 폴더에 있음` : on ? "독바에 있음" : "뺌"}</small>
        </button>;
      })}
    </div>
    {settings.hidden.length > 0 && <div className="dockset-more"><Button size="sm" variant="outline" onClick={() => set({ hidden: DEFAULT_LOOK.hidden })}>모두 놓기</Button></div>}
  </>;
}
