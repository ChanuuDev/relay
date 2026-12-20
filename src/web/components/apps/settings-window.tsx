import { nativeDesktop, relayIcon } from "../../lib/environment";
import { useState, type ChangeEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, LogOut, Plus, X } from "lucide-react";
import { Input } from "../ui/input";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { NativeSelect, NativeSelectOption } from "../ui/native-select";
import { Window } from "../desktop/window";
import { ErrorNotice } from "../session-common";
import { AccountSettings } from "./account-settings";
import { AppearanceSettings } from "./appearance-settings";
import { ConnectorSettings } from "./connector-settings";
import { NotifySettings } from "./notify-settings";
import { UpdateSettings } from "./update-settings";
import { WriteReview } from "./write-review";
import { onIntent } from "../../lib/app-intent";
import { openDockSettings, setDesktopShell, useDesktopShell } from "../../lib/desktop-shell";
import { useDesktop } from "../../lib/desktop-store";
import { runningIn, useInstall } from "../../lib/install";
import { activateCredentials, browserMode, currentCredentials, signOut } from "../../lib/browser-mode";
import { saveCredentials } from "../../lib/credentials";
import { useChat } from "../../lib/chat";
import type { PcInfo } from "../../lib/remote-api";
import { useUI } from "../../lib/store";
import { COLORS, DEFAULT_WALLPAPER, displayedWallpaper, MAX_CUSTOM_IMAGES, PRESETS, deleteCustomImage, imageLabel, prepareImage, presetUrl, sameChoice, storeCustomImage, type WallpaperChoice } from "../../lib/wallpaper";
import type { Connection } from "../desktop/menu-bar";
import type { HealthData } from "../../lib/queries";
import { useViewMode, VIEW_MODES, type ViewMode } from "../../lib/view-mode";
import { GlassControls, MobileSettings, showSettings } from "../../mobile/screens/settings";
import { useMobileApp } from "../../mobile/slots";

/** 다른 앱이 설정의 어느 자리를 보라고 하면 그 자리로 간다. 막 열린 창이면 그려질 때까지 잠깐 기다린다. */
onIntent("settings", ({ anchor }) => {
  showSettings(anchor);
  let tries = 0;
  const show = () => {
    const target = document.getElementById(anchor);
    if (target?.getClientRects().length) { target.scrollIntoView({ block: "center" }); target.focus({ preventScroll: true }); }
    else if (++tries < 20) setTimeout(show, 100);
  };
  setTimeout(show, 0);
});

const CONNECTION_LABEL: Record<Connection, string> = { online: "연결됨", pending: "확인 중…", offline: "연결 끊김" };

export function SettingsWindow({ health, healthError, connection }: {
  health?: HealthData; healthError: Error | null; connection: Connection;
}) {
  const shell = useUI((state) => state.shell);
  const setShell = useUI((state) => state.setShell);
  const resetLayout = useDesktop((state) => state.resetLayout);
  const viewMode = useViewMode((state) => state.mode), setViewMode = useViewMode((state) => state.setMode);
  const mobile = useMobileApp() !== null;
  const command = <section className="settings-group">
    <h3>명령</h3>
    <div className="settings-row">
      <label htmlFor="settings-shell">셸 종류</label>
      <NativeSelect id="settings-shell" size="sm" value={shell} onChange={(event) => setShell(event.target.value as typeof shell)}>
        <NativeSelectOption value="powershell">PowerShell</NativeSelectOption><NativeSelectOption value="bash">Bash</NativeSelectOption>
      </NativeSelect>
    </div>
    {mobile && <p className="settings-note">명령 앱이 만드는 명령을 어느 셸에 맞출지 정합니다.</p>}
  </section>;
  const windows = <section className="settings-group" id="window-settings">
    <h3>창</h3>
    <DockSettings />
    {!mobile && <div className="settings-row"><label htmlFor="settings-view">보기 방식</label>
      <NativeSelect id="settings-view" size="sm" value={viewMode} onChange={(event) => setViewMode(event.target.value as ViewMode)}>
        {VIEW_MODES.map((mode) => <NativeSelectOption key={mode.value} value={mode.value}>{mode.label}</NativeSelectOption>)}
      </NativeSelect></div>}
    <div className="settings-row"><span>창 배치</span><Button size="sm" variant="outline" onClick={resetLayout}>창 배치 초기화</Button></div>
    <p className="settings-note">{mobile ? "데스크톱 보기에서 쓰던 창 위치와 크기를 지우고 기본 배치로 되돌립니다." : "자동은 휴대폰 크기의 화면에서 모바일 보기를 씁니다. 창 배치를 초기화하면 저장된 창 위치와 크기를 지우고 기본 배치로 되돌립니다."}</p>
  </section>;
  const storage = browserMode ? <BrowserAccount health={health} healthError={healthError} connection={connection} />
    : <StorageInfo health={health} healthError={healthError} connection={connection} />;
  const accounts = <AccountSettings />, connectors = <ConnectorSettings />, notify = <NotifySettings />;
  if (mobile) return <Window id="settings"><MobileSettings health={health} connection={connection} connectionText={CONNECTION_LABEL[connection]}
    parts={{ accounts, connectors, notify, wallpaper: <><WallpaperSettings />{windows}</>, command, storage: <><UpdateSettings health={health} />{storage}</> }} /></Window>;
  return <Window id="settings" bodyClassName="settings-body material-chrome">
    <AppearanceSettings />
    {accounts}
    {connectors}
    {notify}
    <WallpaperSettings />
    {command}
    {windows}
    <AppSettings />
    <UpdateSettings health={health} />
    {storage}
  </Window>;
}

