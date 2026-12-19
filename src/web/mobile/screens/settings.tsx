import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from "react";
import { create } from "zustand";
import { ArrowUpRight, Bell, Check, ChevronRight, Download, FileText, Image, Layers, MonitorSmartphone, Palette, Pipette, Plug, RotateCcw, Server, SquareTerminal, Users, type LucideIcon } from "lucide-react";
import { FontSizeField, ThemeField, TintRow } from "../../components/apps/appearance-settings";
import type { Connection } from "../../components/desktop/menu-bar";
import { useDesktop } from "../../lib/desktop-store";
import { INSTALL_PAGE, modeLabel, runningIn, useInstall } from "../../lib/install";
import { nativeDesktop } from "../../lib/environment";
import { DEFAULT_PALETTE, TINT_ROLES } from "../../lib/palette";
import type { HealthData } from "../../lib/queries";
import { displayedWallpaper, wallpaperLabel } from "../../lib/wallpaper";
import { useUI } from "../../lib/store";
import { DEFAULT_GLASS, GLASS_TINTS, glassTintColor, glassTintLabel, useViewMode, VIEW_MODES, type Glass, type GlassTint } from "../../lib/view-mode";
import { FullscreenRow } from "../fullscreen";
import { InfoFacts, InfoHead, InfoRow, InfoSection } from "../panel";
import { Heading, PanelSlot } from "../slots";

/* 설정(설계 5.1절). 왼쪽에서 묶음을 고르고 가운데에서 바꾼다. 값과 바꾸는 동작은 데스크톱 설정 창과 같은 것이다. */
export type SettingsPart = "look" | "accounts" | "connectors" | "notify" | "app" | "wallpaper" | "command" | "storage";
const PARTS: { id: SettingsPart; label: string; note: string; icon: LucideIcon }[] = [
  { id: "look", label: "모양", note: "테마 · 유리 효과 · 색상 · 글자 크기", icon: Palette },
  { id: "accounts", label: "에이전트 계정", note: "4종 에이전트 로그인 · 활성 계정 전환", icon: Users },
  { id: "connectors", label: "연결 계정", note: "Gmail · Google Drive 계정 · 봇에 줄 계정", icon: Plug },
  { id: "notify", label: "알림", note: "예약 실행 시작 · 작업 완료 · 중단과 실패", icon: Bell },
  { id: "app", label: "앱 설치 및 표시", note: "실행 환경 · 전체화면 · 보기 방식", icon: MonitorSmartphone },
  { id: "storage", label: "연결과 저장소", note: "버전과 업데이트 · 파일과 채팅을 쓸 PC", icon: Server },
  { id: "wallpaper", label: "배경화면과 창", note: "사진 · 색상 · 데스크톱 창 배치", icon: Image },
  { id: "command", label: "명령", note: "명령 앱의 셸 종류", icon: SquareTerminal },
];
/** 설정 창의 자리 이름(다른 앱이 여는 곳) → 모바일의 묶음. */
const ANCHORS: Record<string, SettingsPart> = { "appearance-settings": "look", "agent-accounts": "accounts", "connector-settings": "connectors", "notify-settings": "notify", "app-settings": "app", "storage-info": "storage", "update-settings": "storage", "settings-pc": "storage", "wallpaper-settings": "wallpaper", "window-settings": "wallpaper", "settings-shell": "command" };
export const useSettingsPart = create<{ part: SettingsPart }>(() => ({ part: "look" }));
export const isSettingsPart = (value: unknown): value is SettingsPart => PARTS.some((part) => part.id === value);
export const showSettings = (anchor: string) => { const part = ANCHORS[anchor]; if (part) useSettingsPart.setState({ part }); };

