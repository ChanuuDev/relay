/*
 * 채팅 입력창의 `/`(스킬·명령·MCP 서버)와 `@`(파일·폴더). 화면(입력창과 말풍선)과 서버(봇에게 보낼 글)가 같은 규칙으로 글을 읽는다.
 */

import type { NativeBotEngine } from "./native-bot.js";

export const CHAT_COMMAND_KINDS = ["skill", "mcp", "command"] as const;
/** skill은 스킬, mcp는 MCP 서버, command는 에이전트 CLI에 들어 있는 명령이다. */
export type ChatCommandKind = (typeof CHAT_COMMAND_KINDS)[number];

export type ChatCommand = {
  kind: ChatCommandKind;
  /** 글에 적는 이름(앞의 `/`는 뺀다). MCP 서버는 `mcp:이름`이다. */
  name: string;
  description: string;
  /** 이름 뒤에 적을 것의 안내(`[파일 이름]`). */
  hint?: string;
  /** 어디에서 온 것인지 짧은 이름(내 스킬, 플러그인 이름, 프로젝트 등). */
  origin?: string;
  /** 다르게 부르는 이름. 찾을 때 함께 본다. */
  aliases?: string[];
  /** 이 봇에 아직 켜지 않은 MCP 서버. 켜야 쓸 수 있다. */
  off?: boolean;
};
export type ChatCommandsResponse = { schemaVersion: 1; items: ChatCommand[]; error?: string };

export type ChatGoalCommand = { action: "set"; objective: string } | { action: "get" | "clear" | "pause" | "resume" };

/** 사용자 본문 첫 단어만 명령이다. 과거 대화·첨부 안내·코드 예시에서 목표를 시작하지 않는다. */
export function chatGoalCommand(text?: string): ChatGoalCommand | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/i.exec(text?.trim() ?? "");
  if (!match) return null;
  const objective = match[1]?.trim() ?? "";
  switch (objective.toLowerCase()) {
    case "": case "status": case "get": return { action: "get" };
    case "clear": case "stop": case "off": case "reset": case "none": case "cancel": return { action: "clear" };
    case "pause": return { action: "pause" };
    case "resume": return { action: "resume" };
    default: return { action: "set", objective };
  }
}

/** 입력창과 실행 PC가 같은 조건으로 거절해야 제어 문구가 새 목표로 잘못 등록되지 않는다. */
export function chatGoalError(engine: NativeBotEngine, goal: ChatGoalCommand, hasAttachments: boolean): string | null {
  if (goal.action === "set") {
    return engine !== "antigravity" && Array.from(goal.objective).length > 4_000
      ? "목표 조건은 4,000자까지 입력할 수 있습니다. 긴 참고 자료는 첨부해 주세요." : null;
  }
  if (hasAttachments) return "목표 제어 명령은 첨부 없이 보내 주세요.";
  if (engine !== "codex" && (goal.action === "pause" || goal.action === "resume"))
    return "이 에이전트는 목표 일시정지와 재개 명령을 지원하지 않습니다. /goal 뒤에 조건을 적어 다시 시작해 주세요.";
  return null;
}

/** 터미널 UI 없이 채팅에서 실행할 수 있는 명령. */
const COMMON: Omit<ChatCommand, "kind">[] = [
  { name: "goal", hint: "[이룰 조건]", description: "적은 조건이 이루어질 때까지 멈추지 않고 이어서 일합니다" },
  { name: "model", hint: "[모델] [--reasoning=강도]", description: "이 채팅에서 쓸 모델을 고릅니다" },
  { name: "effort", aliases: ["reasoning"], hint: "[강도]", description: "현재 모델의 추론 강도를 고릅니다" },
  { name: "plan", hint: "[할 일]", description: "이번 요청은 플랜 모드에서 계획만 세웁니다" },
  { name: "compact", description: "지금까지 나눈 대화를 요약해 컨텍스트를 줄입니다" },
  { name: "status", description: "이 채팅의 모델, 추론 강도, 권한과 컨텍스트 사용량을 봅니다" },
  { name: "permissions", aliases: ["approvals"], description: "이 봇의 권한 설정을 엽니다" },
  { name: "skills", description: "사용할 수 있는 스킬을 찾습니다" },
  { name: "mcp", description: "사용할 수 있는 MCP 서버를 찾습니다" },
  { name: "mention", description: "파일이나 폴더를 찾아 첨부합니다" },
  { name: "new", aliases: ["clear"], description: "기존 대화를 남겨 두고 새 채팅을 엽니다" },
  { name: "rename", hint: "[새 제목]", description: "이 채팅의 이름을 바꿉니다" },
  { name: "copy", description: "마지막 답변을 복사합니다" },
  { name: "help", description: "채팅에서 쓸 수 있는 명령을 봅니다" },
];