function DeviceName({ name }: { name: string }) {
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const client = useQueryClient();
  async function save() {
    if (saving || !draft.trim() || draft.trim() === name) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/v1/devices/rename", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: draft.trim() }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? "장치 이름을 변경하지 못했습니다.");
      await client.invalidateQueries({ queryKey: ["relay", "/api/v1/health"] });
      void useChat.getState().refreshBots(true);
    } catch (err) { setError(err instanceof Error ? err.message : "저장하지 못했습니다."); }
    finally { setSaving(false); }
  }
  return <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <div className="settings-row">
      <label htmlFor="device-name">내 장치명</label>
      <Input className="min-w-0 flex-1" id="device-name" maxLength={100} value={draft} disabled={saving} onChange={(event) => setDraft(event.target.value)} />
      <Button type="submit" size="sm" disabled={saving || !draft.trim() || draft.trim() === name}>{saving ? "저장 중…" : "저장"}</Button>
    </div>
    {error && <p role="alert" className="settings-alert">{error}</p>}
  </form>;
}

/** 이 PC의 저장소(로컬 모드) 또는 이 PC가 이어진 원격 서버. */
function StorageInfo({ health, healthError, connection }: { health?: HealthData; healthError: Error | null; connection: Connection }) {
  const openServer = (window as Window & { relayPreview?: { serverSettings?: () => void } }).relayPreview?.serverSettings;
  return <section className="settings-group" id="storage-info">
      <h3>저장소</h3>
      <WriteReview />
      <ErrorNotice id="global-error" error={healthError} />
      <div className="settings-row"><span>{health?.mode === "remote" ? "원격 서버" : "데이터베이스"}</span><code>{health?.mode === "remote" ? health.remote?.url : health?.databasePath ?? "확인 중…"}</code></div>
      <div className="settings-row"><span>연결</span><span className="settings-connection"><span className="connection-dot" data-state={connection} />{CONNECTION_LABEL[connection]}</span></div>
      <div className="settings-row"><span>모드</span><Badge variant="outline">{health?.mode === "remote" ? "원격" : "로컬"}</Badge>
        {openServer && <Button size="sm" variant="outline" onClick={openServer}>서버 설정</Button>}
      </div>
      {health?.mode === "remote" && health.remote?.deviceId && <DeviceName key={health.remote.deviceName} name={health.remote.deviceName ?? ""} />}
      {health?.remote && <div className="settings-row"><span>원격 연결</span><span>{health.remote.reachable ? `연결됨 (${health.remote.latencyMs ?? 0}ms)` : "연결 끊김"} · 대기 {health.remote.outbox.pending}건 · 실패 {health.remote.outbox.failed}건</span></div>}
      {health?.mode === "remote" && <div className="settings-row">
        <span>채팅 저장소</span>
        <Badge variant="outline">{health.storage?.chat === "central-postgres" ? "중앙 서버" : "이 PC"}</Badge>
        {openServer && health.storage?.chat !== "central-postgres" && <Button size="sm" variant="outline" onClick={openServer}>채팅 저장소 설정</Button>}
      </div>}
      <p className="settings-note">서버 설정에서 로컬 또는 원격을 선택하세요. 원격으로 연결하려면 서버 주소와 API 토큰이 필요합니다. Windows 트레이의 Relay 메뉴에서도 서버 설정을 열 수 있습니다.</p>
    </section>;
}

