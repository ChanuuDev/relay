import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { NATIVE_BOT_LEVEL_LABELS, NATIVE_BOT_LEVELS, type NativeBot, type NativeBotInput } from "@relay/core";
import { RelayError } from "../../errors";
import type { NativeBots } from "./index";
import type { Author } from "./self";
import { turnBotId, turnRun } from "./turn";

/*
 * 봇은 자기 차례에서 다른 봇을 만들고 고칠 수 있지만, 자기 자신에게 준 것은 넓히지 못한다.
 * 막는 것: 권한 수준 올리기, 폴더·허락 규칙·MCP 서버 더하기, 자기 SOUL.md의 고정 영역 바꾸기. 줄이거나 빼는 일과 이름·모델 바꾸기는 된다.
 * 연결 계정과 자료 접근은 어느 봇의 차례에서도 바꾸지 못한다(connector-cli·access-cli).
 */

const refuse = (what: string): never => { throw new RelayError("FORBIDDEN", `봇은 자기 ${what} 못합니다. 필요한 까닭을 답에 적어 사용자에게 Bots에서 바꿔 달라고 청하세요.`, 2, 403); };
const servers = (mcp: string): Record<string, unknown> => { try { return (JSON.parse(mcp || "{}") as { mcpServers?: Record<string, unknown> }).mcpServers ?? {}; } catch { return {}; } };
const fold = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
const inside = (outer: string, inner: string) => { const relative = path.relative(fold(path.resolve(outer)), fold(path.resolve(inner))); return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative)); };

/** 이 명령을 부른 차례가 바로 그 봇의 것인가 */
export const isSelf = (bot: NativeBot) => turnBotId() === bot.id;

export function checkOwnReach(bot: NativeBot, patch: Partial<NativeBotInput>) {
  if (!isSelf(bot)) return;
  if (patch.level !== undefined && NATIVE_BOT_LEVELS.indexOf(patch.level) > NATIVE_BOT_LEVELS.indexOf(bot.level)) refuse(`권한 수준을 올리지(${NATIVE_BOT_LEVEL_LABELS[bot.level]} → ${NATIVE_BOT_LEVEL_LABELS[patch.level]})`);
  const folder = patch.projectPaths?.find((item) => !bot.projectPaths.some((own) => inside(own, item)));
  if (folder !== undefined) refuse("프로젝트 폴더를 더하지");
  if (patch.allowedTools?.some((rule) => !bot.allowedTools.includes(rule))) refuse("허락 규칙을 더하지");
  if (patch.mcp !== undefined) {
    const own = servers(bot.mcp);
    if (Object.entries(servers(patch.mcp)).some(([name, server]) => !isDeepStrictEqual(own[name], server))) refuse("MCP 서버를 더하거나 바꾸지");
  }
}

/** `relay bot soul`로 고친 사람. 봇의 차례면 이력에 봇으로 남기고, 자기 성격이면 자율 영역만 바꾸게 한다. */
export function soulAuthor(bots: NativeBots, bot: NativeBot): Author {
  const caller = turnBotId();
  if (!caller) return { by: "owner" };
  const run = turnRun(bots, caller), from = { by: "bot" as const, ...(run ? { runId: run.id, ...(run.threadId ? { chatId: run.threadId } : {}) } : {}) };
  return caller === bot.id ? from : { ...from, fixed: true, note: `「${bots.store.bot(caller)?.name ?? caller}」 봇이 고쳤습니다.` };
}
