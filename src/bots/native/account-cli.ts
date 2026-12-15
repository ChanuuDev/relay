import type { Command } from "commander";
import {
  NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINES, parseAccountEngine, parseAccountLabel, parseAccountSelector,
  type AgentAccount, type EngineAccountsView, type NativeBotEngine,
} from "@relay/core";
import { loadConfig } from "../../config";
import { invalid } from "../../errors";
import { AccountManager } from "./accounts";
import { findCli } from "./catalog";

/** `relay account`: Orca처럼 에이전트별 다중 계정을 로그인·저장·전환·삭제한다. */

type Tools = { asciiJson: (value: unknown) => string };

const print = (command: Command, tools: Tools, data: unknown, text: string): void =>
  void process.stdout.write(command.optsWithGlobals().json ? `${tools.asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));

function createManager(command: Command): AccountManager {
  const config = loadConfig(command.optsWithGlobals().dataDir);
  return new AccountManager({
    dataDirectory: config.dataDirectory,
    resolveCli: (engine) => findCli(engine, config.bots?.native),
  });
}

function formatAccount(account: AgentAccount): string {
  const mark = account.active ? "*" : " ";
  const parts = [
    account.label,
    ...(account.email && account.email !== account.label ? [account.email] : []),
    ...(account.plan ? [account.plan] : []),
    account.signedIn ? "로그인됨" : "미로그인",
    ...(account.currentOs ? ["OS 활성"] : []),
    `ID: ${account.id}`,
  ];
  return `  ${mark} ${parts.join(" · ")}`;
}

function formatEngine(view: EngineAccountsView): string {
  const note = view.globalSwitch ? " (전환 시 OS 전역 로그인 변경)" : "";
  return [
    `${NATIVE_BOT_ENGINE_LABELS[view.engine]} (${view.engine})${note}`,
    ...view.accounts.map(formatAccount),
  ].join("\n");
}

function resolveAgentOption(value: string | undefined, fallback?: NativeBotEngine): NativeBotEngine {
  if (value === undefined) {
    if (fallback) return fallback;
    invalid(`--agent <${NATIVE_BOT_ENGINES.join("|")}> 를 지정해 주세요.`);
  }
  return parseAccountEngine(value, "agent");
}

export function accountCommands(program: Command, tools: Tools) {
  const account = program
    .command("account")
    .description("에이전트 다중 계정 관리 (Claude Code·Codex·Antigravity·Grok 로그인·전환·삭제)");

  account
    .command("list")
    .description("이 PC에 등록된 에이전트 계정 목록과 현재 활성 계정")
    .option("--agent <engine>", `에이전트 필터: ${NATIVE_BOT_ENGINES.join(" | ")}`)
    .action((o: { agent?: string }, c: Command) => {
      const engine = o.agent !== undefined ? resolveAgentOption(o.agent) : undefined;
      const manager = createManager(c);
      const engines = manager.list(engine);
      const data = { schemaVersion: 1 as const, engines };
      print(c, tools, data, engines.map(formatEngine).join("\n\n"));
    });

  account
    .command("add")
    .description("에이전트 계정 추가 (새 로그인 또는 --current로 현재 시스템 로그인 스냅샷 저장)")
    .option("--agent <engine>", `에이전트: ${NATIVE_BOT_ENGINES.join(" | ")} (기본 claude)`, "claude")
    .option("--label <name>", "계정 표시 이름 (비우면 이메일이나 기본 이름)")
    .option("--current", "새로 로그인하지 않고 현재 시스템/OS 로그인을 그대로 저장")
    .option("--device-auth", "Codex·Grok 로그인 시 장치 코드(device-auth) 방식 사용")
    .option("--no-device-auth", "브라우저 직접 로그인 방식 사용")
    .action(async (o: { agent: string; label?: string; current?: boolean; deviceAuth?: boolean }, c: Command) => {
      const engine = resolveAgentOption(o.agent, "claude");
      const label = parseAccountLabel(o.label, false);
      const manager = createManager(c);
      const saved = o.current
        ? manager.snapshotCurrent(engine, { label, select: true })
        : await manager.loginInteractive(engine, { label, deviceAuth: o.deviceAuth });
      const data = { schemaVersion: 1 as const, ...saved };
      print(
        c,
        tools,
        data,
        `${NATIVE_BOT_ENGINE_LABELS[engine]} 계정을 추가하고 활성 계정으로 선택했습니다.\n${formatAccount(saved.account)}`,
      );
    });

  account
    .command("select")
    .description("다음 실행부터 쓸 에이전트 전역 활성 계정 선택 (Orca와 동일)")
    .requiredOption("--agent <engine>", `에이전트: ${NATIVE_BOT_ENGINES.join(" | ")}`)
    .requiredOption("--account <id|email|label|system>", "계정 ID, 이메일, 이름 또는 system")
    .action((o: { agent: string; account: string }, c: Command) => {
      const engine = resolveAgentOption(o.agent);
      const selector = parseAccountSelector(o.account);
      const manager = createManager(c);
      const view = manager.select(engine, selector);
      const active = view.accounts.find((item) => item.active);
      const data = { schemaVersion: 1 as const, engine: view };
      print(
        c,
        tools,
        data,
        `${NATIVE_BOT_ENGINE_LABELS[engine]} 활성 계정을 변경했습니다: ${active?.label ?? view.selectedId} (${view.selectedId})${view.globalSwitch ? "\n이 PC의 Antigravity 전역 로그인도 함께 전환되었습니다." : ""}`,
      );
    });

  account
    .command("rename")
    .description("등록된 관리 계정의 표시 이름 변경")
    .requiredOption("--agent <engine>", `에이전트: ${NATIVE_BOT_ENGINES.join(" | ")}`)
    .requiredOption("--account <id|email|label>", "계정 ID, 이메일 또는 현재 이름")
    .requiredOption("--label <name>", "새 이름")
    .action((o: { agent: string; account: string; label: string }, c: Command) => {
      const engine = resolveAgentOption(o.agent);
      const selector = parseAccountSelector(o.account);
      const label = parseAccountLabel(o.label, true)!;
      const manager = createManager(c);
      const view = manager.rename(engine, selector, label);
      const data = { schemaVersion: 1 as const, engine: view };
      print(c, tools, data, `계정 이름을 「${label}」으로 바꿨습니다.\n${formatEngine(view)}`);
    });

  account
    .command("rm")
    .description("등록된 관리 계정과 격리된 인증 데이터 삭제 (system은 삭제할 수 없다)")
    .requiredOption("--agent <engine>", `에이전트: ${NATIVE_BOT_ENGINES.join(" | ")}`)
    .requiredOption("--account <id|email|label>", "계정 ID, 이메일 또는 이름")
    .action((o: { agent: string; account: string }, c: Command) => {
      const engine = resolveAgentOption(o.agent);
      const selector = parseAccountSelector(o.account);
      const manager = createManager(c);
      const result = manager.remove(engine, selector);
      const data = { schemaVersion: 1 as const, ...result };
      print(c, tools, data, `${NATIVE_BOT_ENGINE_LABELS[engine]} 계정을 삭제했습니다: ${result.id}`);
    });
}
