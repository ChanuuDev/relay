import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  NATIVE_BOT_EFFORTS, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINES,
  type AgentUsage, type NativeBotEffort, type NativeBotEngine, type NativeBotEngineStatus, type NativeBotModel, type NativeBotModels, type NativeBotRate,
} from "@relay/core";
import type { NativeBotConfig } from "../../config";
import { NO_TRIAL_ACCOUNT, trial, trialCli } from "../../staging";
import { selfCommand } from "../../web/control";
import { ask, CLAUDE_ASK, isRecord, jsonLine, type EngineCli } from "./ask";
import { engineAccount } from "./binding";
import { BOT_ENGINES } from "./engines";
import { claudeRunWindows, readUsage, type UsageRead } from "./usage";

export type { EngineCli } from "./ask";

/**
 * 이 PC의 에이전트 CLI 목록: 실행 파일이 어디 있는지, 쓸 수 있는지(버전), 어떤 모델과 추론 강도를 받는지.
 * 모델 목록은 적어 두지 않고 CLI에게 묻는다. 새 모델이 나와도 Relay를 고칠 필요가 없고, 구독마다 다른 목록이 그대로 보인다.
 * 묻는 일은 토큰을 쓰지 않는다.
 */

const VERSION_TTL_MS = 5 * 60_000;
const MODELS_TTL_MS = 30 * 60_000;
const FAILED_TTL_MS = 60_000;
const USAGE_TTL_MS = 60_000;
/** 사용량을 읽지 못하는 동안 앞서 읽은 값을 보이는 시간. */
const USAGE_KEEP_MS = 30 * 60_000;
const VERSION_WAIT_MS = 10_000;
const MODELS_WAIT_MS = 20_000;
const windows = process.platform === "win32";
const SCRIPT = /\.(cmd|bat|ps1)$/i;

const COMMANDS: Record<NativeBotEngine, string> = { claude: "claude", codex: "codex", antigravity: "agy", grok: "grok" };
const CONFIG_KEYS = { claude: "claudeCli", codex: "codexCli", antigravity: "antigravityCli", grok: "grokCli" } as const satisfies Record<NativeBotEngine, keyof NativeBotConfig>;

/** PATH에 없을 때 찾아볼 기본 설치 자리. */
function installed(engine: NativeBotEngine): string[] {
  const exe = `${COMMANDS[engine]}${windows ? ".exe" : ""}`;
  if (engine === "antigravity") return [...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, "agy", "bin", exe)] : []), path.join(homedir(), ".local", "bin", exe)];
  if (engine === "grok") return [path.join(homedir(), ".grok", "bin", exe)];
  return [path.join(homedir(), ".local", "bin", exe)];
}

/** npm으로 설치한 Codex(`codex.cmd`)가 감싸고 있는 진짜 실행 파일. 없으면 Node로 돌릴 스크립트다. */
function insideNpm(script: string): EngineCli | null {
  const root = path.join(path.dirname(script), "node_modules", "@openai", "codex");
  const arch = process.arch === "arm64" ? { name: "arm64", triple: "aarch64-pc-windows-msvc" } : { name: "x64", triple: "x86_64-pc-windows-msvc" };
  const inner = path.join("vendor", arch.triple, "bin", "codex.exe");
  for (const base of [path.join(root, "node_modules", "@openai", `codex-win32-${arch.name}`), path.join(path.dirname(script), "node_modules", "@openai", `codex-win32-${arch.name}`), root]) {
    if (existsSync(path.join(base, inner))) return { path: path.join(base, inner) };
  }
  const node = Bun.which("node.exe") ?? Bun.which("node");
  const entry = path.join(root, "bin", "codex.js");
  return node && existsSync(entry) ? { path: node, prefix: [entry] } : null;
}

/**
 * 실행 파일을 찾는다: 환경 변수(`RELAY_<이름>_CLI`) → 설정 → PATH → 기본 설치 자리.
 * Windows의 `.cmd`·`.bat`(npm으로 설치한 묶음)는 셸을 거쳐야 돌고, 그러면 인자를 안전하게 넘길 수 없어 쓰지 않는다.
 */
