import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { selfCommand } from "../../web/control";

/** Relay가 만든 작업 폴더에만 둔다. 다른 실행·하위 에이전트의 입력은 소비하지 않는다. */
export function installSteeringHook(home: string) {
  const folder = path.join(home, ".agents");
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "hooks.json");
  const hooks = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const command = [...selfCommand().map(part => '"' + part.replaceAll("\\", "/") + '"'), "bot-steer"].join(" ");
  const handler = [{ type: "command", command, timeout: 10 }];
  const next = { PreInvocation: handler, PostInvocation: handler };
  if (JSON.stringify(hooks["relay-steer"]) === JSON.stringify(next)) return;
  hooks["relay-steer"] = next;
  const temp = file + "." + process.pid;
  writeFileSync(temp, JSON.stringify(hooks, null, 2));
  renameSync(temp, file);
}

export function steeringSteps(event: { hookEventName?: string; conversationId?: string; rootConversationId?: string }, file = process.env.RELAY_BOT_CONTROL) {
  if (!file || !existsSync(file) || (event.rootConversationId && event.rootConversationId !== event.conversationId)) return {};
  if (event.hookEventName !== "PreInvocation" && event.hookEventName !== "PostInvocation") return {};
  const cursor = file + ".cursor";
  const offset = existsSync(cursor) ? Number(readFileSync(cursor, "utf8")) : 0;
  const data = readFileSync(file);
  const end = data.lastIndexOf(10) + 1;
  if (end <= offset) return {};
  const injectSteps = data.subarray(offset, end).toString("utf8").trimEnd().split("\n").map(line => ({ userMessage: JSON.parse(line).message.content[0].text }));
  writeFileSync(cursor, String(end));
  return { injectSteps, ...(event.hookEventName === "PostInvocation" ? { terminationBehavior: "force_continue" } : {}) };
}