export function MobileSettings({ parts, health, connectionText, connection }: { parts: Partial<Record<SettingsPart, ReactNode>>; health?: HealthData; connection: Connection; connectionText: string }) {
  const part = useSettingsPart((state) => state.part);
  const picked = PARTS.find((item) => item.id === part)!;
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => { page.current?.scrollTo({ top: 0 }); }, [part]);
  const mode = health?.mode === "remote" ? "원격" : health ? "로컬" : undefined;
  return <div className="m-doc">
    <Heading title={picked.label} subtitle="설정" />
    <div className="m-page m-settings" ref={page} data-part={part}>{part === "look" ? <Look /> : part === "app" ? <Display /> : parts[part]}</div>
    {part === "look" && <div className="m-cta"><button type="button" className="m-primary" onClick={() => useDesktop.getState().open("chat")}>채팅에서 확인</button></div>}
    <PanelSlot side="left" title="설정">
      <div className="m-list"><div className="m-list-scroll"><ul className="m-rows" aria-label="설정 묶음">
        {PARTS.map((item) => <li key={item.id}><button type="button" className="m-row" aria-current={item.id === part ? "page" : undefined} onClick={() => useSettingsPart.setState({ part: item.id })}>
          <item.icon aria-hidden="true" /><span>{item.label}<small>{item.note}</small></span></button></li>)}
      </ul></div></div>
    </PanelSlot>
    <PanelSlot side="right" title="Relay 정보">
      <InfoHead icon={<Layers />} title="Relay">{health?.appVersion ? `버전 ${health.appVersion}` : "버전을 확인하는 중입니다"}</InfoHead>
      <InfoSection title="연결">
        <InfoFacts items={[
          ["상태", <span key="state" className="settings-connection"><span className="connection-dot" data-state={connection} />{connectionText}</span>],
          ["모드", mode], ["응답", health?.remote?.reachable && health.remote.latencyMs !== undefined ? `${health.remote.latencyMs}ms` : undefined],
          ["보낼 변경", health?.remote?.outbox ? `${health.remote.outbox.pending}건` : undefined],
        ]} />
        <ul className="m-rows"><li><InfoRow icon={Server} title="연결과 저장소" note="주소와 PC 고르기" onClick={() => useSettingsPart.setState({ part: "storage" })} /></li></ul>
      </InfoSection>
    </PanelSlot>
  </div>;
}

type GlassSliderKey = "tintStrength" | "transparency" | "blur" | "background" | "darkness";

export function GlassControls() {
  const { glass, solid, setGlass } = useViewMode();
  const id = useId();
  const hasTint = glassTintColor(glass.tint) !== null;
  const isCustom = hasTint && !GLASS_TINTS.some((item) => item.id === glass.tint);
  const customHex = isCustom ? glass.tint : "#3b82f6";
  const defaults =
    glass.transparency === DEFAULT_GLASS.transparency &&
    glass.blur === DEFAULT_GLASS.blur &&
    glass.background === DEFAULT_GLASS.background &&
    glass.darkness === DEFAULT_GLASS.darkness &&
    glass.tint === DEFAULT_GLASS.tint &&
    glass.tintStrength === DEFAULT_GLASS.tintStrength;
  const items: { key: GlassSliderKey; label: string; disabled?: boolean }[] = [
    { key: "tintStrength", label: "유리 색상 농도", disabled: !hasTint },
    { key: "transparency", label: "유리 투명도" },
    { key: "blur", label: "유리 흐림" },
    { key: "background", label: "배경 투명도" },
    { key: "darkness", label: "배경 어둡기" },
  ];
  const pickTint = (tint: GlassTint) => setGlass({ ...glass, tint });
  return <section className="m-card m-glass-controls" aria-label="유리 효과">
    <div className="m-glass-tint-block" data-disabled={solid ? "" : undefined}>
      <div className="m-glass-tint-head">
        <span id={`${id}-tint`}>유리 색상</span>
        <output className="m-glass-tint-name">{glassTintLabel(glass.tint)}</output>
      </div>
      <div className="m-glass-swatches" role="radiogroup" aria-labelledby={`${id}-tint`}>
        {GLASS_TINTS.map((item) => {
          const checked = glass.tint === item.id;
          return <label key={item.id} className="m-glass-swatch" data-glass-tint={item.id} data-tooltip={item.label}>
            <input type="radio" name={`${id}-glass-tint`} value={item.id} aria-label={item.label} checked={checked} disabled={solid} onChange={() => pickTint(item.id)} />
            <span aria-hidden="true" style={item.color ? { "--swatch": item.color } as CSSProperties : undefined}>{checked && <Check />}</span>
          </label>;
        })}
        <label className="m-glass-swatch m-glass-custom" data-picked={isCustom ? "" : undefined} data-tooltip="직접 고르기">
          <input type="color" aria-label="유리 색상 직접 고르기" value={customHex} disabled={solid}
            onChange={(event) => pickTint(event.currentTarget.value.toLowerCase() as GlassTint)} />
          <span aria-hidden="true" style={isCustom ? { "--swatch": customHex } as CSSProperties : undefined}>{isCustom ? <Check /> : <Pipette />}</span>
        </label>
      </div>
    </div>
    {items.map(({ key, label, disabled }) => {
      const value = glass[key] as Glass[typeof key];
      const off = solid || Boolean(disabled);
      return <label key={key} className="m-glass-slider" data-disabled={off ? "" : undefined}>
        <span>{label}</span>
        <span aria-hidden="true">{value}%</span>
        <input type="range" min="0" max="100" style={{ "--at": value + "%" } as CSSProperties} value={value} aria-valuetext={value + "%"} disabled={off}
          onChange={(event) => setGlass({ ...glass, [key]: event.currentTarget.valueAsNumber })} />
      </label>;
    })}
    {solid ? <p className="settings-note">‘투명도 줄이기’를 끄면 조절할 수 있습니다.</p>
      : <button type="button" className="m-glass-reset" disabled={defaults} onClick={() => setGlass(DEFAULT_GLASS)}>유리 효과 기본값 복원</button>}
  </section>;
}