/** Windows 앱의 독바 분리 모드. 앱 밖에서는 보이지 않는다. */
function DockSettings() {
  const shell = useDesktopShell();
  if (!shell) return null;
  const toggle = (id: string, label: string, on: boolean, change: (on: boolean) => void) => <div className="settings-row settings-toggle">
    <label htmlFor={id}>{label}</label>
    <label className="planner-switch"><input type="checkbox" role="switch" id={id} checked={on} onChange={(event) => change(event.target.checked)} /><span aria-hidden="true" /></label>
  </div>;
  const dock = shell.mode === "dock";
  return <>
    {toggle("settings-dock-mode", "독바 분리 모드", dock, (on) => setDesktopShell({ mode: on ? "dock" : "desktop" }))}
    {dock && toggle("settings-dock-top", "독바를 항상 위에", shell.alwaysOnTop, (alwaysOnTop) => setDesktopShell({ alwaysOnTop }))}
    {dock && toggle("settings-dock-hide", "독바 자동 숨김", shell.autoHide, (autoHide) => setDesktopShell({ autoHide }))}
    {shell.panel && <div className="settings-row"><span>독바 설정</span><Button size="sm" variant="outline" onClick={openDockSettings}>독바 설정 열기…</Button></div>}
    <p className="settings-note">Relay 화면 없이 독바만 바탕화면에 띄우고, 앱을 저마다의 창으로 엽니다. 독바 끝의 Relay 단추에서 되돌립니다.</p>
  </>;
}

