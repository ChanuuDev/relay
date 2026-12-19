import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  NATIVE_BOT_ENGINE_FEATURES, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINES, nativeBotCanAsk, nativeBotMcpServers,
  type BotEngineBinding, type BotRegistration, type ChatAccountStatus, type NativeBot, type NativeBotEngine, type NativeBotEngineStatus,
} from "@relay/core";
import { BOT_ENGINES } from "./engines";

/*
 * 봇 하나를 각 에이전트로 돌릴 때의 설정과, 그것을 저장소에 알리는 요약값.
 * 저장소에는 규칙·폴더·계정의 원문을 보내지 않는다. 요약값은 같은지 견주는 데만 쓴다.
 */

const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export type EngineAccount = { status: ChatAccountStatus; scope: string | null };
export type ReadAccount = (engine: NativeBotEngine) => EngineAccount;

function json(file: string): Record<string, unknown> | null | undefined {
  try { const value: unknown = JSON.parse(readFileSync(file, "utf8")); return isRecord(value) ? value : null; } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null; }
}

/** 로그인 파일에서 계정을 가리키는 값을 찾는다. 토큰은 갱신될 때마다 바뀌므로 쓰지 않고, 찾지 못하면 null이다. */
function accountId(engine: NativeBotEngine, env: Record<string, string | undefined> = process.env, antigravityKey?: string | null): string | null | undefined {
  const home = homedir();
  if (engine === "claude") {
    if (env.ANTHROPIC_API_KEY) return `key:${env.ANTHROPIC_API_KEY}`;
    const directory = env.CLAUDE_CONFIG_DIR?.trim();
    const signed = json(path.join(directory || path.join(home, ".claude"), ".credentials.json"));
    const login = isRecord(signed?.claudeAiOauth) ? signed.claudeAiOauth : null;
    const profile = json(path.join(directory || home, ".claude.json"));
    const account = isRecord(profile?.oauthAccount) ? profile.oauthAccount : null;
    const user = textOf(login?.accountUuid) ?? textOf(account?.accountUuid), team = textOf(login?.organizationUuid) ?? textOf(account?.organizationUuid);
    if (user) return `${user}/${team ?? ""}`;
    return signed === undefined && !account ? undefined : null;
  }
  if (engine === "codex") {
    const auth = json(path.join(env.CODEX_HOME?.trim() || path.join(home, ".codex"), "auth.json"));
    if (!auth) return auth;
    const tokens = isRecord(auth.tokens) ? auth.tokens : null;
    return textOf(tokens?.account_id) ?? (textOf(auth.OPENAI_API_KEY) ? `key:${textOf(auth.OPENAI_API_KEY)}` : null);
  }
  if (engine === "grok") {
    const auth = json(path.join(env.GROK_HOME?.trim() || path.join(home, ".grok"), "auth.json"));
    if (!auth) return auth;
    const first = Object.values(auth).find(isRecord);
    const user = textOf(first?.user_id) ?? textOf(first?.principal_id);
    return user ? `${user}/${textOf(first?.team_id) ?? ""}` : null;
  }
  // Antigravity는 OS 자격 증명 기반이라 AccountManager가 확인한 이메일·ID가 있으면 그것으로 가른다.
  return antigravityKey ? `agy:${antigravityKey.toLowerCase()}` : null;
}

/** 그 에이전트에 로그인한 계정의 요약값. 가려낼 수 없으면 scope가 null이고, 그때는 세션을 이어 쓰지 않는다. */
export function engineAccount(engine: NativeBotEngine, options?: { env?: Record<string, string | undefined>; antigravityKey?: string | null }): EngineAccount {
  // 시험에서는 이 PC에 로그인한 계정을 읽지 않는다.
  const fixed = process.env.RELAY_AGENT_ACCOUNT;
  const env = options?.env ? { ...process.env, ...options.env } : process.env;
  const id = fixed === undefined ? accountId(engine, env, options?.antigravityKey) : fixed || null;
  if (id === undefined) return { status: "missing", scope: null };
  return id === null ? { status: "unknown", scope: null } : { status: "ready", scope: digest("relay-account", engine, id) };
}

/**
 * 이 에이전트로 돌릴 때의 봇 설정. 원래 에이전트가 아니면 권한을 넓히지 않는다:
 * 더 허락한 규칙과 MCP 서버는 원래 에이전트에서만 쓰고, 화면에서 허락받게 한 봇을 물을 수 없는 에이전트로 부르면 읽기만 하게 한다.
 * 물을 수 있는지는 실제 실행과 같은 판정(`nativeBotCanAsk`)으로 본다.
 */
