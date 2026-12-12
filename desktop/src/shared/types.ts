/** 메인·프리로드·마법사 화면이 함께 쓰는 모양. relay.exe의 config.json(schemaVersion 2)과 같다. */

export type Mode = "local" | "remote";

export interface RemoteConfig {
  /** https://relay.example.com 처럼 스킴을 포함한 주소. 끝 /는 없다. */
  url: string;
  token: string;
  deviceId: string | null;
  deviceName: string;
}

/** 화면 모드. desktop은 본 창 하나에 바탕화면을 그리고, dock은 본 창 없이 독바만 띄운다. */
export type ShellKind = "desktop" | "dock";
export type DockSide = "bottom" | "top" | "left" | "right";
/** 독바 설정. 없는 값은 기본값이다(main/dock-look.ts의 DOCK_DEFAULTS). */
export interface DockSettings {
  /** 늘 다른 창 위에 둔다. */
  alwaysOnTop?: boolean;
  /** 쓰지 않을 때 화면 밖으로 숨긴다. */
  autoHide?: boolean;
  /** 독바를 둘 모니터. null이면 주 모니터다. */
  displayId?: number | null;
  /** 붙일 화면 가장자리 */
  side?: DockSide;
  /** 그 가장자리에서의 자리: 왼쪽(위) · 가운데 · 오른쪽(아래) */
  align?: "start" | "center" | "end";
  /** 화면 끝과의 사이(px) */
  gap?: number;
  /** 아이콘 크기(px) */
  size?: number;
  /** 포인터를 올렸을 때의 크기(%). 100이면 커지지 않는다. */
  magnify?: number;
  /** 바탕의 진하기(%) */
  fill?: number;
  /** 이름표 · 열린 앱의 점 · 누를 때 튀기기 */
  labels?: boolean; dots?: boolean; bounce?: boolean;
  /** 자동 숨김에서 나오고 숨는 빠르기 */
  speed?: "slow" | "normal" | "fast";
  /** 폴더를 펼치는 모양 */
  stack?: "grid" | "list";
  /** 독바에 놓지 않는 앱 */
  hidden?: string[];
}

/** 독바에 올려 둔 것. app은 폴더 안에만 있다. */
export type DockLeaf = { id: string; kind: "app"; app: string } | { id: string; kind: "file" | "folder"; name: string; path: string };
/** 앱과 바로 가기를 담는 폴더 */
export type DockGroup = { id: string; kind: "group"; name: string; items: DockLeaf[] };
export type DockPin = DockLeaf | DockGroup;

export interface DesktopConfig {
  /** 로그인 때 트레이로 조용히 시작 */
  autoLaunch: boolean;
  /** 창을 닫으면 종료하지 않고 트레이로 */
  keepServerRunning?: boolean; closeToTray: boolean;
  /** 없으면 desktop */
  shell?: ShellKind;
  dock?: DockSettings;
}

/** 기록을 어디에 두는지. relay.exe의 `relay storage`가 정하고 앱은 읽기만 한다(src/storage/profile.ts). */
export interface StorageProfile { profileVersion: 1; general: "pc-postgres" | "central-postgres"; chat: "pc-postgres" | "central-postgres"; storeId: string; epoch: number; localRuntime?: "managed" | "existing" }

export interface RelayConfig {
  schemaVersion: 1 | 2;
  webHost?: "127.0.0.1";
  webPort: number;
  retentionDays: number;
  mode?: Mode;
  remote?: RemoteConfig;
  storage?: StorageProfile;
  desktop?: DesktopConfig;
}

export type StepState = "ok" | "fail" | "skip" | "warn";
export interface TestStep { id: "reach" | "identity" | "auth" | "device" | "clock"; label: string; state: StepState; detail: string }
export interface ConnectionReport {
  ok: boolean;
  url: string;
  steps: TestStep[];
  latencyMs: number | null;
  server?: { appVersion: string; apiVersion: number; build: string; files: boolean; time: string };
  user?: { name: string; tokenName: string };
  device?: { id: string; name: string; created: boolean };
}

export interface RemoteStatus { reachable: boolean; latencyMs?: number; outbox: { pending: number; failed: number } }

export interface RelayStatus {
  dataDirectory: string;
  remote: RemoteStatus | null;
  /** relay.exe 웹 서버가 응답하는지 */
  running: boolean;
  /** 이 앱이 띄운 것이 아니라 이미 돌고 있던 서버인지 */
  external: boolean;
  url: string;
  pid: number | null;
  mode: Mode | null;
  remoteUrl: string | null;
  appVersion: string | null;
  build: string | null;
  /** 설치된 relay.exe 경로 */
  exe: string | null;
}

export interface MigrateResult { ok: boolean; output: string }

/** 메인 → 화면 */
export interface DesktopApi {
  getConfig(): Promise<RelayConfig>;
  setPort(port: number): Promise<RelayConfig>;
  installIntegration(kind: "hooks" | "skills"): Promise<MigrateResult>;
  flushOutbox(): Promise<MigrateResult>;
  openFolder(kind: "data" | "logs"): Promise<void>;
  /** 모드를 저장하고 relay.exe를 다시 띄운다. 원격이면 remote가 있어야 한다. */
  saveMode(input: { mode: Mode; remote?: RemoteConfig }): Promise<RelayConfig>;
  testConnection(input: { url: string; token: string; deviceName: string }): Promise<ConnectionReport>;
  getStatus(): Promise<RelayStatus>;
  restartRelay(): Promise<RelayStatus>;
  migrate(input: { dryRun: boolean }): Promise<MigrateResult>;
  setDesktop(input: Partial<DesktopConfig>): Promise<RelayConfig>;
  openMain(): Promise<void>;
  defaultDeviceName(): Promise<string>;
  onStatus(listener: (status: RelayStatus) => void): () => void;
}