const ENGINE_COMMANDS: Record<NativeBotEngine, Omit<ChatCommand, "kind">[]> = {
  codex: [
    { name: "persistent", aliases: ["persistant"], hint: "[on | off | 할 일]", description: "이 채팅에서 지속 모드를 켜거나 이전 추론 강도로 돌아갑니다" },
    { name: "review", hint: "[검토할 내용]", description: "Codex로 변경한 코드나 지정한 내용을 검토합니다" },
    { name: "recap", description: "지금까지 한 일과 남은 일을 간추립니다" },
    { name: "init", description: "프로젝트를 살펴보고 AGENTS.md 작성을 돕습니다" },
    { name: "diff", description: "작업 폴더의 Git 변경 사항을 봇에게 요청합니다" },
    { name: "pwd", description: "봇에게 현재 작업 디렉토리를 확인합니다" },
    { name: "usage", description: "Codex 구독 사용량을 봅니다" },
  ],
  antigravity: [
    { name: "usage", aliases: ["quota"], description: "Antigravity 모델별 사용량을 봅니다" },
    { name: "grill-me", hint: "[주제]", description: "작업 전에 한 가지씩 질문하며 요구사항을 정리합니다" },
    { name: "browser", hint: "[할 일]", description: "브라우저에서 할 일을 맡깁니다" },
    { name: "swarm", hint: "[할 일]", description: "여러 에이전트가 나누어 맡을 작업을 지정합니다" },
  ],
  claude: [], // 나머지는 Claude Code가 initialize에서 알려 준다.
  grok: [],
};

export function chatBuiltins(engine: NativeBotEngine): ChatCommand[] {
  return engine === "grok" ? [] : [...COMMON, ...ENGINE_COMMANDS[engine]].map(item => ({ ...item, kind: "command" }));
}

