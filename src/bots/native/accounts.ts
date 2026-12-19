import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  AGENT_ACCOUNT_ID, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINES, SYSTEM_ACCOUNT_ID,
  type AccountLoginSession, type AgentAccount, type EngineAccountsView, type NativeBotEngine,
} from "@relay/core";
import { isStaging } from "../../environment";
import { RelayError } from "../../errors";
import { localDirectory, writeJson } from "../../storage/profile";
import { engineAccount, type EngineAccount } from "./binding";
import type { EngineCli } from "./catalog";

/**
 * 에이전트 다중 계정 저장소 및 격리 관리(Claude Code · Codex · Antigravity · Grok).
 *
 * - 저장 위치: `<dataDirectory>/local/accounts/` (로컬 전용, 원격 DB·브라우저로 토큰을 절대 보내지 않는다).
 * - Claude Code(`CLAUDE_CONFIG_DIR`), Codex(`CODEX_HOME`), Grok(`GROK_HOME`)은 스킬·설정·세션 폴더는
 *   사용자 기본 폴더와 연결하고 인증 파일만 계정별로 격리한다.
 * - Antigravity(`agy`)는 OS 자격 증명 저장소(`gemini:antigravity`)를 전역으로 쓰므로,
 *   현재 로그인 스냅샷을 OS 사용자 암호화(Windows DPAPI)로 저장해 두고 전환 시 OS 자격 증명을 교체한다.
 */

export type StoredAccount = {
  id: string;
  engine: NativeBotEngine;
  label: string;
  email?: string;
  accountKey?: string;
  plan?: string;
  createdAt: number;
  updatedAt: number;
};

type AccountRegistryFile = {
  schemaVersion: 1;
  selected: Partial<Record<NativeBotEngine, string>>;
  accounts: StoredAccount[];
};

export type AccountIdentity = {
  signedIn: boolean;
  email?: string;
  plan?: string;
  accountKey?: string;
};

/** OS 자격 증명 저장소 추상화(Antigravity 스냅샷 저장·복원). 시험에서 모의 객체로 교체할 수 있다. */
export interface OsCredentialStore {
  /** 현재 OS 자격 증명(`gemini:antigravity`)을 `file`에 저장한다. 없으면 false다. */
  snapshotAntigravity(file: string): boolean;
  /** `file`의 스냅샷을 OS 자격 증명(`gemini:antigravity`)에 복원한다. */
  restoreAntigravity(file: string): void;
}

export type AccountManagerOptions = {
  dataDirectory: string;
  userHome?: string;
  now?: () => number;
  resolveCli?: (engine: NativeBotEngine) => EngineCli;
  osStore?: OsCredentialStore;
  /** 시험용: 현재 OS의 Antigravity 로그인 상태(이메일)를 읽는 함수를 바꾼다. */
  readAntigravityStatus?: () => { signedIn: boolean; email?: string };
  /** 선택이나 목록이 바뀔 때 알린다(캐시 비우기·원격 동기화). */
  onChange?: (engine: NativeBotEngine) => void;
};

const LOCK_MS = 5_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const AGY_STATUS_TTL_MS = 15_000;
const AGY_CRED_TARGET = "gemini:antigravity";
const AGY_CRED_FILE = "credential.dat";
const isWin = process.platform === "win32";

const pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const newAccountId = () => `acc_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const stripAnsi = (value: string) => value.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

function readJsonSafe(file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch { return null; }
}

/** JWT의 페이로드(가운데 조각)를 네트워크 없이 로컬에서 디코드한다. */
function decodeJwtPayload(token: string | null): Record<string, unknown> | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const json = Buffer.from(parts[1]!.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8");
    const parsed: unknown = JSON.parse(json);
    return isRecord(parsed) ? parsed : null;
  } catch { return null; }
}

/** Claude Code의 인증 디렉터리에서 계정 메타데이터를 읽는다(토큰 원문은 돌려주지 않는다). */
export function probeClaudeDir(configDir: string, profileDir = configDir): AccountIdentity {
  const creds = readJsonSafe(path.join(configDir, ".credentials.json"));
  const oauth = isRecord(creds?.claudeAiOauth) ? creds.claudeAiOauth : null;
  const profile = readJsonSafe(path.join(profileDir, ".claude.json"));
  const account = isRecord(profile?.oauthAccount) ? profile.oauthAccount : null;
  const user = textOf(oauth?.accountUuid) ?? textOf(account?.accountUuid);
  const org = textOf(oauth?.organizationUuid) ?? textOf(account?.organizationUuid);
  const email = textOf(account?.emailAddress) ?? textOf(oauth?.email) ?? undefined;
  const plan = textOf(oauth?.subscriptionType) ?? textOf(account?.billingType) ?? undefined;
  const signedIn = Boolean(oauth?.accessToken || oauth?.refreshToken || user);
  const accountKey = user ? `${user}/${org ?? ""}` : email ?? undefined;
  return { signedIn, ...(email ? { email } : {}), ...(plan ? { plan } : {}), ...(accountKey ? { accountKey } : {}) };
}

/** Codex의 `CODEX_HOME`에서 계정 메타데이터를 읽는다. */
export function probeCodexDir(codexHome: string): AccountIdentity {
  const auth = readJsonSafe(path.join(codexHome, "auth.json"));
  if (!auth) return { signedIn: false };
  const tokens = isRecord(auth.tokens) ? auth.tokens : null;
  const payload = decodeJwtPayload(textOf(tokens?.id_token));
  const authClaim = isRecord(payload?.["https://api.openai.com/auth"]) ? payload["https://api.openai.com/auth"] as Record<string, unknown> : null;
  const email = textOf(payload?.email) ?? undefined;
  const plan = textOf(authClaim?.chatgpt_plan_type) ?? textOf(auth.auth_mode) ?? undefined;
  const accountId = textOf(tokens?.account_id) ?? textOf(authClaim?.chatgpt_account_id);
  const hasApiKey = Boolean(textOf(auth.OPENAI_API_KEY));
  const signedIn = Boolean(accountId || textOf(tokens?.access_token) || textOf(tokens?.refresh_token) || hasApiKey);
  const accountKey = accountId ?? email ?? (hasApiKey ? "api-key" : undefined);
  return { signedIn, ...(email ? { email } : {}), ...(plan ? { plan } : {}), ...(accountKey ? { accountKey } : {}) };
}

/** Grok의 `GROK_HOME`에서 계정 메타데이터를 읽는다. */
export function probeGrokDir(grokHome: string): AccountIdentity {
  const auth = readJsonSafe(path.join(grokHome, "auth.json"));
  if (!auth) return { signedIn: false };
  const first = Object.values(auth).find(isRecord);
  if (!first) return { signedIn: false };
  const user = textOf(first.user_id) ?? textOf(first.principal_id);
  const team = textOf(first.team_id);
  const email = textOf(first.email) ?? undefined;
  const plan = textOf(first.auth_mode) ?? undefined;
  const signedIn = Boolean(user || textOf(first.key) || textOf(first.refresh_token));
  const accountKey = user ? `${user}/${team ?? ""}` : email ?? undefined;
  return { signedIn, ...(email ? { email } : {}), ...(plan ? { plan } : {}), ...(accountKey ? { accountKey } : {}) };
}

/** `agy login --status` 출력에서 이메일을 꺼낸다. */
export function parseAntigravityStatus(output: string): { signedIn: boolean; email?: string } {
  const clean = stripAnsi(output).trim();
  const match = /Signed in as\s+([^\s(]+)/i.exec(clean);
  if (match?.[1]) return { signedIn: true, email: match[1].trim() };
  if (/Signed in/i.test(clean)) return { signedIn: true };
  return { signedIn: false };
}

/** Codex `config.toml`에 `cli_auth_credentials_store = "file"`이 최상단에 있도록 맞춘다. */
export function ensureCodexFileCredStore(toml: string): string {
  const line = 'cli_auth_credentials_store = "file"';
  if (/^\s*cli_auth_credentials_store\s*=/m.test(toml)) {
    return toml.replace(/^\s*cli_auth_credentials_store\s*=.*$/m, line);
  }
  return toml.trim() ? `${line}\n${toml}` : `${line}\n`;
}

/** Windows Credential Manager + DPAPI(CurrentUser)를 직접 파일로 저장/복원한다(비밀값이 표준 출력이나 인자에 남지 않는다). */
const WIN_CRED_CS = `
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
public class RelayWinCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize; public IntPtr CredentialBlob; public uint Persist;
    public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr cred);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWrite(ref CREDENTIAL cred, uint flags);
  [DllImport("advapi32.dll")] public static extern void CredFree(IntPtr cred);
  public static bool Snapshot(string target, string file) {
    IntPtr ptr;
    if (!CredRead(target, 1, 0, out ptr)) return false;
    try {
      var c = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
      byte[] raw = new byte[c.CredentialBlobSize];
      if (c.CredentialBlobSize > 0) Marshal.Copy(c.CredentialBlob, raw, 0, (int)c.CredentialBlobSize);
      byte[] enc = ProtectedData.Protect(raw, null, DataProtectionScope.CurrentUser);
      File.WriteAllBytes(file, enc);
      return true;
    } finally { CredFree(ptr); }
  }
  public static bool Restore(string target, string userName, string file) {
    byte[] enc = File.ReadAllBytes(file);
    byte[] raw = ProtectedData.Unprotect(enc, null, DataProtectionScope.CurrentUser);
    IntPtr blob = Marshal.AllocHGlobal(raw.Length);
    try {
      if (raw.Length > 0) Marshal.Copy(raw, 0, blob, raw.Length);
      var c = new CREDENTIAL {
        Flags = 0, Type = 1, TargetName = target, Comment = null,
        CredentialBlobSize = (uint)raw.Length, CredentialBlob = blob,
        Persist = 2, AttributeCount = 0, Attributes = IntPtr.Zero,
        TargetAlias = null, UserName = userName
      };
      return CredWrite(ref c, 0);
    } finally { Marshal.FreeHGlobal(blob); }
  }
}
`;

export function createOsCredentialStore(): OsCredentialStore {
  // Windows 자격 증명은 홈 폴더와 상관없이 하나다. 시험 환경이 평소 쓰는 로그인을 읽거나 바꾸지 않는다.
  if (isStaging()) return { snapshotAntigravity: () => false, restoreAntigravity: () => { throw new RelayError("TRIAL_BLOCKED", "시험 환경에서는 Antigravity 계정을 바꾸지 않습니다.", 2, 409); } };
  return {
    snapshotAntigravity(file: string): boolean {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      if (process.platform === "win32") {
        const script = `Add-Type -AssemblyName System.Security; Add-Type -TypeDefinition @'\n${WIN_CRED_CS}\n'@ -ReferencedAssemblies System.Security; if ([RelayWinCred]::Snapshot($env:RELAY_CRED_TARGET, $env:RELAY_CRED_FILE)) { exit 0 } else { exit 3 }`;
        const run = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
          env: { ...process.env, RELAY_CRED_TARGET: AGY_CRED_TARGET, RELAY_CRED_FILE: file },
          stdio: "ignore", windowsHide: true, timeout: 15_000,
        });
        return run.status === 0 && existsSync(file);
      }
      if (process.platform === "darwin") {
        const run = spawnSync("security", ["find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"], { encoding: "utf8", timeout: 10_000 });
        if (run.status !== 0 || !run.stdout) return false;
        writeFileSync(file, run.stdout.replace(/\r?\n$/, ""), { encoding: "utf8", mode: 0o600 });
        return true;
      }
      const run = spawnSync("secret-tool", ["lookup", "service", "gemini", "username", "antigravity"], { encoding: "utf8", timeout: 10_000 });
      if (run.status !== 0 || !run.stdout) return false;
      writeFileSync(file, run.stdout, { encoding: "utf8", mode: 0o600 });
      return true;
    },
    restoreAntigravity(file: string): void {
      if (!existsSync(file)) throw new RelayError("NOT_FOUND", "저장된 Antigravity 자격 증명 파일이 없습니다.", 3, 404);
      if (process.platform === "win32") {
        const script = `Add-Type -AssemblyName System.Security; Add-Type -TypeDefinition @'\n${WIN_CRED_CS}\n'@ -ReferencedAssemblies System.Security; if ([RelayWinCred]::Restore($env:RELAY_CRED_TARGET, 'antigravity', $env:RELAY_CRED_FILE)) { exit 0 } else { exit 1 }`;
        const run = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
          env: { ...process.env, RELAY_CRED_TARGET: AGY_CRED_TARGET, RELAY_CRED_FILE: file },
          stdio: "ignore", windowsHide: true, timeout: 15_000,
        });
        if (run.status !== 0) throw new RelayError("INTERNAL_ERROR", "Windows 자격 증명 저장소에 Antigravity 계정을 복원하지 못했습니다.", 5, 500);
        return;
      }
      const secret = readFileSync(file, "utf8");
      if (process.platform === "darwin") {
        const run = spawnSync("security", ["add-generic-password", "-U", "-s", "gemini", "-a", "antigravity", "-w", secret], { stdio: "ignore", timeout: 10_000 });
        if (run.status !== 0) throw new RelayError("INTERNAL_ERROR", "macOS 키체인에 Antigravity 계정을 복원하지 못했습니다.", 5, 500);
        return;
      }
      const run = spawnSync("secret-tool", ["store", "--label=Antigravity", "service", "gemini", "username", "antigravity"], { input: secret, stdio: ["pipe", "ignore", "ignore"], timeout: 10_000 });
      if (run.status !== 0) throw new RelayError("INTERNAL_ERROR", "Linux 자격 증명 저장소에 Antigravity 계정을 복원하지 못했습니다.", 5, 500);
    },
  };
}

/** 로그인 출력에서 브라우저 URL과 장치 코드를 추출한다. */
export function parseLoginHints(output: string): { url?: string; code?: string } {
  const clean = stripAnsi(output);
  const url = /https?:\/\/[^\s"'<>)\]]+/i.exec(clean)?.[0]?.replace(/[.,;:]+$/, "");
  const code =
    /(?:enter(?:\s+the)?\s+code|verification\s+code|one-time\s+code|user\s+code|code)\s*[:\-]?\s*([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/i.exec(clean)?.[1]
    ?? /\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/.exec(clean)?.[1];
  return { ...(url ? { url } : {}), ...(code ? { code } : {}) };
}

function linkDirIfMissing(source: string, target: string) {
  if (!existsSync(source) || existsSync(target)) return;
  try {
    lstatSync(target);
    return;
  } catch { /* 대상이 아직 없다 */ }
  try {
    symlinkSync(source, target, isWin ? "junction" : "dir");
  } catch { /* 권한·파일시스템 제약 시 건너뛴다 */ }
}

function copyFileIfMissing(source: string, target: string) {
  if (!existsSync(source) || existsSync(target)) return;
  try { copyFileSync(source, target); } catch { /* 복사할 수 없으면 건너뛴다 */ }
}

export class AccountManager {
  readonly root: string;
  private readonly registryFile: string;
  private readonly osStore: OsCredentialStore;
  private agyStatusCache: { at: number; value: { signedIn: boolean; email?: string } } | null = null;
  private readonly logins = new Map<NativeBotEngine, { session: AccountLoginSession; child?: ChildProcess; timer?: ReturnType<typeof setTimeout>; tempDir?: string }>();

  constructor(private readonly options: AccountManagerOptions) {
    this.root = path.join(localDirectory(options.dataDirectory), "accounts");
    this.registryFile = path.join(this.root, "registry.json");
    this.osStore = options.osStore ?? createOsCredentialStore();
  }

  private get home() { return this.options.userHome ?? process.env.RELAY_USER_HOME?.trim() ?? homedir(); }
  private now() { return (this.options.now ?? Date.now)(); }

  accountDir(engine: NativeBotEngine, accountId: string): string {
    return path.join(this.root, engine, accountId);
  }

  private readRegistry(): AccountRegistryFile {
    for (let turn = 0; ; turn += 1) {
      try {
        const parsed = JSON.parse(readFileSync(this.registryFile, "utf8")) as Partial<AccountRegistryFile>;
        if (parsed.schemaVersion === 1 && Array.isArray(parsed.accounts)) {
          return { schemaVersion: 1, selected: isRecord(parsed.selected) ? parsed.selected as AccountRegistryFile["selected"] : {}, accounts: parsed.accounts };
        }
        return { schemaVersion: 1, selected: {}, accounts: [] };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return { schemaVersion: 1, selected: {}, accounts: [] };
        if (turn >= 5) return { schemaVersion: 1, selected: {}, accounts: [] };
        pause(20);
      }
    }
  }

  private mutate<T>(action: (data: AccountRegistryFile) => { data: AccountRegistryFile; result: T }): T {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const lock = path.join(this.root, "registry.lock");
    const deadline = Date.now() + LOCK_MS;
    for (;;) {
      try { mkdirSync(lock); break; } catch {
        try { if (Date.now() - statSync(lock).mtimeMs > LOCK_MS) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
        if (Date.now() > deadline) throw new RelayError("DB_BUSY", "계정 정보를 다른 곳에서 고치는 중입니다. 잠시 뒤 다시 해 주세요.", 5, 503);
        pause(25);
      }
    }
    try {
      const current = structuredClone(this.readRegistry());
      const { data, result } = action(current);
      writeJson(this.registryFile, data);
      return result;
    } finally { rmSync(lock, { recursive: true, force: true }); }
  }

  /** 계정별 격리 폴더를 준비한다. 스킬·설정·세션은 사용자 기본 폴더와 공유하고 인증 파일만 분리한다. */
  prepareAccountDir(engine: NativeBotEngine, accountId: string): string {
    const dir = this.accountDir(engine, accountId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (engine === "claude") {
      const src = path.join(this.home, ".claude");
      for (const folder of ["skills", "plugins", "agents", "commands", "projects", "themes", "hooks"]) {
        linkDirIfMissing(path.join(src, folder), path.join(dir, folder));
      }
      for (const file of ["settings.json", "keybindings.json", "CLAUDE.md"]) {
        copyFileIfMissing(path.join(src, file), path.join(dir, file));
      }
    } else if (engine === "codex") {
      const src = path.join(this.home, ".codex");
      for (const folder of ["skills", "rules", "sessions", "agents", "plugins", "memories", "memories_v2"]) {
        linkDirIfMissing(path.join(src, folder), path.join(dir, folder));
      }
      for (const file of ["hooks.json", "AGENTS.md", "models_cache.json"]) {
        copyFileIfMissing(path.join(src, file), path.join(dir, file));
      }
      const configPath = path.join(dir, "config.toml");
      if (!existsSync(configPath)) {
        const base = existsSync(path.join(src, "config.toml")) ? readFileSync(path.join(src, "config.toml"), "utf8") : "";
        writeFileSync(configPath, ensureCodexFileCredStore(base), { encoding: "utf8", mode: 0o600 });
      }
    } else if (engine === "grok") {
      const src = path.join(this.home, ".grok");
      for (const folder of ["skills", "sessions", "rules", "hooks", "installed-plugins", "memory", "bundled", "bin"]) {
        linkDirIfMissing(path.join(src, folder), path.join(dir, folder));
      }
      for (const file of ["config.toml", "trusted_folders.toml", "models_cache.json"]) {
        copyFileIfMissing(path.join(src, file), path.join(dir, file));
      }
    }
    return dir;
  }

  /** 현재 OS에 로그인된 Antigravity 이메일을 읽는다. */
  private readAgyOsStatus(fresh = false): { signedIn: boolean; email?: string } {
    const at = this.now();
    if (!fresh && this.agyStatusCache && at - this.agyStatusCache.at < AGY_STATUS_TTL_MS) return this.agyStatusCache.value;
    let value: { signedIn: boolean; email?: string };
    if (this.options.readAntigravityStatus) {
      value = this.options.readAntigravityStatus();
    } else {
      const cli = this.options.resolveCli?.("antigravity");
      if (!cli?.path) value = { signedIn: false };
      else {
        const run = spawnSync(cli.path, [...(cli.prefix ?? []), "login", "--status"], { encoding: "utf8", windowsHide: true, timeout: 10_000 });
        value = parseAntigravityStatus(`${run.stdout ?? ""}\n${run.stderr ?? ""}`);
      }
    }
    this.agyStatusCache = { at, value };
    return value;
  }

  private probeSystem(engine: NativeBotEngine): AccountIdentity {
    if (engine === "claude") return probeClaudeDir(path.join(this.home, ".claude"), this.home);
    if (engine === "codex") return probeCodexDir(path.join(this.home, ".codex"));
    if (engine === "grok") return probeGrokDir(path.join(this.home, ".grok"));
    const agy = this.readAgyOsStatus();
    return { signedIn: agy.signedIn, ...(agy.email ? { email: agy.email, accountKey: agy.email } : {}) };
  }

  private probeManaged(account: StoredAccount): AccountIdentity {
    const dir = this.accountDir(account.engine, account.id);
    if (account.engine === "claude") return probeClaudeDir(dir, dir);
    if (account.engine === "codex") return probeCodexDir(dir);
    if (account.engine === "grok") return probeGrokDir(dir);
    const exists = existsSync(path.join(dir, AGY_CRED_FILE));
    return { signedIn: exists, ...(account.email ? { email: account.email, accountKey: account.email } : {}) };
  }

  /** 이 에이전트의 현재 선택된 전역 활성 계정 ID(`"system"` 또는 `"acc_..."`). */
  selectedId(engine: NativeBotEngine): string {
    const reg = this.readRegistry();
    const id = reg.selected[engine];
    if (!id || id === SYSTEM_ACCOUNT_ID) return SYSTEM_ACCOUNT_ID;
    return reg.accounts.some((item) => item.engine === engine && item.id === id) ? id : SYSTEM_ACCOUNT_ID;
  }

  /** 이 에이전트의 현재 활성 계정 표시 이름. */
  activeAccountLabel(engine: NativeBotEngine): { id: string; label: string } {
    const reg = this.readRegistry();
    const id = this.selectedId(engine);
    if (id === SYSTEM_ACCOUNT_ID) {
      const sys = this.probeSystem(engine);
      return { id: SYSTEM_ACCOUNT_ID, label: sys.email ? `시스템 기본 (${sys.email})` : "시스템 기본" };
    }
    const found = reg.accounts.find((item) => item.engine === engine && item.id === id);
    return { id, label: found?.label ?? found?.email ?? id };
  }

  /** Inventory 탐색은 계정 폴더·링크·설정 사본을 만들지 않는다. */
  inventoryProfile(engine: NativeBotEngine, account?: string) {
    const id = account ?? this.selectedId(engine);
    const env: Record<string,string> = {};
    if (id !== SYSTEM_ACCOUNT_ID && engine !== "antigravity") {
      if (!this.readRegistry().accounts.some(a => a.engine === engine && a.id === id)) throw new RelayError("INVALID_ARGUMENT", "연결 계정을 확인하세요.");
      const key = engine === "claude" ? "CLAUDE_CONFIG_DIR" : engine === "codex" ? "CODEX_HOME" : "GROK_HOME";
      env[key] = this.accountDir(engine, id);
    }
    return { id, env };
  }

  /** 실행 시 에이전트 CLI에 넘길 계정 격리 환경 변수. `accountId`를 생략하면 전역 활성 계정을 쓴다. */
  envFor(engine: NativeBotEngine, accountId?: string): Record<string, string> {
    const id = accountId ?? this.selectedId(engine);
    if (id === SYSTEM_ACCOUNT_ID || engine === "antigravity") return {};
    const reg = this.readRegistry();
    if (!reg.accounts.some((item) => item.engine === engine && item.id === id)) return {};
    const dir = this.prepareAccountDir(engine, id);
    if (engine === "claude") return { CLAUDE_CONFIG_DIR: dir };
    if (engine === "codex") return { CODEX_HOME: dir };
    if (engine === "grok") return { GROK_HOME: dir };
    return {};
  }

  /** 원격 저장소(PostgreSQL)와 세션 스코프를 맞출 때 쓰는 계정 요약값. */
  accountScope(engine: NativeBotEngine): EngineAccount {
    if (engine === "antigravity") {
      const reg = this.readRegistry();
      const id = this.selectedId("antigravity");
      const saved = id !== SYSTEM_ACCOUNT_ID ? reg.accounts.find((item) => item.id === id) : undefined;
      const email = saved?.email ?? this.readAgyOsStatus().email;
      return engineAccount("antigravity", { antigravityKey: email ?? saved?.id ?? null });
    }
    const env = this.envFor(engine);
    return engineAccount(engine, { env });
  }

  /** 에이전트 하나의 계정 목록과 활성 상태. */
  view(engine: NativeBotEngine): EngineAccountsView {
    const reg = this.readRegistry();
    const selectedId = this.selectedId(engine);
    const sys = this.probeSystem(engine);
    const agyEmail = engine === "antigravity" ? sys.email?.toLowerCase() : undefined;
    const managed = reg.accounts
      .filter((item) => item.engine === engine)
      .map((item): AgentAccount => {
        const probed = this.probeManaged(item);
        const email = probed.email ?? item.email;
        const plan = probed.plan ?? item.plan;
        return {
          id: item.id,
          engine,
          label: item.label || email || item.id,
          ...(email ? { email } : {}),
          ...(plan ? { plan } : {}),
          active: selectedId === item.id,
          signedIn: probed.signedIn,
          ...(engine === "antigravity" && agyEmail && email ? { currentOs: email.toLowerCase() === agyEmail } : {}),
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        };
      });
    const systemAccount: AgentAccount = {
      id: SYSTEM_ACCOUNT_ID,
      engine,
      label: "시스템 기본",
      ...(sys.email ? { email: sys.email } : {}),
      ...(sys.plan ? { plan: sys.plan } : {}),
      system: true,
      active: selectedId === SYSTEM_ACCOUNT_ID,
      signedIn: sys.signedIn,
      ...(engine === "antigravity" ? { currentOs: !managed.some((item) => item.currentOs) && sys.signedIn } : {}),
    };
    const activeLogin = this.logins.get(engine)?.session ?? null;
    return {
      engine,
      selectedId,
      globalSwitch: engine === "antigravity",
      ...(activeLogin ? { login: activeLogin } : {}),
      accounts: [systemAccount, ...managed],
    };
  }

  /** 4종 에이전트 전체 또는 지정한 에이전트의 계정 목록. */
  list(engine?: NativeBotEngine): EngineAccountsView[] {
    return (engine ? [engine] : [...NATIVE_BOT_ENGINES]).map((item) => this.view(item));
  }

  /** ID, 이메일, 이름 또는 `system`으로 계정을 찾는다. 겹치면 ID를 요구한다. */
  private resolve(reg: AccountRegistryFile, engine: NativeBotEngine, selector: string): StoredAccount | "system" {
    const q = selector.trim();
    if (q.toLowerCase() === SYSTEM_ACCOUNT_ID) return SYSTEM_ACCOUNT_ID;
    const pool = reg.accounts.filter((item) => item.engine === engine);
    const byId = pool.find((item) => item.id === q);
    if (byId) return byId;
    const lower = q.toLowerCase();
    const matches = pool.filter((item) =>
      item.email?.toLowerCase() === lower
      || item.label.toLowerCase() === lower
      || (q.length >= 6 && item.id.startsWith(q)));
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) {
      throw new RelayError("INVALID_ARGUMENT", `계정이 여럿과 겹칩니다. ID로 지정하세요: ${q}`, 2, 400, { matches: matches.map((item) => item.id) });
    }
    throw new RelayError("NOT_FOUND", `${NATIVE_BOT_ENGINE_LABELS[engine]} 계정을 찾을 수 없습니다: ${q}`, 3, 404);
  }

  /** 전역 활성 계정을 전환한다(Orca와 동일). Antigravity는 OS 전역 자격 증명을 교체한다. */
  select(engine: NativeBotEngine, selector: string): EngineAccountsView {
    const reg = this.readRegistry();
    const target = this.resolve(reg, engine, selector);
    const targetId = target === SYSTEM_ACCOUNT_ID ? SYSTEM_ACCOUNT_ID : target.id;
    if (engine === "antigravity" && target !== SYSTEM_ACCOUNT_ID) {
      // 전환 전에 현재 OS에 로그인된 저장 계정의 스냅샷을 최신 토큰으로 갱신해 둔다.
      const currentOs = this.readAgyOsStatus(true);
      if (currentOs.signedIn && currentOs.email) {
        const existing = reg.accounts.find((item) => item.engine === "antigravity" && item.email?.toLowerCase() === currentOs.email!.toLowerCase());
        if (existing && existing.id !== target.id) {
          try { this.osStore.snapshotAntigravity(path.join(this.accountDir("antigravity", existing.id), AGY_CRED_FILE)); } catch { /* 기존 스냅샷 유지 */ }
        }
      }
      this.osStore.restoreAntigravity(path.join(this.accountDir("antigravity", target.id), AGY_CRED_FILE));
      this.agyStatusCache = null;
    } else if (target !== SYSTEM_ACCOUNT_ID) {
      this.prepareAccountDir(engine, target.id);
    }
    this.mutate((data) => {
      if (targetId === SYSTEM_ACCOUNT_ID) delete data.selected[engine];
      else data.selected[engine] = targetId;
      return { data, result: undefined };
    });
    this.options.onChange?.(engine);
    return this.view(engine);
  }

  /** 현재 시스템/OS 로그인을 관리 계정 스냅샷으로 저장한다. */
  snapshotCurrent(engine: NativeBotEngine, options: { label?: string; select?: boolean } = {}): { account: AgentAccount; engine: EngineAccountsView } {
    const at = this.now();
    const sys = engine === "antigravity"
      ? (() => { const s = this.readAgyOsStatus(true); return { signedIn: s.signedIn, ...(s.email ? { email: s.email, accountKey: s.email } : {}) }; })()
      : this.probeSystem(engine);
    if (!sys.signedIn) {
      throw new RelayError("CONFLICT", `${NATIVE_BOT_ENGINE_LABELS[engine]}의 현재 시스템 로그인을 찾지 못했습니다. 먼저 로그인해 주세요.`, 2, 409);
    }
    const existing = sys.accountKey
      ? this.readRegistry().accounts.find((item) => item.engine === engine && item.accountKey && item.accountKey.toLowerCase() === sys.accountKey!.toLowerCase())
      : undefined;
    const id = existing?.id ?? newAccountId();
    const dir = this.prepareAccountDir(engine, id);
    try {
      if (engine === "claude") {
        const creds = path.join(this.home, ".claude", ".credentials.json");
        if (!existsSync(creds)) throw new RelayError("CONFLICT", "Claude Code 인증 파일(.credentials.json)을 찾을 수 없습니다.", 2, 409);
        copyFileSync(creds, path.join(dir, ".credentials.json"));
        copyFileIfMissing(path.join(this.home, ".claude.json"), path.join(dir, ".claude.json"));
      } else if (engine === "codex") {
        const auth = path.join(this.home, ".codex", "auth.json");
        if (!existsSync(auth)) throw new RelayError("CONFLICT", "Codex 인증 파일(auth.json)을 찾을 수 없습니다.", 2, 409);
        copyFileSync(auth, path.join(dir, "auth.json"));
      } else if (engine === "grok") {
        const auth = path.join(this.home, ".grok", "auth.json");
        if (!existsSync(auth)) throw new RelayError("CONFLICT", "Grok 인증 파일(auth.json)을 찾을 수 없습니다.", 2, 409);
        copyFileSync(auth, path.join(dir, "auth.json"));
      } else {
        const ok = this.osStore.snapshotAntigravity(path.join(dir, AGY_CRED_FILE));
        if (!ok) throw new RelayError("CONFLICT", "OS 자격 증명 저장소에서 Antigravity 로그인을 읽지 못했습니다.", 2, 409);
      }
    } catch (error) {
      if (!existing) rmSync(dir, { recursive: true, force: true });
      throw error;
    }
    const stored = this.upsertAccount(engine, id, sys, options.label, options.select !== false, at);
    this.options.onChange?.(engine);
    const view = this.view(engine);
    const account = view.accounts.find((item) => item.id === stored.id)!;
    return { account, engine: view };
  }

  private upsertAccount(engine: NativeBotEngine, id: string, identity: AccountIdentity, label: string | undefined, select: boolean, at: number): StoredAccount {
    return this.mutate((data) => {
      const idx = data.accounts.findIndex((item) => item.engine === engine && item.id === id);
      const prev = idx >= 0 ? data.accounts[idx] : undefined;
      const next: StoredAccount = {
        id,
        engine,
        label: label ?? prev?.label ?? identity.email ?? `${NATIVE_BOT_ENGINE_LABELS[engine]} 계정 ${data.accounts.filter((item) => item.engine === engine).length + 1}`,
        ...(identity.email ?? prev?.email ? { email: identity.email ?? prev?.email } : {}),
        ...(identity.accountKey ?? prev?.accountKey ? { accountKey: identity.accountKey ?? prev?.accountKey } : {}),
        ...(identity.plan ?? prev?.plan ? { plan: identity.plan ?? prev?.plan } : {}),
        createdAt: prev?.createdAt ?? at,
        updatedAt: at,
      };
      if (idx >= 0) data.accounts[idx] = next; else data.accounts.push(next);
      if (select) data.selected[engine] = id;
      return { data, result: next };
    });
  }

  /** 계정 이름을 바꾼다. */
  rename(engine: NativeBotEngine, selector: string, label: string): EngineAccountsView {
    const reg = this.readRegistry();
    const target = this.resolve(reg, engine, selector);
    if (target === SYSTEM_ACCOUNT_ID) throw new RelayError("INVALID_ARGUMENT", "시스템 기본 계정의 이름은 바꿀 수 없습니다.");
    this.mutate((data) => {
      const found = data.accounts.find((item) => item.engine === engine && item.id === target.id);
      if (!found) throw new RelayError("NOT_FOUND", "계정을 찾을 수 없습니다.", 3, 404);
      found.label = label;
      found.updatedAt = this.now();
      return { data, result: undefined };
    });
    this.options.onChange?.(engine);
    return this.view(engine);
  }

  /** 관리 계정과 개인 인증 폴더를 삭제한다. 시스템 기본 계정은 삭제할 수 없다. */
  remove(engine: NativeBotEngine, selector: string): { removed: boolean; id: string; engine: EngineAccountsView } {
    const reg = this.readRegistry();
    const target = this.resolve(reg, engine, selector);
    if (target === SYSTEM_ACCOUNT_ID) throw new RelayError("INVALID_ARGUMENT", "시스템 기본 계정은 삭제할 수 없습니다.");
    if (engine === "antigravity") {
      const current = this.readAgyOsStatus();
      if (current.signedIn && current.email && target.email && current.email.toLowerCase() === target.email.toLowerCase()) {
        throw new RelayError("CONFLICT", "현재 OS에 로그인된 Antigravity 계정은 삭제할 수 없습니다. 다른 계정으로 전환한 뒤 삭제해 주세요.", 2, 409);
      }
    }
    this.mutate((data) => {
      data.accounts = data.accounts.filter((item) => !(item.engine === engine && item.id === target.id));
      if (data.selected[engine] === target.id) delete data.selected[engine];
      return { data, result: undefined };
    });
    rmSync(this.accountDir(engine, target.id), { recursive: true, force: true });
    this.options.onChange?.(engine);
    return { removed: true, id: target.id, engine: this.view(engine) };
  }

  /** 로그인 명령 인자와 격리 환경을 만든다. */
  private loginCommand(engine: NativeBotEngine, dir: string, deviceAuth: boolean): { cli: EngineCli & { path: string }; args: string[]; env: Record<string, string> } {
    const cli = this.options.resolveCli?.(engine);
    if (!cli?.path) throw new RelayError("CONFLICT", cli?.reason ?? `${NATIVE_BOT_ENGINE_LABELS[engine]} CLI를 찾지 못했습니다.`, 2, 409);
    const baseEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) baseEnv[key] = value;
    baseEnv.RELAY_HOOK_IGNORE = "1";
    baseEnv.RELAY_SKIP_HOOK_INSTALL = "1";
    if (engine === "claude") {
      return { cli: { ...cli, path: cli.path }, args: [...(cli.prefix ?? []), "auth", "login"], env: { ...baseEnv, CLAUDE_CONFIG_DIR: dir } };
    }
    if (engine === "codex") {
      const args = [...(cli.prefix ?? []), "login", ...(deviceAuth ? ["--device-auth"] : []), "-c", 'cli_auth_credentials_store="file"'];
      return { cli: { ...cli, path: cli.path }, args, env: { ...baseEnv, CODEX_HOME: dir } };
    }
    if (engine === "grok") {
      const args = [...(cli.prefix ?? []), "login", "--oauth", ...(deviceAuth ? ["--device-auth"] : [])];
      return { cli: { ...cli, path: cli.path }, args, env: { ...baseEnv, GROK_HOME: dir } };
    }
    return { cli: { ...cli, path: cli.path }, args: [...(cli.prefix ?? []), "login"], env: baseEnv };
  }

  /** Antigravity 새 로그인 전에 현재 OS 계정이 백업돼 있지 않으면 자동으로 스냅샷을 남긴다. */
  private backupAgyBeforeLogin() {
    const current = this.readAgyOsStatus(true);
    if (!current.signedIn || !current.email) return;
    const existing = this.readRegistry().accounts.find((item) => item.engine === "antigravity" && item.email?.toLowerCase() === current.email!.toLowerCase());
    if (existing) {
      try { this.osStore.snapshotAntigravity(path.join(this.accountDir("antigravity", existing.id), AGY_CRED_FILE)); } catch { /* 무시 */ }
      return;
    }
    try { this.snapshotCurrent("antigravity", { select: false }); } catch { /* 현재 OS 계정이 없으면 그냥 진행 */ }
  }

  /** 로그인 완료 후 새 계정을 검증하고 등록한다. */
  private finalizeLogin(engine: NativeBotEngine, id: string, dir: string, label?: string): StoredAccount {
    const at = this.now();
    let identity: AccountIdentity;
    if (engine === "claude") identity = probeClaudeDir(dir, dir);
    else if (engine === "codex") identity = probeCodexDir(dir);
    else if (engine === "grok") identity = probeGrokDir(dir);
    else {
      this.agyStatusCache = null;
      const agy = this.readAgyOsStatus(true);
      identity = { signedIn: agy.signedIn, ...(agy.email ? { email: agy.email, accountKey: agy.email } : {}) };
      if (!identity.signedIn || !this.osStore.snapshotAntigravity(path.join(dir, AGY_CRED_FILE))) {
        throw new RelayError("CONFLICT", "로그인 뒤 Antigravity 자격 증명을 확인하지 못했습니다.", 2, 409);
      }
    }
    if (!identity.signedIn) {
      throw new RelayError("CONFLICT", `${NATIVE_BOT_ENGINE_LABELS[engine]} 로그인이 완료되지 않았습니다.`, 2, 409);
    }
    // 같은 계정이 이미 등록돼 있으면 기존 항목에 최신 인증을 덮어쓴다.
    const existing = identity.accountKey
      ? this.readRegistry().accounts.find((item) => item.engine === engine && item.id !== id && item.accountKey?.toLowerCase() === identity.accountKey!.toLowerCase())
      : undefined;
    if (existing) {
      const targetDir = this.prepareAccountDir(engine, existing.id);
      for (const file of [".credentials.json", ".claude.json", "auth.json", AGY_CRED_FILE]) {
        if (existsSync(path.join(dir, file))) copyFileSync(path.join(dir, file), path.join(targetDir, file));
      }
      rmSync(dir, { recursive: true, force: true });
      const updated = this.upsertAccount(engine, existing.id, identity, label, true, at);
      this.options.onChange?.(engine);
      return updated;
    }
    const saved = this.upsertAccount(engine, id, identity, label, true, at);
    this.options.onChange?.(engine);
    return saved;
  }

  /** 웹/앱 UI용 비동기 로그인 흐름을 시작한다. 출력에서 URL·장치 코드를 파싱해 상태로 제공한다. */
  startLogin(engine: NativeBotEngine, options: { label?: string; deviceAuth?: boolean } = {}): { session: AccountLoginSession; engine: EngineAccountsView } {
    const prev = this.logins.get(engine);
    if (prev?.session.status === "running") {
      return { session: prev.session, engine: this.view(engine) };
    }
    if (engine === "antigravity") this.backupAgyBeforeLogin();
    const id = newAccountId();
    const dir = this.prepareAccountDir(engine, id);
    const deviceAuth = options.deviceAuth ?? (engine === "codex" || engine === "grok");
    const { cli, args, env } = this.loginCommand(engine, dir, deviceAuth);
    const at = this.now();
    const session: AccountLoginSession = {
      id: `lgn_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      engine,
      status: "running",
      ...(options.label ? { label: options.label } : {}),
      message: `${NATIVE_BOT_ENGINE_LABELS[engine]} 로그인을 시작했습니다. 브라우저에서 로그인을 완료해 주세요.`,
      startedAt: at,
      updatedAt: at,
    };
    const child = spawn(cli.path, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let combined = "";
    const entry = { session, child, tempDir: dir, timer: undefined as ReturnType<typeof setTimeout> | undefined };
    this.logins.set(engine, entry);

    const onChunk = (chunk: Buffer) => {
      combined = (combined + chunk.toString("utf8")).slice(-8_000);
      const hints = parseLoginHints(combined);
      if (hints.url) session.url = hints.url;
      if (hints.code) session.code = hints.code;
      session.updatedAt = this.now();
    };
    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);

    const finish = (ok: boolean, error?: string) => {
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = undefined; }
      if (session.status !== "running") return;
      if (ok) {
        try {
          const saved = this.finalizeLogin(engine, id, dir, options.label);
          session.status = "done";
          session.accountId = saved.id;
          session.message = `계정 「${saved.label}」을 추가했습니다.`;
          session.updatedAt = this.now();
          return;
        } catch (err) {
          error = err instanceof Error ? err.message : "계정 정보를 저장하지 못했습니다.";
        }
      }
      rmSync(dir, { recursive: true, force: true });
      session.status = "failed";
      session.error = error || "로그인이 완료되지 않았습니다.";
      session.updatedAt = this.now();
    };

    child.once("error", (err) => finish(false, `로그인 명령을 실행하지 못했습니다: ${err.message}`));
    child.once("exit", (code) => finish(code === 0, code === 0 ? undefined : `로그인 프로세스가 종료되었습니다 (코드 ${code ?? "?"}).`));
    entry.timer = setTimeout(() => {
      try { child.kill(); } catch { /* 이미 종료 */ }
      finish(false, "로그인 제한 시간(5분)이 지나 취소했습니다.");
    }, LOGIN_TIMEOUT_MS);
    entry.timer.unref?.();

    return { session, engine: this.view(engine) };
  }

  /** 진행 중인 로그인을 취소한다. */
  cancelLogin(engine: NativeBotEngine): EngineAccountsView {
    const entry = this.logins.get(engine);
    if (entry) {
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.session.status === "running") {
        try { entry.child?.kill(); } catch { /* 이미 종료 */ }
        if (entry.tempDir) rmSync(entry.tempDir, { recursive: true, force: true });
        entry.session.status = "failed";
        entry.session.error = "로그인을 취소했습니다.";
        entry.session.updatedAt = this.now();
      }
      this.logins.delete(engine);
    }
    return this.view(engine);
  }

  /** 터미널 CLI(`relay account add`)용 대화형 로그인. */
  async loginInteractive(engine: NativeBotEngine, options: { label?: string; deviceAuth?: boolean } = {}): Promise<{ account: AgentAccount; engine: EngineAccountsView }> {
    if (engine === "antigravity") this.backupAgyBeforeLogin();
    const id = newAccountId();
    const dir = this.prepareAccountDir(engine, id);
    const deviceAuth = options.deviceAuth ?? (engine === "codex" || engine === "grok");
    const { cli, args, env } = this.loginCommand(engine, dir, deviceAuth);
    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(cli.path, args, { env, stdio: "inherit" });
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    });
    if (exitCode !== 0) {
      rmSync(dir, { recursive: true, force: true });
      throw new RelayError("CONFLICT", `${NATIVE_BOT_ENGINE_LABELS[engine]} 로그인이 실패했습니다 (종료 코드 ${exitCode}).`, 2, 409);
    }
    try {
      const saved = this.finalizeLogin(engine, id, dir, options.label);
      const view = this.view(engine);
      return { account: view.accounts.find((item) => item.id === saved.id)!, engine: view };
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }

  /** 서버 종료 시 진행 중인 로그인 자식 프로세스를 정리한다. */
  close() {
    for (const engine of [...this.logins.keys()]) this.cancelLogin(engine);
  }
}

export { AGENT_ACCOUNT_ID };
