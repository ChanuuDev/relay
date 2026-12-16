import type { ChatAttachment, ChatContext, NativeBot, NativeBotEngine } from "@relay/core";
import { antigravityEngine } from "./antigravity.engine";
import { claudeEngine } from "./claude.engine";
import { codexEngine } from "./codex.engine";
import { grokEngine } from "./grok.engine";
import type { EngineState } from "./progress";

/** 봇에게 시킬 차례 하나. 엔진은 이것으로 CLI에 넘길 인자와 글을 만든다. */
export type EngineTurn = {
  bot: NativeBot;
  /** 봇의 집 폴더. 지침과 기억이 여기 있다. */
  home: string;
  /** CLI를 띄울 폴더. 스페이스에 작업 디렉토리를 정했으면 그 폴더이고, 없으면 집 폴더다. */
  cwd?: string;
  /** 채팅 제목. */
  title: string;
  text: string;
  sessionId: string;
  resume: boolean;
  attachments: readonly ChatAttachment[];
  /** 허락하지 않은 일을 하려 할 때 화면에 물어본다(Claude Code, 작업 수준의 Codex). */
  ask: boolean;
  /** 에이전트의 질문을 화면에서 받아 답한다. 허락과 따로 정한다(전체 액세스에서도, 「화면에서 허락받기」를 끈 봇에서도 받는다). */
  question: boolean;
  /** Antigravity를 `agy acp`로 돌린다(설정으로 켠 전체 액세스의 일반 채팅). 없으면 기존 stream-json이다. */
  transport?: "acp";
  /** 실행기가 이 차례의 글과 설정을 적을 자리. */
  files: { text: string; settings: string; mcp: string };
};

/** 실행기가 할 일: args로 띄우고, stdin을 표준 입력에 주고, settings·mcp를 파일로 적는다. */
export type EngineCommand = { args: string[]; stdin: string; settings?: Record<string, unknown>; mcp?: string; /** 이 차례에만 더 줄 환경 변수. */ env?: Record<string, string> };

/** 집 폴더가 아닌 곳(스페이스의 작업 디렉토리)에서 띄우는 차례인지. */
export const startsApart = (turn: Pick<EngineTurn, "home" | "cwd">): boolean => Boolean(turn.cwd) && turn.cwd !== turn.home;

/** 에이전트 CLI 하나를 봇으로 돌리는 법. */
export type BotEngine = {
  id: NativeBotEngine;
  /** 줄 모양과 권한을 확인한 CLI 버전. */
  testedVersion: string;
  /** 도는 중에 같은 실행에 말을 더할 수 있다. */
  live: boolean;
  /** 세션 ID를 CLI가 정한다. 아니면 Relay가 정해 넘긴다. */
  ownsSession: boolean;
  /** CLI에 더 줄 환경 변수. */
  env?: (bot: EngineTurn["bot"]) => Record<string, string> | undefined;
  command(turn: EngineTurn): EngineCommand;
  /** 받은 줄 하나를 진행 상태에 반영한다. */
  reduce(state: EngineState, line: string): void;
  /** 줄에 적히지 않는 컨텍스트 사용량을 CLI가 남긴 세션 기록에서 읽는다. */
  readContext?(sessionId: string): ChatContext | null;
};

export const BOT_ENGINES: Record<NativeBotEngine, BotEngine> = { claude: claudeEngine, codex: codexEngine, antigravity: antigravityEngine, grok: grokEngine };