export function botForEngine(bot: NativeBot, engine: NativeBotEngine): NativeBot {
  if (bot.engine === engine) return bot;
  const asks = nativeBotCanAsk(engine, bot.level);
  return { ...bot, engine, model: null, effort: null, allowedTools: [], mcp: "", ask: bot.ask && asks, level: bot.level === "work" && bot.ask && !asks ? "read" : bot.level };
}

/** 원래 에이전트와 견줘 달라지는 점. 넘기기 전에 사람에게 보여 준다. */
function differences(bot: NativeBot, engine: NativeBotEngine): string[] {
  if (bot.engine === engine) return [];
  const to = botForEngine(bot, engine), label = NATIVE_BOT_ENGINE_LABELS[engine], notes: string[] = [];
  if (to.level !== bot.level) notes.push(`${label}에서는 화면에서 허락받을 수 없어 읽기만 합니다.`);
  else if (bot.ask && !to.ask && bot.level !== "full") notes.push(`${label}에서는 허락을 묻지 않고 거부합니다.`);
  else if (to.ask && engine === "codex" && bot.level === "work") notes.push("Codex에서는 샌드박스 밖에서 돌리려는 명령만 한 번씩 묻습니다. 「늘 허락」은 없고, 일반 채팅에서만 묻습니다.");
  if (bot.level === "work" && bot.allowedTools.length) notes.push(`더 허락한 명령 ${bot.allowedTools.length}개는 ${NATIVE_BOT_ENGINE_LABELS[bot.engine]}에서만 씁니다.`);
  const servers = bot.level === "read" ? [] : nativeBotMcpServers(bot.mcp);
  if (NATIVE_BOT_ENGINE_FEATURES[bot.engine].mcp && servers.length) notes.push(`MCP 서버(${servers.slice(0, 4).join(", ")}${servers.length > 4 ? " 외" : ""})는 ${NATIVE_BOT_ENGINE_LABELS[bot.engine]}에서만 씁니다.`);
  if (!BOT_ENGINES[engine].live) notes.push(`${label}에서는 작업 중에 보낸 말을 작업이 끝난 뒤 이어서 전달합니다.`);
  if (engine === "codex" && bot.level !== "full") notes.push("Codex는 샌드박스 안에서 돌아 인터넷을 쓰지 못합니다.");
  return notes;
}

/** 세션을 이어도 되는지 가르는 값: 권한 수준과 폴더가 달라지면 새 세션으로 시작한다. */
export const workspaceScopeOf = (bot: NativeBot) => digest("relay-workspace", bot.engine, bot.level, [...bot.projectPaths].sort());
/** 권한 규칙 전체의 요약값. 사람이 확인한 뒤에 규칙이 달라졌는지 본다. */
export const policyDigestOf = (bot: NativeBot, tools = "") => digest("relay-policy", bot.engine, bot.level, bot.ask, [...bot.projectPaths].sort(), [...bot.allowedTools].sort(), bot.mcp, ...(tools ? [tools] : []));

export function bindingOf(bot: NativeBot, engine: NativeBotEngine, status: NativeBotEngineStatus, account: EngineAccount): BotEngineBinding {
  const to = botForEngine(bot, engine), label = NATIVE_BOT_ENGINE_LABELS[engine];
  // 로그인 파일이 없어도 막지 않는다. 운영체제의 암호 저장소나 환경 변수로 로그인했을 수 있다. 확인하지 못했다는 것만 알린다.
  const signed = account.status === "missing" ? [`${label}의 로그인 정보를 찾지 못했습니다. 답이 실패하면 터미널에서 로그인하세요.`] : [];
  return {
    engine, available: status.ok, ...(status.ok ? {} : { reason: status.reason ?? `${label} CLI를 찾지 못했습니다.` }), live: BOT_ENGINES[engine].live, canAsk: nativeBotCanAsk(engine, bot.level), accountStatus: account.status,
    accountScope: account.scope, policyDigest: policyDigestOf(to), workspaceScope: workspaceScopeOf(to), notes: [...differences(bot, engine), ...signed],
  };
}

export function registrationOf(bot: NativeBot, statuses: ReadonlyMap<NativeBotEngine, NativeBotEngineStatus>, read: ReadAccount, tools = ""): BotRegistration {
  return {
    id: bot.id, name: bot.name, description: bot.description, engine: bot.engine, model: bot.model, effort: bot.effort, level: bot.level, ask: bot.ask, enabled: bot.enabled,
    engines: NATIVE_BOT_ENGINES.map((engine) => {
      const binding = bindingOf(bot, engine, statuses.get(engine) ?? { engine, ok: false, testedVersion: "" }, read(engine));
      if (tools) binding.policyDigest = policyDigestOf(botForEngine(bot, engine), tools);
      return binding;
    }),
    projects: bot.projectPaths.slice(0, 40).map((folder) => path.basename(folder) || "폴더"),
  };
}
