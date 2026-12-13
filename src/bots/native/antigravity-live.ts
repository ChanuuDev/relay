import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { selfCommand } from "../../web/control";

const isPlainObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function readHooks(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function readCursor(cursorFile: string, limit: number): number {
  if (!existsSync(cursorFile)) return 0;
  try {
    const value = Number(readFileSync(cursorFile, "utf8").trim());
    return Number.isFinite(value) && value >= 0 ? Math.min(Math.trunc(value), limit) : 0;
  } catch {
    return 0;
  }
}

function parseSteerText(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { message?: { content?: Array<{ text?: unknown }> } };
    const text = parsed?.message?.content?.[0]?.text;
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
}

/** Relay가 만든 작업 폴더에만 둔다. 다른 실행·하위 에이전트의 입력은 소비하지 않는다. */
export function installSteeringHook(home: string) {
  const folder = path.join(home, ".agents");
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "hooks.json");
  const hooks = readHooks(file);
  const command = [...selfCommand().map(part => '"' + part.replaceAll("\\", "/") + '"'), "bot-steer"].join(" ");
  const handler = [{ type: "command", command, timeout: 10 }];
  const next = { PreInvocation: handler, PostInvocation: handler };
  if (JSON.stringify(hooks["relay-steer"]) === JSON.stringify(next)) return;
  hooks["relay-steer"] = next;
  const temp = `${file}.${process.pid}.${randomUUID()}`;
  writeFileSync(temp, JSON.stringify(hooks, null, 2));
  renameSync(temp, file);
}

/** 커서 이후 아직 훅이 읽지 못한 추가 말의 개수를 센다. */
export function unconsumedSteeringCount(file: string, cursorFile = `${file}.cursor`): number {
  if (!existsSync(file)) return 0;
  try {
    const data = readFileSync(file);
    const end = data.lastIndexOf(10) + 1;
    const offset = readCursor(cursorFile, data.length);
    if (end <= offset) return 0;
    return data.subarray(offset, end).toString("utf8").split("\n").filter((line) => parseSteerText(line) !== null).length;
  } catch {
    return 0;
  }
}

export function steeringSteps(event: { hookEventName?: string; conversationId?: string; rootConversationId?: string }, file = process.env.RELAY_BOT_CONTROL) {
  if (!file || !existsSync(file) || (event.rootConversationId && event.rootConversationId !== event.conversationId)) return {};
  if (event.hookEventName !== "PreInvocation" && event.hookEventName !== "PostInvocation") return {};
  const cursor = file + ".cursor";
  const data = readFileSync(file);
  const end = data.lastIndexOf(10) + 1;
  const offset = readCursor(cursor, data.length);
  if (end <= offset) return {};
  const injectSteps = data.subarray(offset, end).toString("utf8").split("\n")
    .map(parseSteerText)
    .filter((text): text is string => text !== null)
    .map((userMessage) => ({ userMessage }));
  writeFileSync(cursor, String(end));
  if (!injectSteps.length) return {};
  return { injectSteps, ...(event.hookEventName === "PostInvocation" ? { terminationBehavior: "force_continue" } : {}) };
}