export function findCli(engine: NativeBotEngine, config?: NativeBotConfig): EngineCli {
  const label = NATIVE_BOT_ENGINE_LABELS[engine];
  const command = COMMANDS[engine];
  const key = CONFIG_KEYS[engine];
  const trying = trialCli(engine, label, command, selfCommand);
  if (trying) return trying;
  const variable = `RELAY_${engine.toUpperCase()}_CLI`;
  const named = [process.env[variable], config?.[key]].find((candidate) => candidate && candidate.trim())?.trim();
  const found = named ?? Bun.which(windows ? `${command}.exe` : command) ?? installed(engine).find((candidate) => existsSync(candidate)) ?? Bun.which(command);
  if (!found) return { path: null, reason: `${label} CLI(${command})를 찾지 못했습니다. 설치하거나 config.json의 bots.native.${key}에 실행 파일 경로를 적어 주세요.` };
  if (windows && SCRIPT.test(found)) {
    const inner = engine === "codex" ? insideNpm(found) : null;
    return inner ?? { path: null, reason: `${label}: 찾은 파일이 스크립트 묶음(${path.extname(found)})입니다. 실행 파일(${command}.exe)로 설치하거나 bots.native.${key}에 그 경로를 적어 주세요.` };
  }
  const prefix = prefixArguments(`${variable}_ARGS`);
  return { path: found, ...(prefix.length ? { prefix } : {}) };
}

/** 시험용: 실행 파일 뒤, CLI 인자 앞에 끼울 인자(JSON 문자열 배열). 화면 시험이 가짜 에이전트를 스크립트로 돌릴 때 쓴다. */
function prefixArguments(variable: string): string[] {
  const raw = process.env[variable];
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string") ? parsed as string[] : [];
  } catch { return []; }
}

const effortsOf = (values: unknown): NativeBotEffort[] => {
  const names = Array.isArray(values) ? values.map((value) => (isRecord(value) ? value.effort ?? value.value : value)) : [];
  return NATIVE_BOT_EFFORTS.filter((effort) => names.includes(effort));
};
const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

async function readVersion(cli: EngineCli): Promise<string | null> {
  return ask(cli, ["--version"], { waitMs: VERSION_WAIT_MS, until: (line) => /\d+\.\d+\.\d+[^\s)]*/.exec(line)?.[0] ?? null });
}

type Listed = Pick<NativeBotModels, "models" | "base">;

/** Claude Code가 준비 응답에 적어 주는 모델 목록. `default`는 「기본」이다. */
export function claudeModels(event: Record<string, unknown>): Listed | null {
  const outer = event.type === "control_response" && isRecord(event.response) ? event.response : null;
  const list = outer && isRecord(outer.response) && Array.isArray(outer.response.models) ? outer.response.models.filter(isRecord) : null;
  if (!list) return null;
  const listed: Listed = { models: [], base: { efforts: [] } };
  for (const item of list) {
    const id = textOf(item.value);
    if (!id) continue;
    const efforts = item.supportsEffort === false ? [] : effortsOf(item.supportedEffortLevels);
    if (id === "default") listed.base = { efforts };
    else listed.models.push({ id, label: textOf(item.displayName) ?? id, efforts });
  }
  return listed;
}

/** Codex가 적어 둔 모델 목록(`models_cache.json`). 기본 모델은 Codex가 정하므로 모든 모델이 받는 강도만 보인다. */
export function codexModels(cache: unknown): Listed | null {
  const list = isRecord(cache) && Array.isArray(cache.models) ? cache.models.filter(isRecord) : null;
  if (!list) return null;
  const models: NativeBotModel[] = [];
  for (const item of list) {
    const id = textOf(item.slug);
    if (id && item.visibility !== "hide") models.push({ id, label: textOf(item.display_name) ?? id, efforts: effortsOf(item.supported_reasoning_levels) });
  }
  return models.length ? { models, base: { efforts: NATIVE_BOT_EFFORTS.filter((effort) => models.every((model) => model.efforts.includes(effort))) } } : null;
}

