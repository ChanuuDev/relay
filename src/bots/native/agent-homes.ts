import { createHash, randomUUID } from "node:crypto";
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { localDirectory } from "../../storage/profile";
import { copyRelayRollout } from "./codex-session";

export type AgentHome = { env: Record<string, string>; args: (acp: boolean) => string[] };

const userHome = (env: NodeJS.ProcessEnv) => env.RELAY_USER_HOME?.trim() || homedir();
const key = (value: string) => createHash("sha256").update(process.platform === "win32" ? value.toLowerCase() : value).digest("hex").slice(0, 24);

/** 인증 폴더가 달라지면 대화 폴더도 나눈다. 기존 계정의 sessions·projects는 개인 폴더를 가리키기도 한다. */
export function codexProfile(data: string, env: NodeJS.ProcessEnv) {
  const source = path.resolve(env.CODEX_HOME?.trim() || path.join(userHome(env), ".codex"));
  return { source, home: path.resolve(localDirectory(data), "codex", key(source)) };
}

function privateDirectory(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error("Relay 전용 대화 폴더를 확인하세요.");
}

/** 인증 갱신과 도구 설정은 원래 계정을 따른다. 대화·색인·캐시는 연결하지 않는다. */
function share(source: string, target: string, directory = false) {
  if (!existsSync(source)) return;
  try {
    symlinkSync(source, target, directory ? (process.platform === "win32" ? "junction" : "dir") : "file");
  } catch (error) {
    // 같은 계정의 여러 봇이 동시에 준비할 수 있다.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !lstatSync(target).isSymbolicLink() ||
        path.relative(realpathSync(source), realpathSync(target))) throw error;
  }
}

/** Claude가 인증을 갱신하며 링크를 일반 파일로 바꾸면 계정 원본에 다시 연결한다.
 * 새 링크를 먼저 만들어 교체에 실패해도 기존 파일을 잃지 않는다. 다른 대상의 링크나 디렉토리는 건드리지 않는다. */
function shareClaudeCredentials(source: string, home: string) {
  const file = path.join(source, ".credentials.json"), target = path.join(home, ".credentials.json");
  if (!existsSync(file) || !lstatSync(target, { throwIfNoEntry: false })?.isFile()) {
    share(file, target);
    return;
  }
  const temp = target + "." + randomUUID();
  symlinkSync(file, temp, "file");
  try { renameSync(temp, target); }
  catch (error) { unlinkSync(temp); throw error; }
}

function shareSettings(source: string, home: string, files: string[], directories: string[]) {
  for (const name of files) share(path.join(source, name), path.join(home, name));
  for (const name of directories) share(path.join(source, name), path.join(home, name), true);
}

function copyPrevious(file: string, target: string) {
  if (!existsSync(target) && existsSync(file) && lstatSync(file).isFile()) {
    privateDirectory(path.dirname(target));
    copyFileSync(file, target, constants.COPYFILE_EXCL);
  }
}

/** 프로젝트 폴더 이름의 인코딩은 Claude 버전에 따라 다르다. 재개할 ID의 파일 한 건만 찾는다. */
function resumeClaude(source: string, home: string, id: string) {
  const current = path.join(home, "projects");
  if (readdirSync(current).some(dir => existsSync(path.join(current, dir, id + ".jsonl")))) return;
  const projects = path.join(source, "projects");
  if (!existsSync(projects)) return;
  for (const dir of readdirSync(projects, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const relative = path.join("projects", dir.name, id + ".jsonl");
    if (!existsSync(path.join(source, relative))) continue;
    copyPrevious(path.join(source, relative), path.join(home, relative));
    return;
  }
}

/** 실행·재시도·재개 모두 동일한 개인 목록 분리 경계를 쓴다. 원래 기록은 읽기만 한다. */
export function prepareAgentHome(data: string, env: NodeJS.ProcessEnv): AgentHome {
  const id = env.RELAY_BOT_RESUME;
  const resume = id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ? id : null;
  if (env.RELAY_BOT_ENGINE === "codex") {
    const { source, home } = codexProfile(data, env);
    privateDirectory(home);
    privateDirectory(path.join(home, "sessions"));
    shareSettings(source, home,
      ["auth.json", "auth.lock", "auth.json.lock", ".credentials.json", "config.toml", "hooks.json", "AGENTS.md", "AGENTS.override.md"],
      ["skills", "plugins", "agents", "rules", "memories", "memories_v2", "vendor_imports", "mcp"]);
    if (resume) copyRelayRollout(source, home, resume);
    // Codex는 DB에 없는 sessions 파일도 목록에 다시 넣는다. 두 저장 위치를 함께 지정한다.
    return { env: { CODEX_HOME: home, CODEX_SQLITE_HOME: home }, args: () => ["-c", "sqlite_home=" + JSON.stringify(home)] };
  }
  if (env.RELAY_BOT_ENGINE === "claude") {
    const source = path.resolve(env.CLAUDE_CONFIG_DIR?.trim() || path.join(userHome(env), ".claude"));
    const home = path.resolve(localDirectory(data), "claude", key(source));
    privateDirectory(home);
    privateDirectory(path.join(home, "projects"));
    shareClaudeCredentials(source, home);
    shareSettings(source, home,
      ["CLAUDE.md", "settings.json", "keybindings.json"],
      ["skills", "plugins", "agents", "commands", "themes", "hooks", "rules", "output-styles"]);
    const settings = env.CLAUDE_CONFIG_DIR?.trim() ? path.join(source, ".claude.json") : path.join(userHome(env), ".claude.json");
    share(settings, path.join(home, ".claude.json"));
    if (resume) resumeClaude(source, home, resume);
    return { env: { CLAUDE_CONFIG_DIR: home }, args: () => [] };
  }
  if (env.RELAY_BOT_ENGINE === "antigravity") {
    // agy는 OS 홈의 .gemini 아래에서 앱 폴더를 고른다. 공유 서버에 붙으면 개인 목록을 다시 사용하게 된다.
    const name = "relay-" + key(path.resolve(data) + "/" + (env.RELAY_BOT_ACCOUNT ?? "default"));
    const osHome = (process.platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();
    const root = path.join(osHome, ".gemini");
    const source = path.join(root, "antigravity-cli");
    const home = path.join(root, name);
    privateDirectory(home);
    privateDirectory(path.join(home, "conversations"));
    shareSettings(source, home, ["settings.json", "mcp_config.json"], ["plugins", "skills"]);
    if (resume) for (const ext of [".db", ".pb"]) {
      const relative = path.join("conversations", resume + ext);
      copyPrevious(path.join(source, relative), path.join(home, relative));
    }
    return { env: {}, args: (acp) => ["--app_data_dir", name, ...(acp ? [] : ["--no-server"])] };
  }
  return { env: {}, args: () => [] };
}
