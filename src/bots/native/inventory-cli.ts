import { readFileSync } from "node:fs";
import type { Command } from "commander";
import { loadConfig } from "../../config";
import { withNativeBots } from "./index";
import { inventoryAction, type InventoryRequest } from "./inventory-api";
import { refuse } from "./inventory-scan";
import { requestInstall } from "./inventory-chat";
import { external } from "./inventory-external";
import { needTurnRun, turnBotId } from "./turn";

export function inventoryCommands(program: Command, asciiJson: (value: unknown) => string) {
  const root = program.command("inventory").description("봇 도구 조회·배정 변경안과 승인");
  root.command("search").description("공개 GitHub 스킬 또는 npm MCP·CLI 검색")
    .requiredOption("--kind <kind>", "skill | mcp | cli").requiredOption("--query <query>")
    .action(async (opts, command: Command) => {
      const out = await withNativeBots(loadConfig(command.optsWithGlobals().dataDir), false, ctx =>
        external(ctx.adapter.inventoryEnvironment(), { kind: opts.kind, query: opts.query }));
      process.stdout.write(asciiJson(out) + "\n");
    });
  root.command("install").description("일반 채팅에서 인벤토리 등록·배정을 묻고 답변까지 기다립니다")
    .requiredOption("--file <file>", "목록의 baseRevision과 operations 또는 search 결과 한 건(choice)을 담은 JSON")
    .option("--delegated", "사용자가 이번 설치를 명시적으로 위임한 경우만 사용합니다. 확인되지 않으면 채팅에서 묻습니다.")
    .action(async (opts, command: Command) => {
      const bot = turnBotId();
      if (!bot) refuse("Relay 봇 채팅에서 사용하세요. 직접 등록은 Inventory 또는 plan과 apply를 사용하세요.");
      let body;
      try { body = JSON.parse(readFileSync(opts.file, "utf8").replace(/^\uFEFF/, "")); }
      catch { return refuse("등록 요청 JSON 파일을 읽을 수 없습니다."); }
      const out = await withNativeBots(loadConfig(command.optsWithGlobals().dataDir), false, ctx => {
        const run = needTurnRun(ctx, bot, "inventory install");
        return requestInstall(ctx.adapter.inventoryEnvironment(), ctx.runner.dir(run), run, body, !!opts.delegated,
          () => ctx.store.run(run.id)?.state === "running");
      });
      process.stdout.write(asciiJson(out) + "\n");
    });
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
