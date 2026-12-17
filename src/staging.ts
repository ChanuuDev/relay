import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { NativeBot, NativeBotEngine } from "@relay/core";
import { contains, environment, isStaging, realPath } from "./environment";
import { RelayError } from "./errors";

/*
 * 시험 환경이 바깥에 손대는 일의 스위치. 운영과 개발 빌드에서는 모두 켜진 것으로 본다(이 파일을 읽지 않는다).
 * 시험 환경은 모두 끈 채로 시작하고, `relay stage allow`로 켠 것만 한다. 파일이 없거나 깨졌으면 끈 것으로 본다.
 * 자료를 새 세대로 바꾸면 파일도 새로 시작하므로, 앞서 켜 둔 스위치가 새 자료에 저절로 이어지지 않는다.
 */

export const TRIAL_SWITCHES = {
  schedules: "예약과 이벤트 감시",
  retry: "미전송 자료 다시 보내기",
  deliveries: "다른 기기에서 온 전달 실행",
  share: "이 PC의 파일과 채팅 나누기",
  push: "푸시 알림 보내기",
  external: "웹훅·연결 계정·공휴일 같은 바깥 호출",
} as const;
export type TrialSwitch = keyof typeof TRIAL_SWITCHES;
/** fake: 바깥으로 아무것도 보내지 않는 시험 봇(기본). real: 시험 홈에 설치하고 로그인한 에이전트 CLI. off: 봇을 돌리지 않는다. */
export type TrialBots = "fake" | "real" | "off";
export interface TrialSettings { schemaVersion: 1; bots: TrialBots; on: TrialSwitch[]; /** 파일 앱과 봇이 열 수 있는 폴더. 시험 자리 안의 files는 늘 열린다. */ folders: string[] }

export const TRIAL_FILE = "trial.json";
export const isTrialSwitch = (value: string): value is TrialSwitch => Object.hasOwn(TRIAL_SWITCHES, value);
const DEFAULTS: TrialSettings = { schemaVersion: 1, bots: "fake", on: [], folders: [] };
const refuse = (message: string): never => { throw new RelayError("TRIAL_BLOCKED", message, 2, 409); };

let opened: string | null = null;
/** 저장소를 열 때 부른다(config.ts). 스위치는 그 저장소의 것을 본다. */
export const openTrial = (dataDirectory: string) => { opened = dataDirectory; };

export function readTrial(dataDirectory: string): TrialSettings {
  try {
    const raw = JSON.parse(readFileSync(path.join(dataDirectory, TRIAL_FILE), "utf8")) as Partial<TrialSettings>;
    if (raw.schemaVersion !== 1) return { ...DEFAULTS };
    return {
      schemaVersion: 1, bots: raw.bots === "real" || raw.bots === "off" ? raw.bots : "fake",
      on: Array.isArray(raw.on) ? raw.on.filter((item): item is TrialSwitch => typeof item === "string" && isTrialSwitch(item)) : [],
      folders: Array.isArray(raw.folders) ? raw.folders.filter((item): item is string => typeof item === "string" && path.isAbsolute(item)) : [],
    };
  } catch { return { ...DEFAULTS }; }
}
export function writeTrial(dataDirectory: string, settings: TrialSettings) {
  const file = path.join(dataDirectory, TRIAL_FILE);
  mkdirSync(dataDirectory, { recursive: true });
  writeFileSync(`${file}.next`, `${JSON.stringify(settings, null, 2)}\n`);
  renameSync(`${file}.next`, file);
}
/** 지금 저장소의 스위치. 시험 환경이 아니면 null이다. */
export const trial = (): TrialSettings | null => (isStaging() ? (opened ? readTrial(opened) : { ...DEFAULTS }) : null);
export const trialAllows = (name: TrialSwitch): boolean => trial()?.on.includes(name) ?? true;
export function requireTrial(name: TrialSwitch) {
  if (!trialAllows(name)) refuse(`시험 환경에서는 ${TRIAL_SWITCHES[name]}을(를) 꺼 두었습니다. 시험할 때만 relay stage allow ${name}로 켜세요.`);
}
/** 바깥으로 나가는 fetch. 시험 환경에서는 external을 켜야 나간다. */
export const outward: typeof fetch = Object.assign((async (...given: Parameters<typeof fetch>) => { requireTrial("external"); return fetch(...given); }) as typeof fetch, { preconnect: fetch.preconnect });

