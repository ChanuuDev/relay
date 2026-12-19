import { readFileSync } from "node:fs";
import type { Command } from "commander";
import { loadConfig } from "../../config";
import { withNativeBots } from "./index";
import { inventoryAction, type InventoryRequest } from "./inventory-api";
import { refuse } from "./inventory-scan";
import { turnBotId } from "./turn";

export function inventoryCommands(program: Command, asciiJson: (value: unknown) => string) {
  const root = program.command("inventory").description("봇 도구 조회·배정 변경안과 승인");
  for (const action of ["list", "scan", "effective", "plan", "apply", "rollback"]) {
    const sub = root.command(action);
    if (action === "scan" || action === "effective") sub.option("--engine <engine>").option("--project <id>");
    if (action === "effective") sub.requiredOption("--bot <id>");
    if (action === "plan")
      sub.requiredOption(
        "--file <file>",
        '{"baseRevision":0,"operations":[{"op":"import","targetId":"후보 ID"},{"op":"pin","targetId":"후보 ID","botId":"봇 ID"}]}'
      );
    if (action === "apply") sub.requiredOption("--plan <id>").requiredOption("--approve <id>", "검토한 변경안 ID 재입력");
    if (action === "rollback") sub.requiredOption("--change <id>", "되돌릴 변경 ID · 변경안만 만듭니다");
    sub.action(async (opts, command: Command) => {
      const request: InventoryRequest = { action, engine: opts.engine, project: opts.project, botId: opts.bot, id: opts.plan ?? opts.change };
      if (action === "plan") {
        let body;
        try {
          body = JSON.parse(readFileSync(opts.file, "utf8").replace(/^\uFEFF/, ""));
        } catch {
          return refuse("변경안 JSON 파일을 읽을 수 없습니다.");
        }
        request.baseRevision = body.baseRevision;
        request.operations = body.operations;
      }
      if (action === "apply" && opts.approve !== opts.plan) refuse("검토한 변경안 ID가 다릅니다.");
      const actor = turnBotId();
      const out = await withNativeBots(loadConfig(command.optsWithGlobals().dataDir), false, (ctx) =>
        inventoryAction(ctx, request, actor ? "bot:" + actor : "owner")
      );
      process.stdout.write((command.optsWithGlobals().json ? asciiJson(out) : JSON.stringify(out, null, 2)) + "\n");
    });
  }
}