/** 브라우저 모드의 연결 정보와 로그아웃. 로그인 정보는 이 브라우저에 암호화해 두었다(lib/credentials.ts). */
function BrowserAccount({ health, healthError, connection }: { health?: HealthData; healthError: Error | null; connection: Connection }) {
  const login = currentCredentials();
  const [leaving, setLeaving] = useState(false);
  const [pc, setPc] = useState(login?.pc ?? "");
  const client = useQueryClient();
  // 파일 탐색기의 `이 PC` 자리에 보이고 채팅을 맡을 PC. 그 PC에서 Relay가 원격 모드로 켜져 있어야 한다.
  const pcs = useQuery({ queryKey: ["relay", "/api/v1/pcs"], refetchInterval: 10_000, retry: false, queryFn: async ({ signal }) => {
    const response = await fetch("/api/v1/pcs", { cache: "no-store", signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json() as { items: PcInfo[] }).items;
  } });
  async function choosePc(value: string) {
    if (!login) return;
    setPc(value);
    const { pc: _previous, ...rest } = login;
    const next = value ? { ...rest, pc: value } : rest;
    await saveCredentials(next);
    activateCredentials(next);
    void useChat.getState().reset();
    await client.invalidateQueries();
  }
  return <section className="settings-group" id="storage-info">
    <h3>원격 연결</h3>
    <ErrorNotice id="global-error" error={healthError} />
    <div className="settings-row"><span>Relay 주소</span><code>{login?.url ?? health?.remote?.url ?? "—"}</code></div>
    {login?.user && <div className="settings-row"><span>사용자</span><span>{login.user}{login.tokenName ? ` · 토큰 ${login.tokenName}` : ""}</span></div>}
    <div className="settings-row"><span>연결</span><span className="settings-connection"><span className="connection-dot" data-state={connection} />{CONNECTION_LABEL[connection]}{health?.remote?.reachable && health.remote.latencyMs !== undefined ? ` (${health.remote.latencyMs}ms)` : ""}</span></div>
    <div className="settings-row"><span>서버 버전</span><span>{health?.appVersion ? `v${health.appVersion}` : "—"}</span></div>
    <div className="settings-row"><span>모드</span><Badge variant="outline">브라우저</Badge></div>
    <div className="settings-row">
      <label htmlFor="settings-pc">파일과 채팅을 쓸 PC</label>
      <NativeSelect id="settings-pc" size="sm" value={pc} onChange={(event) => void choosePc(event.target.value)}>
        <NativeSelectOption value="">자동 (연결된 PC)</NativeSelectOption>
        {(pcs.data ?? []).map((item) => <NativeSelectOption key={item.id} value={item.id}>{item.name}{!item.online ? " · 꺼짐" : item.chat === false ? " · 연결됨(파일만)" : " · 연결됨"}</NativeSelectOption>)}
      </NativeSelect>
    </div>
    <div className="settings-row"><span>로그인</span><Button id="browser-logout" size="sm" variant="outline" disabled={leaving}
      onClick={() => { setLeaving(true); void signOut("로그아웃했습니다. 이 브라우저에 저장한 토큰을 지웠습니다.", true); }}><LogOut />로그아웃</Button></div>
    <p className="settings-note">이 화면은 원격 Relay에 바로 연결합니다. 토큰과 주소는 이 브라우저에만 암호화해 두고(AES-GCM, 키는 꺼낼 수 없는 형태로 IndexedDB에 보관), 로그아웃하면 둘 다 지웁니다. 고른 PC에서 Relay가 원격 모드로 켜져 있으면 그 PC의 파일이 파일 탐색기의 이 PC 자리에 보이고, 새 봇도 그 PC에 만듭니다. 중앙 채팅을 사용하는 PC끼리는 채팅 공유를 켜 두면 다른 PC의 봇도 함께 보입니다. 원격 서버 파일은 원격 서버 드라이브에 보입니다. 기본 앱으로 열기·시스템 클립보드 같은 Windows 연동은 그 PC 앞에서만 됩니다.</p>
  </section>;
}

/** 지금 열려 있는 창과 브라우저의 웹앱 설치 여부는 별개다. */
function AppSettings() {
  const prompt = useInstall((state) => state.prompt);
  const mode = useInstall((state) => state.mode);
  const installed = useInstall((state) => state.installed);
  const install = useInstall((state) => state.install);
  const desktop = nativeDesktop();
  return <section className="settings-group" id="app-settings">
    <h3>앱</h3>
    <div className="settings-row">
      <span>실행 환경</span>
      <span className="app-install-state"><img src={relayIcon} alt="" />{runningIn(mode)}</span>
      {!desktop && mode === "browser" && !installed && prompt && <Button size="sm" variant="outline" onClick={() => void install()}><Download />앱으로 설치</Button>}
    </div>
    {!desktop && <p className="settings-note">{mode !== "browser" ? `작업 표시줄과 시작 메뉴에서 바로 엽니다. ${browserMode ? "원격 Relay에 잠시 닿지 않아도 창은 열리고, 다시 닿으면 저절로 이어집니다." : "서버가 꺼져 있어도 창은 열리고, relay web --headless로 서버를 켜면 저절로 다시 연결됩니다."}`
      : installed ? "웹앱을 설치했습니다. 시작 메뉴나 작업 표시줄에서 Relay를 여세요. 이 탭은 닫아도 됩니다."
      : prompt ? `브라우저 탭 없이 별도 창으로 열고, 작업 표시줄과 시작 메뉴에서 바로 실행합니다. ${browserMode ? "원격 Relay에 잠시 닿지 않아도 창은 열립니다." : "서버가 꺼져 있어도 창은 열리고 서버를 켜면 다시 연결됩니다."}`
      : "Chrome·Edge 주소 표시줄의 앱 설치 아이콘이나 브라우저 메뉴의 ‘앱 설치’로 설치합니다. 이미 설치했다면 같은 자리의 ‘앱에서 열기’를 누릅니다."}</p>}
  </section>;
}

/** macOS 배경화면 패널처럼 16:9 견본을 격자로 늘어놓는다. 고른 것은 시스템 블루 링, 낮과 밤 견본은 낮·밤을 대각선으로 나눠 보여 주고,
 *  내 사진은 여러 장을 넣어 두고 견본 모서리의 ×로 한 장씩 지운다. */
function WallpaperSettings() {
  const mobile = useMobileApp() !== null;
  const wallpaper = displayedWallpaper(useUI((state) => state.wallpaper), mobile);
  const setWallpaper = useUI((state) => state.setWallpaper);
  const images = useUI((state) => state.customImages);
  const addCustomImage = useUI((state) => state.addCustomImage);
  const removeCustomImage = useUI((state) => state.removeCustomImage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tile = (choice: WallpaperChoice, label: string, thumb: ReactNode, onRemove?: () => void) =>
    <div key={`${choice.kind}-${"id" in choice ? choice.id : ""}`} className="wallpaper-tile">
      <button type="button" role="radio" aria-checked={sameChoice(wallpaper, choice)} className="wallpaper-choice" onClick={() => setWallpaper(choice)}>
        <span className="wallpaper-thumb">{thumb}</span><span className="wallpaper-label">{label}</span>
      </button>
      {onRemove && <button type="button" className="wallpaper-remove" aria-label={`${label} 지우기`} onClick={onRemove}><X aria-hidden="true" /></button>}
    </div>;

  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length) return;
    setBusy(true); setError(null);
    const failures: string[] = [];
    try {
      for (const file of files) {
        if (useUI.getState().customImages.length >= MAX_CUSTOM_IMAGES) { failures.push(`내 사진은 ${MAX_CUSTOM_IMAGES}장까지 둘 수 있습니다.`); break; }
        try {
          const blob = await prepareImage(file);
          const saved = await storeCustomImage(blob, imageLabel(file));
          addCustomImage({ id: saved.id, name: saved.name, url: URL.createObjectURL(blob) });
          setWallpaper({ kind: "custom", id: saved.id });
        } catch (failure) { failures.push(`${file.name}: ${failure instanceof Error ? failure.message : "저장할 수 없습니다."}`); }
      }
    } finally { setBusy(false); }
    if (failures.length) setError(failures.join(" "));
  }
  async function remove(id: string) {
    await deleteCustomImage(id);
    removeCustomImage(id);
    const current = useUI.getState().wallpaper;
    if (current.kind === "custom" && current.id === id) setWallpaper(displayedWallpaper(DEFAULT_WALLPAPER, mobile));
  }

  return <section className="settings-group" id="wallpaper-settings">
    <h3>{mobile ? "배경화면" : "바탕화면"}</h3>
    {mobile && <GlassControls />}
    <div className="wallpaper-picker" role="radiogroup" aria-label="바탕화면">
      {tile({ kind: "dynamic" }, "낮과 밤", <><img src="/wallpaper-light.jpg" alt="" data-layer="light" /><img src="/wallpaper-dark.jpg" alt="" data-layer="dark" /></>)}
      {PRESETS.map((preset) => tile({ kind: "preset", id: preset.id }, preset.label, <img src={presetUrl(preset.id)} alt="" loading="lazy" />))}
      {COLORS.map((color) => tile({ kind: "color", id: color.id }, color.label, <span className="wallpaper-swatch" data-color={color.id} />))}
      {images.map((image) => tile({ kind: "custom", id: image.id }, image.name, <img src={image.url} alt="" />, () => void remove(image.id)))}
      <label className="wallpaper-choice wallpaper-tile-add" data-busy={busy ? "" : undefined}>
        <input id="wallpaper-file" type="file" accept="image/*" multiple onChange={pick} disabled={busy} />
        <span className="wallpaper-thumb"><Plus aria-hidden="true" /></span><span className="wallpaper-label">{busy ? "저장 중…" : "사진 추가…"}</span>
      </label>
    </div>
    {error && <p className="settings-note settings-error" role="alert">{error}</p>}
    <p className="settings-note">{!mobile && "기본은 그래파이트입니다. "}낮과 밤은 테마에 따라 낮·밤 사진이 바뀝니다. 내 사진은 {MAX_CUSTOM_IMAGES}장까지 이 브라우저에만 저장되며 서버로 보내지 않습니다. 견본 모서리의 ×로 지웁니다.</p>
  </section>;
}