/** Grok이 ACP 준비 응답에 적어 주는 모델 목록. */
export function grokModels(event: Record<string, unknown>): Listed | null {
  const meta = isRecord(event.result) && isRecord(event.result._meta) ? event.result._meta : null;
  const state = meta && isRecord(meta.modelState) ? meta.modelState : null;
  if (!state || !Array.isArray(state.availableModels)) return null;
  const models: NativeBotModel[] = [];
  for (const item of state.availableModels.filter(isRecord)) {
    const id = textOf(item.modelId);
    const detail = isRecord(item._meta) ? item._meta : {};
    if (id) models.push({ id, label: textOf(item.name) ?? id, efforts: detail.supportsReasoningEffort === true ? effortsOf(detail.reasoningEfforts) : [] });
  }
  const current = models.find((model) => model.id === state.currentModelId);
  return { models, base: current ? { label: current.label, efforts: current.efforts } : { efforts: [] } };
}

/** `agy models`의 줄(`gemini-4-neon-high⇥Gemini 4 Neon (High)`)을 모델과 추론 강도로 묶는다. */
export function antigravityModels(output: string): Listed | null {
  const models = new Map<string, NativeBotModel>();
  for (const line of output.split(/\r?\n/)) {
    const [id, name] = line.split("\t").map((part) => part.trim());
    if (!id || !name || !/^[A-Za-z0-9][\w.-]*$/.test(id)) continue;
    const level = /^(.+)-(minimal|low|medium|high|xhigh|max)$/.exec(id);
    const base = level?.[1] ?? id;
    const model = models.get(base) ?? { id: base, label: level ? name.replace(/\s*\([^)]*\)\s*$/, "") : name, efforts: [] };
    if (level && !model.efforts.includes(level[2] as NativeBotEffort)) model.efforts = effortsOf([...model.efforts, level[2]]);
    models.set(base, model);
  }
  return models.size ? { models: [...models.values()], base: { efforts: [] } } : null;
}

async function readModels(engine: NativeBotEngine, cli: EngineCli, env?: Record<string, string>): Promise<Listed | null> {
  switch (engine) {
    case "claude": return ask(cli, CLAUDE_ASK, {
      input: `${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`, waitMs: MODELS_WAIT_MS, env,
      until: (line) => { const event = jsonLine(line); return event ? claudeModels(event) : null; },
    });
    case "codex": {
      const candidates = [
        env?.CODEX_HOME?.trim() ? path.join(env.CODEX_HOME.trim(), "models_cache.json") : null,
        path.join(process.env.CODEX_HOME?.trim() || path.join(homedir(), ".codex"), "models_cache.json"),
      ].filter((item): item is string => Boolean(item));
      for (const file of candidates) {
        try { const parsed = codexModels(JSON.parse(readFileSync(file, "utf8"))); if (parsed) return parsed; } catch { /* 다음 후보 확인 */ }
      }
      return null;
    }
    case "grok": return ask(cli, ["agent", "stdio"], {
      input: `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } })}\n`, waitMs: MODELS_WAIT_MS, env,
      until: (line) => { const event = jsonLine(line); return event?.id === 1 ? grokModels(event) : null; },
    });
    case "antigravity": {
      let output = "";
      await ask(cli, ["models"], { waitMs: MODELS_WAIT_MS, env, until: (line) => { output += `${line}\n`; return null; } });
      return antigravityModels(output);
    }
  }
}

export type EngineCatalogOptions = {
  config?: NativeBotConfig;
  now?: () => number;
  /** 활성(또는 지정) 계정의 격리 환경 변수와 표시 이름. */
  accountEnv?: (engine: NativeBotEngine, accountId?: string) => Record<string, string>;
  accountMeta?: (engine: NativeBotEngine, accountId?: string) => { id: string; label: string };
  /** 시험용: 실행 파일 찾기, 버전·모델·사용량 읽기를 바꾼다. */
  resolveCli?: (engine: NativeBotEngine) => EngineCli;
  readVersion?: (cli: EngineCli, engine: NativeBotEngine) => Promise<string | null>;
  readModels?: (engine: NativeBotEngine, cli: EngineCli, env?: Record<string, string>) => Promise<Listed | null>;
  readUsage?: (engine: NativeBotEngine, cli: EngineCli, env?: Record<string, string>) => Promise<UsageRead | null>;
};

