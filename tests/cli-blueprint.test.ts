import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BlueprintStore } from "../src/blueprint/blueprint.store";
import { NoteStore } from "../src/notes/notes.store";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/database";
import { cleanup, root, temporary } from "./helpers";

function runCli(dir: string, args: string[], extraEnv: Record<string, string> = {}) {
  const res = Bun.spawnSync([process.execPath, path.join(root, "src/index.ts"), ...args, "--data-dir", dir], {
    cwd: root,
    env: { ...process.env, RELAY_DATA_DIR: dir, ...extraEnv },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: res.exitCode, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
}

/** 가짜 orca CLI 래퍼를 임시 폴더에 만든다(실제 사용자 Orca 봇을 건드리지 않기 위함). */
function createFakeOrcaCli(dir: string): { cliPath: string; logPath: string } {
  const logPath = path.join(dir, "orca-calls.json");
  const scriptPath = path.join(dir, "fake-orca.mjs");
  const script = `
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
let stdin = "";
if (!process.stdin.isTTY) {
  try { stdin = readFileSync(0, "utf8"); } catch {}
}
appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, stdin }) + "\\n");
if (args[0] === "status") {
  process.stdout.write(JSON.stringify({ ok: true, result: { app: { running: true }, runtime: { reachable: true, appVersion: "1.4.999" } } }));
} else if (args[0] === "bot" && args[1] === "list") {
  process.stdout.write(JSON.stringify({ ok: true, result: { bots: [{ id: "bot-demo", name: "demo-bot", agent: "codex", paused: false, specialty: "테스트용" }] } }));
} else if (args[0] === "bot" && args[1] === "chats") {
  process.stdout.write(JSON.stringify({ ok: true, result: { chats: [{ id: "chat-home", title: "Home", home: true }] } }));
} else if (args[0] === "orchestration" && args[1] === "send") {
  process.stdout.write(JSON.stringify({ ok: true, result: { chatId: "chat-9", messageId: "msg-9" } }));
} else {
  process.stderr.write("unknown command");
  process.exit(1);
}
`;
  writeFileSync(scriptPath, script, "utf8");
  if (process.platform === "win32") {
    const cmdPath = path.join(dir, "fake-orca.cmd");
    writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, "utf8");
    return { cliPath: cmdPath, logPath };
  }
  const shPath = path.join(dir, "fake-orca.sh");
  writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, "utf8");
  chmodSync(shPath, 0o755);
  return { cliPath: shPath, logPath };
}

