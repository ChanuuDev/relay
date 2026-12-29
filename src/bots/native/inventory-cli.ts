import { readFileSync } from "node:fs";
import type { Command } from "commander";
import { loadConfig } from "../../config";
import { withNativeBots } from "./index";
import { inventoryAction, type InventoryRequest } from "./inventory-api";
import { refuse } from "./inventory-scan";
import { requestInstall } from "./inventory-chat";
import { external } from "./inventory-external";
import { needTurnRun, turnBotId } from "./turn";
import { inventoryTool } from "./inventory-tools";

export function inventoryCommands(program: Command, asciiJson: (value: unknown) => string) {
  const root = program.command("inventory").description("인벤토리 보관·봇별 설정·이번 실행의 도구 사용");
  for (const action of ["tools", "skill", "cli", "mcp"] as const) {
    const sub = root.command(action).description({
      tools: "이번 실행에 켠 인벤토리 도구 검색", skill: "스킬 지침과 사본 폴더 확인",
      cli: "이 PC에서 쓸 실행 파일과 기본 인자 확인", mcp: "MCP 도구 목록 조회 또는 호출",
    }[action]);
    if (action === "tools") sub.option("--query <text>");
    else sub.argument("<name>");
    if (action === "mcp") sub.argument("[tool]").option("--input <file>", "호출 인자를 담은 JSON 파일").option("--cursor <cursor>");
    sub.action(async (...values) => {
      const command: Command = values.at(-1);
      const bot = turnBotId();
      if (!bot) refuse("실행 중인 Relay 봇에서 사용하세요. 봇별 설정은 inventory effective --bot으로 확인하세요.");
      const out = await withNativeBots(loadConfig(command.optsWithGlobals().dataDir), false, ctx => {
        const run = needTurnRun(ctx, bot, "inventory " + action);
        const current = ctx.runner.settings(run);
        if (!current) refuse("실행 중인 봇을 확인하세요.");
        return inventoryTool(ctx.adapter.inventoryEnvironment(), current, ctx.runner.dir(run), {
          kind: action === "tools" ? undefined : action, name: command.args[0], tool: command.args[1], ...command.opts(),
        });
      });
      process.stdout.write((command.optsWithGlobals().json ? asciiJson(out) : JSON.stringify(out, null, 2)) + "\n");
    });
  }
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
    if (action === "apply") sub.requiredOption("--plan <id>").requiredOption("--approve <id>", "검토한 요청 ID 재입력");
    if (action === "rollback") sub.requiredOption("--change <id>", "되돌릴 변경 ID · 검토 요청만 만듭니다");
    sub.action(async (opts, command: Command) => {
      const request: InventoryRequest = { action, engine: opts.engine, project: opts.project, botId: opts.bot, id: opts.plan ?? opts.change };
      if (action === "plan") {
        let body;
        try {
          body = JSON.parse(readFileSync(opts.file, "utf8").replace(/^\uFEFF/, ""));
        } catch {
          return refuse("요청 JSON 파일을 읽을 수 없습니다.");
        }
        request.baseRevision = body.baseRevision;
        request.operations = body.operations;
      }
      if (action === "apply" && opts.approve !== opts.plan) refuse("검토한 요청 ID가 다릅니다.");
      const actor = turnBotId();
      const out = await withNativeBots(loadConfig(command.optsWithGlobals().dataDir), false, (ctx) =>
        inventoryAction(ctx, request, actor ? "bot:" + actor : "owner")
      );
      process.stdout.write((command.optsWithGlobals().json ? asciiJson(out) : JSON.stringify(out, null, 2)) + "\n");
    });
  }
}