type Cached<T> = { key: string; at: number; ttl: number; value: Promise<T> };

export class EngineCatalog {
  private readonly versions = new Map<NativeBotEngine, Cached<string | null>>();
  private readonly lists = new Map<NativeBotEngine, Cached<Listed | null>>();
  private readonly usages = new Map<string, Cached<UsageRead | null>>();
  private readonly lastUsage = new Map<string, AgentUsage>();

  constructor(private readonly options: EngineCatalogOptions = {}) {}

  private now() { return (this.options.now ?? Date.now)(); }

  /** 계정이 바뀌었을 때 그 에이전트의 모델·사용량 캐시를 비운다. */
  invalidate(engine?: NativeBotEngine) {
    if (!engine) {
      this.lists.clear();
      this.usages.clear();
      this.lastUsage.clear();
      return;
    }
    this.lists.delete(engine);
    for (const key of [...this.usages.keys()]) if (key.startsWith(`${engine}\n`)) this.usages.delete(key);
    for (const key of [...this.lastUsage.keys()]) if (key.startsWith(`${engine}\n`)) this.lastUsage.delete(key);
  }

  /** 그 에이전트의 실행 파일. 쓸 수 없으면 path가 null이고 reason에 까닭이 있다. */
  cli(engine: NativeBotEngine): EngineCli {
    if (this.options.config?.enabled === false) return { path: null, reason: "설정(bots.native.enabled)에서 꺼져 있습니다." };
    return this.options.resolveCli ? this.options.resolveCli(engine) : findCli(engine, this.options.config);
  }

  private async cached<K, T>(table: Map<K, Cached<T | null>>, bucket: K, cli: EngineCli, ttl: number, read: () => Promise<T | null>, extraKey = "", fresh = false): Promise<T | null> {
    const key = [cli.path, ...(cli.prefix ?? []), extraKey].join("\n");
    const held = table.get(bucket);
    if (!fresh && held && held.key === key && this.now() - held.at < held.ttl) return held.value;
    const entry: Cached<T | null> = { key, at: this.now(), ttl, value: read().catch(() => null) };
    table.set(bucket, entry);
    // 실패는 오래 붙들지 않는다. 설치하거나 로그인한 뒤 곧 다시 읽게 한다.
    if (await entry.value === null) entry.ttl = FAILED_TTL_MS;
    return entry.value;
  }

  async status(engine: NativeBotEngine): Promise<NativeBotEngineStatus> {
    const testedVersion = BOT_ENGINES[engine].testedVersion;
    const cli = this.cli(engine);
    if (!cli.path) return { engine, ok: false, reason: cli.reason ?? `${NATIVE_BOT_ENGINE_LABELS[engine]} CLI를 찾지 못했습니다.`, testedVersion };
    const version = await this.cached(this.versions, engine, cli, VERSION_TTL_MS, () => (this.options.readVersion ? this.options.readVersion(cli, engine) : readVersion(cli)));
    if (!version) return { engine, ok: false, reason: `${NATIVE_BOT_ENGINE_LABELS[engine]} CLI가 실행되지 않습니다. \`${COMMANDS[engine]} --version\`을 터미널에서 확인해 주세요.`, testedVersion };
    if (trial()?.bots === "real" && engineAccount(engine, { env: this.options.accountEnv?.(engine) }).status === "missing") return { engine, ok: false, reason: NO_TRIAL_ACCOUNT, testedVersion };
    return { engine, ok: true, version, testedVersion };
  }

  statuses(): Promise<NativeBotEngineStatus[]> {
    return Promise.all(NATIVE_BOT_ENGINES.map((engine) => this.status(engine)));
  }