/** 시험 자료에 적힌 경로를 열었다는 이유로 운영 파일을 읽거나 고치지 않는다. 시험 자리의 files와 따로 허락한 폴더만 연다. */
export function trialFolders(): string[] | null {
  const { kind, mark } = environment();
  if (kind !== "staging") return null;
  const folders = trial()!.folders;
  return [path.join(mark!.root, "files"), ...(opened ? [path.join(opened, "bots"), path.join(opened, "chat-uploads")] : []), ...folders];
}
export function checkTrialPath(target: string) {
  const folders = trialFolders();
  if (folders && !folders.some((folder) => contains(folder, realPath(target)))) {
    refuse("시험 환경에서는 시험 폴더와 따로 허락한 폴더만 엽니다. 필요하면 relay stage allow --folder <폴더>로 더하세요.");
  }
}

/** 넘겨받은 환경 변수 가운데 시험 프로세스가 그대로 쓰는 것. 나머지 도구 설정과 자격은 지운다. */
const KEEP = /^RELAY_(HIDDEN_DESKTOP|DATA_DIR|USER_HOME|SKIP_HOOK_INSTALL|HOOK_IGNORE|TAURI_PROFILE|CLI_PATH|TEST_INSTALL_MARK|BOT_[A-Z_]+|RUN_ID|CHAT_ID|NO_[A-Z_]+|AGENT_ACCOUNT)$/;
const FOREIGN = /^(RELAY|CLAUDE|CLAUDECODE|CODEX|GROK|XAI|GEMINI|ANTIGRAVITY|GOOGLE|ANTHROPIC|OPENAI|CURSOR|ORCA|GH|GITHUB|AWS|AZURE|DATABASE|PG|SSH|NPM|BUN)(_|$)/;
const SECRET = /(API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)$/;
const foreign = (name: string) => FOREIGN.test(name.toUpperCase()) || SECRET.test(name.toUpperCase());
/** 전용 실행기가 시험 프로세스에 줄 환경 변수. 실행기를 부른 셸의 도구 설정과 자격은 넘기지 않는다. */
export function launchEnv(values: Record<string, string>, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const kept = Object.entries(env).filter((item): item is [string, string] => item[1] !== undefined && (!foreign(item[0]) || item[0] === "RELAY_HIDDEN_DESKTOP"));
  return { ...Object.fromEntries(kept), ...values };
}

/**
 * 이 프로세스와 그 자식이 시험 홈만 보게 환경을 바꾼다. 실행 파일이 시작하자마자 부르므로, 실행기를 거치지 않고 직접 띄운 자식도 같은 길을 지난다.
 * 시험 홈이 없거나 시험 자리 밖이면 바꾸지 않는다. 저장소를 여는 자리(checkDataDirectory)가 까닭을 알리고 멈춘다.
 */
