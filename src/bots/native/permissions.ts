import type { ChatAttachment, ChatDenial, NativeBot } from "@relay/core";

/**
 * 봇의 권한 수준을 Claude Code의 권한 규칙으로 옮긴다.
 *
 * - 읽기: `dontAsk`. 허락 목록에 없는 것은 묻지 않고 거부된다. 작업 폴더(집 폴더와 `--add-dir`) 안의 읽기는 목록 없이 된다.
 *   **`Read`를 이름만 허락하지 않는다.** 그러면 디스크 전체가 읽힌다. 첨부는 경로 규칙으로만 연다.
 * - 작업: `acceptEdits`. 작업 폴더 안의 고치기와 단순 파일 명령을 받아들이고, 그 밖의 명령은 허락 목록에 있어야 돈다.
 * - 전부: `bypassPermissions`.
 *
 * 모든 수준에서 Relay CLI를 쓸 수 있다. 일반 셸과 파일 접근 권한은 수준에 따라 정한다.
 */
export const RELAY_RULES = ["Bash(relay)", "Bash(relay *)", "Bash(relay.exe)", "Bash(relay.exe *)"];

/** 읽기 수준의 기본 도구. Write·Edit는 기억 폴더에 적을 때만 받아들여지고 그 밖에서는 거부된다. */
export const READ_LEVEL_TOOLS = ["Read", "Glob", "Grep", "Bash", "Skill", "Write", "Edit"];

/** 에이전트가 사용자에게 묻는 도구. 질문을 받는 차례에만 쓰게 하고, 읽기 수준에서는 기본 도구에 더한다. */
export const QUESTION_TOOL = "AskUserQuestion";

/**
 * 이 PC의 절대 경로를 권한 규칙의 경로(`//c/work/relay`)로 옮긴다.
 * 규칙의 경로는 gitignore 꼴이라 `*`·`?`·`[`·`]`가 무늬로 읽힌다. 경로에 든 그 글자는 `?`(한 글자)로 바꿔 그 파일이 그대로 맞게 한다.
 */
export function rulePath(target: string): string {
  const normalized = target.replaceAll("\\", "/").replace(/\/+$/, "");
  const drive = /^([A-Za-z]):\/?(.*)$/.exec(normalized);
  const body = drive ? `${drive[1]!.toLowerCase()}/${drive[2]}` : normalized.replace(/^\/+/, "");
  return `//${body.replace(/[*?[\]]/g, "?").replace(/\/+$/, "")}`;
}

/** 규칙 안에 넣을 수 없는 경로(괄호가 짝이 맞지 않거나 줄바꿈이 든 경로)는 규칙으로 만들지 않는다. */
function ruleSafe(target: string): boolean {
  if (/[\x00-\x1f]/.test(target)) return false;
  let depth = 0;
  for (const char of target) {
    if (char === "(") depth += 1;
    else if (char === ")") { depth -= 1; if (depth < 0) return false; }
  }
  return depth === 0;
}

/** 이번 말의 첨부를 읽게 하는 규칙. 파일은 그 파일만, 폴더는 그 아래 전부다. ID로 가리키는 첨부는 relay 명령으로 읽으므로 규칙이 없다. */
export function attachmentRules(attachments: readonly ChatAttachment[]): string[] {
  const rules = new Set<string>();
  for (const item of attachments) {
    if (!item.path || !ruleSafe(item.path)) continue;
    const target = rulePath(item.path);
    if (item.kind === "directory") rules.add(`Read(${target}/**)`);
    else if (item.kind === "file" || item.kind === "image" || item.kind === "upload" || item.kind === "chat") rules.add(`Read(${target})`);
  }
  return [...rules];
}

export type BotPermissions = {
  mode: "dontAsk" | "acceptEdits" | "bypassPermissions";
  /** `--tools`로 줄일 기본 도구. 없으면 CLI의 기본 도구를 모두 쓴다. */
  tools: string[] | null;
  allow: string[];
  deny: string[];
  /** `--add-dir`로 붙일 폴더. */
  directories: string[];
};

/** 봇의 수준과 이번 말의 첨부로 권한을 정한다. */
export function botPermissions(bot: Pick<NativeBot, "level" | "projectPaths" | "allowedTools">, attachments: readonly ChatAttachment[] = []): BotPermissions {
  const directories = [...new Set(bot.projectPaths)];
  if (bot.level === "full") return { mode: "bypassPermissions", tools: null, allow: [], deny: [], directories };
  const attached = attachmentRules(attachments);
  if (bot.level === "read") {
    return {
      mode: "dontAsk", tools: READ_LEVEL_TOOLS, directories,
      allow: [...RELAY_RULES, "Skill", ...attached], deny: [],
    };
  }
  return {
    mode: "acceptEdits", tools: null, directories,
    allow: [...new Set([...RELAY_RULES, "Skill", ...bot.allowedTools, ...attached])],
    deny: [],
  };
}

const WORD = /^[A-Za-z0-9][A-Za-z0-9._/@:+-]*$/;
/** 하위 명령으로 일을 나누는 도구. 이 도구들은 하위 명령까지 묶어 규칙을 권한다(`git status *`). */
const SUBCOMMAND_TOOLS = new Set(["git", "gh", "npm", "npx", "pnpm", "yarn", "bun", "bunx", "cargo", "go", "docker", "kubectl", "dotnet", "pip", "uv", "poetry", "make", "gradle", "mvn"]);

/**
 * 거부된 호출을 다음부터 허락하려면 봇 설정에 더할 규칙. 만들 수 없으면 null이다.
 * 여러 명령을 이은 줄(`&&`·`|`·`;`)과 이미 허락된 Relay 명령은 규칙을 권하지 않는다.
 */
export function suggestRule(tool: string, input: unknown): string | null {
  const record = input && typeof input === "object" ? input as Record<string, unknown> : {};
  if (tool === "Bash") {
    const command = typeof record.command === "string" ? record.command.trim() : "";
    if (!command || /[\n;&|`$<>()"']/.test(command)) return null;
    const [first, second] = command.split(/\s+/);
    if (!first || !WORD.test(first)) return null;
    // Relay 명령은 모든 수준에서 이미 허락되어 있다.
    if (first === "relay" || first === "relay.exe") return null;
    // 하위 명령이 있는 도구는 그 하위 명령까지(`git status *`), 그 밖에는 그 줄 그대로만 권한다. `rm *`처럼 넓은 규칙은 권하지 않는다.
    if (SUBCOMMAND_TOOLS.has(first) && second && /^[a-z][a-z0-9-]*$/.test(second)) return `Bash(${first} ${second} *)`;
    return command.length <= 120 && /^[A-Za-z0-9 ._/@:+=,-]+$/.test(command) ? `Bash(${command})` : null;
  }
  if (tool === "WebFetch") {
    try { const host = new URL(String(record.url)).hostname; return /^[A-Za-z0-9.-]+$/.test(host) ? `WebFetch(domain:${host})` : null; } catch { return null; }
  }
  if (tool === "WebSearch") return "WebSearch";
  if (/^mcp__[A-Za-z0-9_-]+$/.test(tool) && /^[A-Za-z][A-Za-z0-9_]*$/.test(tool)) return tool;
  return null;
}

/** 거부된 호출 하나를 화면에 보일 꼴로. */
export function denialOf(tool: string, input: unknown, detail: string | undefined): ChatDenial {
  const rule = suggestRule(tool, input);
  return { tool, ...(detail ? { detail } : {}), ...(rule ? { rule } : {}) };
}