  /** 그 에이전트가 쓸 수 있는 모델. 읽지 못하면 목록이 비고 error가 있다. */
  async models(engine: NativeBotEngine): Promise<NativeBotModels> {
    const status = await this.status(engine);
    if (!status.ok) return { engine, models: [], base: { efforts: [] }, error: status.reason };
    if (trial()?.bots === "fake") {
      if (engine === "codex") {
        const efforts: NativeBotEffort[] = ["medium", "persistent"];
        return { engine, models: [{ id: "relay-trial", label: "시험 모델", efforts }], base: { efforts, label: "시험 모델" } };
      }
      return { engine, models: [], base: { efforts: [] } };
    }
    const cli = this.cli(engine);
    const env = this.options.accountEnv?.(engine);
    const meta = this.options.accountMeta?.(engine);
    const listed = await this.cached(this.lists, engine, cli, MODELS_TTL_MS, () => (this.options.readModels ?? readModels)(engine, cli, env), meta?.id ?? "");
    return listed ? { engine, ...listed } : { engine, models: [], base: { efforts: [] }, error: `${NATIVE_BOT_ENGINE_LABELS[engine]} 모델 목록을 읽지 못했습니다.` };
  }

  /** 그 에이전트에 로그인한 구독의 사용량. 잠깐 읽지 못하면 앞서 읽은 값을 돌려주고, 알 수 없으면 reason에 까닭을 적는다. */
  async usage(engine: NativeBotEngine, options?: { accountId?: string; fresh?: boolean; claudeRate?: (accountId: string) => NativeBotRate | null }): Promise<AgentUsage> {
    const label = NATIVE_BOT_ENGINE_LABELS[engine];
    const meta = this.options.accountMeta?.(engine, options?.accountId);
    const accountTag = meta ? { accountId: meta.id, accountLabel: meta.label } : {};
    const none = (reason: string): AgentUsage => ({ engine, windows: [], at: this.now(), reason, ...accountTag });
    if (engine === "grok") return none(`${label}은 구독 사용량을 알려 주지 않습니다.`);
    if (trial()?.bots === "fake") return none("시험 봇은 구독을 쓰지 않습니다.");
    // 시험에서는 이 PC에 로그인한 계정을 건드리지 않는다.
    if (process.env.RELAY_NO_AGENT_USAGE === "1" && !this.options.readUsage) return none("구독 사용량 읽기가 꺼져 있습니다.");
    const status = await this.status(engine);
    if (!status.ok) return none(status.reason ?? `${label} CLI를 찾지 못했습니다.`);
    const cli = this.cli(engine);
    const env = this.options.accountEnv?.(engine, options?.accountId);
    const bucket = `${engine}\n${meta?.id ?? "system"}`;
    const read = await this.cached(this.usages, bucket, cli, USAGE_TTL_MS, () => (this.options.readUsage ?? readUsage)(engine, cli, env), meta?.id ?? "", options?.fresh === true);
    const last = this.lastUsage.get(bucket);
    // 화면 조회에서만 실행 기록을 보완한다. 한도 대기 해제 판정에는 쓰지 않는다.
    if (!read && engine === "claude" && meta && options?.claudeRate) {
      const rate = options.claudeRate(meta.id);
      const now = this.now();
      const reason = "지금은 읽지 못해 앞서 읽은 값입니다.";
      if (rate && now - rate.at < USAGE_KEEP_MS && (!last?.windows.length || rate.at >= last.at)) {
        const windows = claudeRunWindows(rate, now);
        if (windows.length) return { engine, windows, at: rate.at, ...accountTag, reason };
      }
      if (last?.windows.length && now - last.at < USAGE_KEEP_MS) return { ...last, reason };
    }
    if (!read) return last && this.now() - last.at < USAGE_KEEP_MS ? last : none(`${label} 구독 사용량을 읽지 못했습니다.`);
    const usage: AgentUsage = { engine, ...read, at: this.usages.get(bucket)!.at, ...accountTag, ...(read.windows.length ? {} : { reason: `${label}에 로그인한 계정은 구독 한도를 알려 주지 않습니다.` }) };
    this.lastUsage.set(bucket, usage);
    return usage;
  }

  allModels(): Promise<NativeBotModels[]> {
    return Promise.all(NATIVE_BOT_ENGINES.map((engine) => this.models(engine)));
  }
}