export function enterStaging(env: NodeJS.ProcessEnv = process.env) {
  if (!isStaging()) return;
  const { mark } = environment();
  const home = env.RELAY_USER_HOME?.trim();
  if (!home || !contains(mark!.root, home)) return;
  const real = mark!.production.home;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const folders = (env[pathKey] ?? "").split(path.delimiter).filter((item) => item && path.isAbsolute(item) && (!contains(real, item) || contains(mark!.root, item)));
  const own = [path.dirname(process.execPath), path.join(home, ".local", "bin")];
  for (const key of Object.keys(env)) {
    if (!KEEP.test(key.toUpperCase()) && foreign(key)) delete env[key];
  }
  const roaming = path.join(home, "AppData", "Roaming"), local = path.join(home, "AppData", "Local");
  for (const folder of [home, ...(process.platform === "win32" ? [roaming, local] : [])]) { try { mkdirSync(folder, { recursive: true }); } catch { /* 만들지 못하면 쓰는 쪽이 알린다 */ } }
  env[pathKey] = [...new Set([...own, ...folders])].join(path.delimiter);
  env.HOME = home;
  if (process.platform === "win32") {
    const { root } = path.parse(home);
    Object.assign(env, { USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: local, HOMEDRIVE: root.replace(/[\\/]+$/, ""), HOMEPATH: `\\${path.relative(root, home)}` });
  } else Object.assign(env, { XDG_CONFIG_HOME: path.join(home, ".config"), XDG_DATA_HOME: path.join(home, ".local", "share"), XDG_CACHE_HOME: path.join(home, ".cache") });
}

/** 시험 환경이 쓸 에이전트 CLI. 시험 환경이 아니면 null이고, 그때는 평소처럼 찾는다. self는 이 relay를 다시 부르는 명령이다. */
export function trialCli(engine: NativeBotEngine, label: string, command: string, self: () => string[]): { path: string | null; prefix?: string[]; reason?: string } | null {
  const settings = trial();
  if (!settings) return null;
  if (settings.bots === "off") return { path: null, reason: "시험 환경에서 봇을 꺼 두었습니다. relay stage allow bots=fake로 켜세요." };
  if (settings.bots === "fake") { const [file, ...prefix] = self(); return { path: file!, prefix: [...prefix, "trial-agent", engine] }; }
  // Antigravity의 로그인은 홈 폴더가 아니라 Windows 자격 증명에 있어 운영 계정과 나눌 수 없다.
  if (engine === "antigravity") return { path: null, reason: "Antigravity는 로그인을 이 PC의 자격 증명에 두므로 시험 환경에서 실제로 돌리지 않습니다." };
  const home = process.env.RELAY_USER_HOME!.trim(), name = process.platform === "win32" ? `${command}.exe` : command;
  const found = [path.join(home, ".local", "bin", name), path.join(home, ".grok", "bin", name)].find((file) => existsSync(file));
  return found ? { path: found } : { path: null, reason: `시험 계정 없음: 시험 홈에 ${label} CLI가 없습니다. 시험 홈의 .local${path.sep}bin에 따로 두고 로그인하세요. 평소 쓰는 설치본과 로그인은 쓰지 않습니다.` };
}
/** 실제 CLI로 돌리는 시험 봇이 시험 자리를 벗어날 수 있으면 그 까닭. 같은 Windows 계정에서는 전체 액세스를 폴더로 가둘 수 없다. */
export function trialRefusal(bot: Pick<NativeBot, "name" | "level" | "projectPaths"> | null): string | null {
  if (trial()?.bots !== "real" || !bot) return null;
  if (bot.level === "full") return `「${bot.name}」은 전체 액세스라 시험 환경에서 실제로 돌리지 않습니다. 권한을 낮추거나, 시험 봇(relay stage allow bots=fake)으로 확인하세요.`;
  const outside = bot.projectPaths.find((folder) => { try { checkTrialPath(folder); return false; } catch { return true; } });
  return outside ? `「${bot.name}」의 프로젝트 폴더 「${path.basename(outside)}」는 시험 폴더가 아닙니다. 봇의 폴더를 시험 폴더로 바꾸거나 relay stage allow --folder로 허락하세요.` : null;
}
/** 시험 환경에서 실제 CLI를 쓰기로 했는데 시험 홈에 로그인이 없을 때의 까닭. */
export const NO_TRIAL_ACCOUNT = "시험 계정 없음: 시험 환경에서 쓸 계정으로 로그인하지 않았습니다. 평소 쓰는 계정은 쓰지 않습니다.";