/** 모양: 미리보기 → 테마 → 주색 → 강조색 → 투명도와 복원 → 글자 크기. */
function Look() {
  const wallpaper = displayedWallpaper(useUI((state) => state.wallpaper), true);
  const palette = useUI((state) => state.palette), setPalette = useUI((state) => state.setPalette);
  const solid = useViewMode((state) => state.solid), setSolid = useViewMode((state) => state.setSolid);
  const plain = palette.primary === DEFAULT_PALETTE.primary && palette.highlight === DEFAULT_PALETTE.highlight;
  return <>
    <div className="m-sample" aria-hidden="true">
      <div><Layers /><span>Relay</span><Check className="m-sample-check" /></div>
      <strong>모바일 설계</strong>
      <div><FileText /><span>설계안</span><i><ArrowUpRight /></i></div>
    </div>
    <button type="button" className="m-card m-row m-wallpaper-link" onClick={() => showSettings("wallpaper-settings")}>
      <Image aria-hidden="true" /><span>배경화면 변경</span><small>{wallpaperLabel(wallpaper)}</small><ChevronRight aria-hidden="true" />
    </button>
    <GlassControls />
    <ThemeField />
    {TINT_ROLES.map(({ role, label }) => <TintRow key={role} role={role} label={label} />)}
    <div className="m-card m-settings-card">
      <div className="m-field-row"><label htmlFor="settings-solid">투명도 줄이기</label>
        <label className="planner-switch"><input type="checkbox" role="switch" id="settings-solid" checked={solid} onChange={(event) => setSolid(event.target.checked)} /><span aria-hidden="true" /></label></div>
      <FontSizeField />
      <button type="button" className="m-row" id="palette-reset" disabled={plain} onClick={() => setPalette()}><RotateCcw aria-hidden="true" /><span>색상 기본값 복원</span></button>
    </div>
    <p className="settings-note">색상은 이 브라우저의 모든 앱에 바로 적용됩니다.</p>
  </>;
}

/** 앱 설치 및 표시: 실행 상태와 설치 → 전체화면 → 보기 방식. */
function Display() {
  const mode = useViewMode((state) => state.mode), setMode = useViewMode((state) => state.setMode);
  const run = useInstall((state) => state.mode);
  const desktop = nativeDesktop();
  return <>
    <section className="settings-group" id="app-settings">
      <h3>앱</h3>
      <InfoFacts items={[["실행 환경", runningIn(run)]]} />
      <ul className="m-rows">
        {/* 설치는 안내 페이지에서 한다. 휴대폰용 매니페스트가 그 페이지에만 있어서 여기서 바로 설치하지 않는다. */}
        {!desktop && run === "browser" && <li><InfoRow icon={Download} title="앱 설치" note="홈 화면에서 주소창 없이 엽니다" onClick={() => location.assign(INSTALL_PAGE)} /></li>}
        <FullscreenRow />
      </ul>
      {!desktop && run !== "browser" && <p className="settings-note">{modeLabel(run)}입니다. 홈 화면의 Relay 아이콘으로 다시 열 수 있습니다.</p>}
    </section>
    <section className="settings-group">
      <h3 id="view-mode-label">보기 방식</h3>
      <div className="m-switch" role="radiogroup" aria-labelledby="view-mode-label">
        {VIEW_MODES.map((item) => <button key={item.value} type="button" role="radio" aria-checked={mode === item.value} onClick={() => setMode(item.value)}>{item.label}</button>)}
      </div>
      <p className="settings-note">자동은 휴대폰 크기의 화면에서 모바일 보기를 씁니다. 데스크톱 보기에서는 설정의 창 묶음에서 되돌립니다.</p>
    </section>
  </>;
}
