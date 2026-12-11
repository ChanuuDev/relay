/*
 * 채팅 입력창의 `/`(스킬·명령·MCP 서버)와 `@`(파일·폴더). 화면(입력창과 말풍선)과 서버(봇에게 보낼 글)가 같은 규칙으로 글을 읽는다.
 */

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