describe("relay blueprint CLI", () => {
  let dir: string;
  beforeEach(() => {
    dir = temporary();
    const db = openDatabase(loadConfig(dir));
    try {
      new NoteStore(db).apply({
        upserts: [
          { id: "note_api", kind: "note", parentId: null, title: "인증 명세", body: "JWT 만료는 15분이다.", position: null, createdAt: 1, updatedAt: 2 },
        ],
        deletes: [],
      });
      new BlueprintStore(db).apply({
        upserts: [{
          id: "bp_cli_0001",
          slug: "auth-guide",
          title: "인증 작업 설계도",
          description: "인증 개편용",
          project: "my-app",
          graph: {
            version: 1,
            nodes: [
              { id: "p1", type: "prompt", x: 0, y: 0, data: { kind: "goal", title: "목표", text: "토큰 갱신 로직 점검" } },
              { id: "n1", type: "note", x: 0, y: 120, data: { noteId: "note_api", mode: "full" } },
              { id: "out", type: "output", x: 400, y: 60, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid" } },
            ],
            edges: [
              { id: "e1", source: "p1", sourcePort: "out", target: "out", targetPort: "directive", order: 0 },
              { id: "e2", source: "n1", sourcePort: "out", target: "out", targetPort: "context", order: 0 },
            ],
          },
          createdAt: 10,
          updatedAt: 20,
        }],
        deletes: [],
      });
    } finally { db.close(); }
  });
  afterEach(() => cleanup(dir));

  test("list · <slug> 컴파일 · inspect · link · --json ASCII 안전 인코딩", () => {
    const list = runCli(dir, ["blueprint", "list"]);
    expect(list.code).toBe(0);
    expect(list.stdout).toContain("인증 작업 설계도");
    expect(list.stdout).toContain("auth-guide");

    const compiled = runCli(dir, ["blueprint", "auth-guide"]);
    expect(compiled.code).toBe(0);
    expect(compiled.stdout).toContain("토큰 갱신 로직 점검");
    expect(compiled.stdout).toContain("인증 명세 (note_api)");
    expect(compiled.stdout).toContain("relay memo --find");
    expect(compiled.stdout).not.toContain("JWT 만료는 15분이다.");

    const compiledFull = runCli(dir, ["blueprint", "auth-guide", "--full"]);
    expect(compiledFull.code).toBe(0);
    expect(compiledFull.stdout).toContain("JWT 만료는 15분이다.");

    const json = runCli(dir, ["blueprint", "auth-guide", "--json"]);
    expect(json.code).toBe(0);
    // PowerShell CP949 안전을 위해 비-ASCII는 \uXXXX로 이스케이프된다.
    expect(json.stdout).not.toMatch(/[^\x00-\x7f]/);
    const parsed = JSON.parse(json.stdout) as { schemaVersion: number; markdown: string };
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.markdown).toContain("인증 작업 설계도");

    const inspect = runCli(dir, ["blueprint", "inspect", "auth-guide"]);
    expect(inspect.code).toBe(0);
    expect(inspect.stdout).toContain("note_api");

    const link = runCli(dir, ["blueprint", "link", "auth-guide"]);
    expect(link.code).toBe(0);
    expect(link.stdout.trim()).toContain("Relay Blueprint를 참조해 주세요. Blueprint ID: auth-guide");
  });

  test("create: 목표·필수 메모·참고 폴더를 이은 설계도를 만들고, 작업 절차 문단을 --workflow로 붙이거나 뺀다", () => {
    const db = openDatabase(loadConfig(dir));
    try {
      new NoteStore(db).apply({ upserts: [
        { id: "folder_docs", kind: "folder", parentId: null, name: "문서", position: null, createdAt: 1, updatedAt: 2 },
        { id: "note_in_folder", kind: "note", parentId: "folder_docs", title: "배포 절차", body: "배포는 금요일을 피한다.", position: null, createdAt: 1, updatedAt: 2 },
      ], deletes: [] });
    } finally { db.close(); }

    const made = runCli(dir, ["blueprint", "create", "--title", "결제 개편", "--goal", "결제 모듈을 고친다", "--must", "note_api", "--context", "folder_docs",
      "--project", "shop", "--slug", "pay-plan", "--json"]);
    expect(made.stderr).toBe("");
    const json = JSON.parse(made.stdout) as { cliCommand: string; item: { id: string; slug: string; project: string; graph: { nodes: Array<{ id: string; type: string; x: number; data: Record<string, unknown> }>; edges: Array<{ targetPort: string }> } } };
    expect(json.cliCommand).toBe("relay blueprint pay-plan");
    expect(json.item).toMatchObject({ slug: "pay-plan", project: "shop" });
    expect(json.item.graph.nodes.map((node) => node.type)).toEqual(["prompt", "note", "folder", "output"]);
    expect(json.item.graph.edges.map((edge) => edge.targetPort)).toEqual(["directive", "must", "context"]);
    const output = json.item.graph.nodes.find((node) => node.type === "output")!;
    expect(output.data).toMatchObject({ workflow: "plan", contentMode: "tree", deliveryStyle: "hybrid" });
    // 자동 정렬: 출력 노드가 입력 노드보다 오른쪽에 놓인다.
    expect(output.x).toBeGreaterThan(json.item.graph.nodes[0]!.x);

    const compiled = runCli(dir, ["blueprint", "pay-plan"]).stdout;
    expect(compiled).toContain("결제 모듈을 고친다");
    expect(compiled).toContain("인증 명세");
    expect(compiled).toContain("배포 절차");
    expect(compiled).toContain("## 작업 절차 (Relay 업무)");
    expect(compiled).toContain("relay loop start --blueprint pay-plan");
    expect(runCli(dir, ["blueprint", "pay-plan", "--workflow", "direct"]).stdout).not.toContain("## 작업 절차");
    // 예전 설계도는 문단이 없고, 이번 한 번만 붙일 수 있다.
    expect(runCli(dir, ["blueprint", "auth-guide"]).stdout).not.toContain("## 작업 절차");
    expect(runCli(dir, ["blueprint", "auth-guide", "--workflow", "plan"]).stdout).toContain("relay loop start --blueprint auth-guide");
    expect(runCli(dir, ["blueprint", "inspect", "pay-plan"]).stdout).toContain("workflow=plan");

    // 절차 문단이 적어 준 대로 Task를 등록하고 슬러그로 좁혀 다음 일을 찾는다.
    const planFile = path.join(dir, "plan.json");
    writeFileSync(planFile, JSON.stringify({ blueprint: "pay-plan", tasks: [{ title: "결제 코어" }, { title: "결제 화면" }] }), "utf8");
    const planned = JSON.parse(runCli(dir, ["task", "plan", planFile, "--json"]).stdout) as { blueprint: string; items: Array<{ blueprint: string }> };
    expect(planned.blueprint).toBe(json.item.id);
    expect(planned.items.map((item) => item.blueprint)).toEqual([json.item.id, json.item.id]);
    expect((JSON.parse(runCli(dir, ["task", "next", "--blueprint", "pay-plan", "--json"]).stdout) as { item: { title: string } }).item.title).toBe("결제 코어");
    expect((JSON.parse(runCli(dir, ["task", "list", "--blueprint", "auth-guide", "--json"]).stdout) as { total: number }).total).toBe(0);

    expect(runCli(dir, ["blueprint", "create", "--title", "겹침", "--goal", "x", "--slug", "pay-plan"]).code).toBe(2);
    expect(runCli(dir, ["blueprint", "create", "--goal", "제목 없음"]).code).toBe(2);
    expect(runCli(dir, ["blueprint", "create", "--title", "빈 설계도"]).code).toBe(2);
    expect(runCli(dir, ["blueprint", "create", "--title", "없는 메모", "--must", "no-such-note"]).code).toBe(3);
    expect(runCli(dir, ["blueprint", "pay-plan", "--workflow", "later"]).code).toBe(2);
  });

  test("bots · send(가짜 Orca CLI) · export/import", () => {
    const { cliPath, logPath } = createFakeOrcaCli(dir);
    const bots = runCli(dir, ["blueprint", "bots", "--json"], { RELAY_ORCA_CLI: cliPath });
    expect(bots.code).toBe(0);
    const botsJson = JSON.parse(bots.stdout) as { items: Array<{ name: string }> };
    expect(botsJson.items.some((b) => b.name === "demo-bot")).toBe(true);

    const send = runCli(dir, ["blueprint", "send", "auth-guide", "--bot", "demo-bot", "--note", "검토 요청", "--json"], { RELAY_ORCA_CLI: cliPath });
    expect(send.code).toBe(0);
    const sendJson = JSON.parse(send.stdout) as { delivery: { id: string; state: string; targetName: string } };
    expect(sendJson.delivery.state).toBe("sent");
    expect(sendJson.delivery.targetName).toBe("demo-bot");
    const calls = readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; stdin: string });
    const sendCall = calls.find((c) => c.args[0] === "orchestration")!;
    expect(sendCall.stdin).toContain("Blueprint ID: auth-guide");
    expect(sendCall.stdin).toContain("검토 요청");
    expect(sendCall.stdin).toContain(`relay inbox reply ${sendJson.delivery.id}`);
    expect(sendCall.stdin).not.toContain("## 작업 절차");

    // --workflow plan: 이번 전달에만 절차 문단을 붙이고, 그 설정을 전달 기록에 남긴다.
    const planned = runCli(dir, ["blueprint", "send", "auth-guide", "--bot", "demo-bot", "--workflow", "plan", "--json"], { RELAY_ORCA_CLI: cliPath });
    expect(planned.code).toBe(0);
    expect((JSON.parse(planned.stdout) as { delivery: { options: Record<string, unknown> } }).delivery.options).toMatchObject({ workflow: "plan" });
    const plannedCall = readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; stdin: string }).filter((c) => c.args[0] === "orchestration").at(-1)!;
    expect(plannedCall.stdin).toContain("## 작업 절차 (Relay 업무)");
    expect(plannedCall.stdin).toContain("relay loop start --blueprint auth-guide");

    // 봇이 relay:<deliveryId>로 relay inbox reply 호출 → 수신함 저장·조회·읽음·삭제 검증
    const inboxReply = runCli(dir, [
      "inbox", "reply", `relay:${sendJson.delivery.id}`,
      "--body", "## 검토 완료\n\nJWT 만료 정책 점검을 마쳤습니다.",
      "--state", "finished",
      "--json",
    ]);
    expect(inboxReply.code).toBe(0);
    const replyJson = JSON.parse(inboxReply.stdout) as { item: { id: string; senderName: string; deliveryId: string }; delivery: { state: string } };
    expect(replyJson.item.senderName).toBe("demo-bot");
    expect(replyJson.item.deliveryId).toBe(sendJson.delivery.id);
    expect(replyJson.delivery.state).toBe("finished");

    const inboxList = runCli(dir, ["inbox", "--unread", "--json"]);
    expect(inboxList.code).toBe(0);
    const listJson = JSON.parse(inboxList.stdout) as { unreadCount: number; items: Array<{ id: string }> };
    expect(listJson.unreadCount).toBe(1);
    expect(listJson.items[0]!.id).toBe(replyJson.item.id);

    const inboxShow = runCli(dir, ["inbox", "show", replyJson.item.id.slice(0, 10), "--mark-read"]);
    expect(inboxShow.code).toBe(0);
    expect(inboxShow.stdout).toContain("JWT 만료 정책 점검을 마쳤습니다.");

    const unreadAfter = JSON.parse(runCli(dir, ["inbox", "--unread", "--json"]).stdout) as { unreadCount: number };
    expect(unreadAfter.unreadCount).toBe(0);

    const delOut = JSON.parse(runCli(dir, ["inbox", "delete", replyJson.item.id, "--json"]).stdout) as { deleted: boolean };
    expect(delOut.deleted).toBe(true);

    const outFile = path.join(dir, "bp-export.json");
    expect(runCli(dir, ["blueprint", "export", outFile]).code).toBe(0);
    const dir2 = temporary();
    try {
      const imp = runCli(dir2, ["blueprint", "import", outFile, "--json"]);
      expect(imp.code).toBe(0);
      expect(JSON.parse(imp.stdout).added).toBe(1);
      expect(runCli(dir2, ["blueprint", "auth-guide"]).stdout).toContain("토큰 갱신 로직 점검");
    } finally { cleanup(dir2); }
  });
});