/** 설정을 바꾸는 명령은 직접 보낸 말의 첫 단어가 정확히 일치해야 한다. */
export function chatBuiltin(engine: NativeBotEngine, text: string) {
  const match = /^\/([a-z-]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const name = match[1]!.toLowerCase();
  const command = chatBuiltins(engine).find(item => item.name === name || item.aliases?.includes(name));
  return command ? { name: command.name, argument: match[2]?.trim() ?? "" } : null;
}

/** `@`로 찾은 파일·폴더 하나. at은 글에 적는 경로(작업 폴더 안이면 상대 경로)다. */
export type ChatFileHit = { kind: "file" | "directory"; name: string; path: string; at: string };
/** truncated면 더 있다. inside는 그 폴더 안을 본 것이다(찾은 것이 아니다). */
export type ChatFilesResponse = { schemaVersion: 1; items: ChatFileHit[]; truncated: boolean; inside?: ChatFileHit };

/** 글 안의 한 토막. end는 토막 다음 글자의 자리다. */
export type ChatToken = { start: number; end: number; value: string };

const COMMAND = /(^|\s)\/([^\s/]+)(?=\s|$)/g;
const MENTION = /(^|[\s([{「『"'])@(?:"([^"\n]+)"|([^\s"]+))/g;
const NAME_CHAR = /[\p{L}\p{N}_:.-]/u;

/** 글 속의 `/이름`들. 글 맨 앞이나 공백 뒤에 있고, 이름 안에 `/`가 없는 것만이다(경로는 아니다). */
export function chatCommandTokens(text: string): ChatToken[] {
  return [...text.matchAll(COMMAND)].map((match) => {
    const start = match.index + match[1]!.length;
    return { start, end: start + 1 + match[2]!.length, value: match[2]! };
  });
}

/**
 * `/pdf로 만들어 줘`처럼 이름 뒤에 조사나 문장 부호가 붙은 것까지 헤아려, 아는 이름 가운데 맞는 것을 찾는다.
 * 앞부분이 우연히 같은 것(`/pdfx`)은 고르지 않는다.
 */
export function chatCommandName(value: string, known: (name: string) => boolean): string | null {
  if (known(value)) return value;
  for (let length = value.length - 1; length > 0; length -= 1) {
    const next = value[length]!;
    // 이름에 들어가는 로마자·숫자·기호가 이어지면 다른 이름이다. 한글이나 문장 부호가 이어지면 조사로 본다.
    if (/[A-Za-z0-9_:-]/.test(next)) continue;
    const name = value.slice(0, length);
    if (known(name)) return name;
  }
  return null;
}

/** 글 속의 `@경로`들. 공백이 든 경로는 `@"경로"`로 적는다. */
export function chatMentionTokens(text: string): ChatToken[] {
  return [...text.matchAll(MENTION)].map((match) => {
    const start = match.index + match[1]!.length;
    return { start, end: match.index + match[0].length, value: match[2] ?? match[3]! };
  });
}

/** 글에 적을 `@경로`. 공백이나 따옴표 밖에서 끊길 글자가 있으면 따옴표로 감싼다. */
export const chatMentionText = (at: string) => (/[\s"'()[\]{}「」『』,;]/.test(at) ? `@"${at.replaceAll("\"", "")}"` : `@${at}`);

export type ChatTrigger = {
  kind: "command" | "file";
  /** 바꿀 자리. `/`나 `@`부터 이어진 글자 끝까지다. */
  start: number;
  end: number;
  /** 캐럿 앞까지 친 글자(`/`·`@`와 따옴표는 뺀다). */
  query: string;
};

/**
 * 캐럿 자리에서 `/`·`@`를 치는 중인지. 글 맨 앞이나 공백 뒤에서 시작하고 아직 공백을 치지 않았을 때만이다.
 * `/`는 이름 안에 또 `/`가 나오면(경로를 치는 것) 닫힌다.
 */
export function chatTrigger(text: string, caret: number): ChatTrigger | null {
  const before = text.slice(0, caret);
  const quoted = /(?:^|[\s([{「『"'])@"([^"\n]*)$/.exec(before);
  if (quoted) {
    const start = caret - quoted[1]!.length - 2;
    const close = /^[^"\n]*"?/.exec(text.slice(caret))![0].length;
    // 닫는 따옴표를 아직 치지 않았으면 뒤의 글까지 삼키지 않는다.
    return { kind: "file", start, end: text[caret + close - 1] === "\"" && close > 0 ? caret + close : caret, query: quoted[1]! };
  }
  const open = /(^|\s)([/@])([^\s]*)$/.exec(before) ?? /([([{「『])(@)([^\s]*)$/.exec(before);
  if (!open) return null;
  const [, , sign, query] = open as unknown as [string, string, string, string];
  if (query.includes("\"")) return null;
  if (sign === "/" && (query.includes("/") || (query !== "" && ![...query].every((char) => NAME_CHAR.test(char))))) return null;
  const rest = /^[^\s"]*/.exec(text.slice(caret))![0];
  // 캐럿 뒤에 이어진 글이 이름이 아니면(`/`가 또 있으면) 캐럿까지만 바꾼다.
  return { kind: sign === "/" ? "command" : "file", start: caret - query.length - 1, end: caret + (sign === "/" && rest.includes("/") ? 0 : rest.length), query };
}
