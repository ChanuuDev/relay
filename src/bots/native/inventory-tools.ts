import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { NativeBot } from "@relay/core";
import { catalog, hasCatalog } from "./inventory";
import { executable, refuse, skillFolder, type Environment, type Kind } from "./inventory-scan";

type Lookup = { kind?: Kind; name?: string; query?: string; tool?: string; input?: string; cursor?: string };

/** Only the running turn can name its directory. Intersect its snapshot with the bot's current grants. */
export async function inventoryTool(env: Environment, bot: NativeBot, dir: string, request: Lookup) {
  const file = path.join(dir, "inventory.json");
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  const active = saved?.botId === bot.id && saved.engine === bot.engine && Array.isArray(saved.tools);
  const { kind, name } = request;
  const available = active && hasCatalog(env) ? catalog(env, db => {
    const { rules } = db.current().state;
    return rules.filter(r => r.botId === bot.id && r.action === "pin" && (r.scope === "all" || r.scope === bot.engine) &&
      saved.tools.some(([id, digest]: string[]) => id === r.tool.id && digest === r.tool.digest))
      .map(r => r.tool);
  }) : [];
  if (!kind) {
    const query = request.query?.trim().toLowerCase() ?? "";
    const tools = available.filter(t => [t.name, t.description, t.kind].join(" ").toLowerCase().includes(query));
    return { tools: tools.map(({ name, kind, description }) => ({ name, kind, description, command: "relay inventory " + kind + " " + name })) };
  }
  const tool = available.find(t => t.name === name && t.kind === kind);
  if (!tool) refuse("이 실행에서 사용할 수 없는 도구입니다. 봇의 인벤토리를 확인하세요.");
  const def = catalog(env, db => db.definition(tool));
  if (kind === "skill") {
    const folder = path.join(dir, "inventory", skillFolder(tool.name));
    const text = def.content?.["SKILL.md"];
    if (!text) refuse("스킬 사본이 없습니다. 다시 가져오세요.");
    return { name, folder, file: path.join(folder, "SKILL.md"), text: Buffer.from(text, "base64").toString("utf8"), files: Object.keys(def.content!) };
  }
  if (bot.level !== "full" || saved.level !== "full") refuse("이 명령은 전체 액세스 실행에서만 사용할 수 있습니다.");
  if (def.entry && !existsSync(def.entry)) refuse("설치 파일을 찾을 수 없습니다.");
  if (kind === "cli") {
    if (!def.location || !executable(def.location)) refuse("이 PC에서 명령을 찾을 수 없습니다.");
    return { name, argv: [def.location, ...(def.entry ? [def.entry] : [])] };
  }
  if (!def.server) refuse("MCP 설정 사본이 없습니다.");
  let args: unknown = {};
  if (request.input) {
    if (!request.tool) refuse("호출할 MCP 도구 이름을 지정하세요.");
    try { args = JSON.parse(readFileSync(request.input, "utf8").replace(/^\uFEFF/, "")); }
    catch { refuse("MCP 인자 JSON 파일을 읽을 수 없습니다."); }
    if (!args || typeof args !== "object" || Array.isArray(args)) refuse("MCP 인자는 JSON 객체로 입력하세요.");
  }
  const { runMcp } = await import("./inventory-mcp");
  return runMcp(def.server, request.tool, args as Record<string, unknown>, request.cursor);
}
