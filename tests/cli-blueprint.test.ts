import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BlueprintStore } from "../src/blueprint/blueprint.store";
import { NoteStore } from "../src/notes/notes.store";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/database";
import { cleanup, root, temporary } from "./helpers";

/** 이 PC의 진짜 에이전트를 찾거나 띄우지 않게 한다(찾는 데만 명령마다 2초 넘게 걸린다). */
const NO_AGENTS = Object.fromEntries(["CLAUDE", "CODEX", "ANTIGRAVITY", "GROK"].map((name) => [`RELAY_${name}_CLI`, path.join(root, "없는-에이전트.exe")]));

function runCli(dir: string, args: string[], extraEnv: Record<string, string> = {}) {
  const res = Bun.spawnSync([process.execPath, path.join(root, "src/index.ts"), ...args, "--data-dir", dir], {
    cwd: root,
    env: { ...process.env, ...NO_AGENTS, RELAY_BOT_ID: undefined, RELAY_RUN_ID: undefined, RELAY_CHAT_ID: undefined, RELAY_DATA_DIR: dir, ...extraEnv },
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
      "--project", "shop", "--slug", "pay-plan", "--workflow", "plan", "--json"]);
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

    // relay loop는 묶음이 끝나면 회신할 전달 ID를 채워 준다(봇이 처음 받은 메시지를 다시 찾지 않게).
    const env = { RELAY_ORCA_CLI: cliPath, CLAUDE_CODE_SESSION_ID: "session-bot" };
    const first = (JSON.parse(runCli(dir, ["blueprint", "send", "auth-guide", "--bot", "demo-bot", "--json"], env).stdout) as { delivery: { id: string } }).delivery.id;
    const loopPlan = path.join(dir, "loop-plan.json");
    writeFileSync(loopPlan, JSON.stringify({ tasks: [{ title: "만료 정책 점검" }] }), "utf8");
    expect(runCli(dir, ["loop", "start", "--blueprint", "auth-guide", "--plan", loopPlan, "--json"], env).code).toBe(0);
    // 등록한 뒤에 온 전달이 있어도, 이 묶음을 등록하기 전에 온 가장 최근 전달을 고르고 그 까닭을 밝힌다.
    const later = (JSON.parse(runCli(dir, ["blueprint", "send", "auth-guide", "--bot", "demo-bot", "--json"], env).stdout) as { delivery: { id: string } }).delivery.id;
    const listed = JSON.parse(runCli(dir, ["blueprint", "deliveries", "auth-guide", "--state", "sent,working,waiting", "--json"]).stdout) as { blueprint: { slug: string }; items: Array<{ id: string; state: string }> };
    expect(listed.blueprint.slug).toBe("auth-guide");
    expect(listed.items.map((item) => item.id)).toContain(first);
    expect(listed.items.map((item) => item.id)).toContain(later);
    expect(listed.items.every((item) => item.state === "sent")).toBe(true);
    const deliveriesText = runCli(dir, ["blueprint", "deliveries", "auth-guide"]).stdout;
    expect(deliveriesText).toContain(`- ${first} · 전달됨 · demo-bot · `);
    expect(deliveriesText).toContain(`  회신: relay inbox reply ${first} --stdin`);
    expect(deliveriesText).toContain(`- ${sendJson.delivery.id} · 완료 · demo-bot · `);
    expect(runCli(dir, ["blueprint", "deliveries", "--state", "nope"]).code).toBe(2);
    // 어댑터는 봇이 채팅에서 한마디만 해도 전달을 완료로 바꾼다. 그것은 봇이 보낸 결과가 아니므로 여전히 회신할 전달이다.
    const store = openDatabase(loadConfig(dir));
    try { new BlueprintStore(store).updateDelivery(first, { state: "finished", reply: { at: Date.now(), from: "bot", text: "자료부터 받겠습니다.", messageId: "chat:chat-9:1" } }); } finally { store.close(); }
    const loopDone = runCli(dir, ["loop", "next", "--blueprint", "auth-guide", "--result", "만료 정책을 점검했다"], env);
    expect(loopDone.code).toBe(0);
    const lastLine = loopDone.stdout.trimEnd().split("\n").at(-1)!;
    expect(lastLine).toContain(`결과를 회신합니다: relay inbox reply ${first} --stdin`);
    expect(lastLine).toContain("진행 중인 전달이 2건 더 있습니다");
    expect(loopDone.stdout).not.toContain("<deliveryId>");
    const loopJson = JSON.parse(runCli(dir, ["loop", "--blueprint", "auth-guide", "--json"], env).stdout) as { stage: string; command: string; delivery: { id: string; state: string; replied: boolean } };
    expect(loopJson).toMatchObject({ stage: "done", command: `relay inbox reply ${first} --stdin`, delivery: { id: first, state: "finished", replied: false } });
    // 수신함으로 회신하고 나면 이미 보냈다고 알린다.
    for (const item of listed.items) expect(runCli(dir, ["inbox", "reply", item.id, "--body", "끝", "--json"]).code).toBe(0);
    const replied = runCli(dir, ["loop", "--blueprint", "auth-guide"], env).stdout;
    expect(replied).toContain(`전달 ${first}에는 수신함 회신을 이미 보냈습니다`);
    expect(JSON.parse(runCli(dir, ["loop", "--blueprint", "auth-guide", "--json"], env).stdout)).toMatchObject({ command: null, delivery: { id: first, replied: true } });

    const outFile = path.join(dir, "bp-export.json");
    expect(runCli(dir, ["blueprint", "export", outFile]).code).toBe(0);
    const dir2 = temporary();
    try {
      const imp = runCli(dir2, ["blueprint", "import", outFile, "--json"]);
      expect(imp.code).toBe(0);
      expect(JSON.parse(imp.stdout).added).toBe(1);
      expect(runCli(dir2, ["blueprint", "auth-guide"]).stdout).toContain("토큰 갱신 로직 점검");
    } finally { cleanup(dir2); }
    // 명령을 스무 번 넘게 이어 부르므로, 다른 시험과 함께 돌면 15초로 모자랄 수 있다.
  }, 45_000);

  test("Relay 봇에게 보내면 채팅을 만들어 줄에 넣고 서버가 띄우기를 기다리며, 봇은 다른 봇에게 넘기지 못한다", () => {
    const dir = temporary();
    try {
      // Claude Code 대신 `--version`에 버전을 답하는 실행 파일을 둔다. 여기서는 띄우지 않고 줄에만 넣는다.
      const env = { RELAY_CLAUDE_CLI: process.execPath, RELAY_ORCA_CLI: path.join(dir, "no-orca.exe") };
      writeFileSync(path.join(dir, "config.json"), JSON.stringify({ schemaVersion: 1, webPort: 1 }), "utf8");
      expect(runCli(dir, ["blueprint", "create", "--title", "배포 정리", "--slug", "deploy-plan", "--goal", "배포 절차를 정리한다"], env).code).toBe(0);
      expect(runCli(dir, ["bot", "add", "조수"], env).code).toBe(0);
      const bots = JSON.parse(runCli(dir, ["blueprint", "bots", "--adapter", "native", "--json"], env).stdout) as { items: Array<{ id: string; name: string; status: string; capabilities: string[] }> };
      expect(bots.items).toHaveLength(1);
      expect(bots.items[0]).toMatchObject({ name: "조수", status: "online" });
      expect(bots.items[0]!.capabilities).toContain("link_delivery");

      const refused = runCli(dir, ["blueprint", "send", "deploy-plan", "--bot", "조수", "--json"], { ...env, RELAY_BOT_ID: "bot_000000000000" });
      expect(refused.code).toBe(2);
      expect(refused.stderr).toContain("FORBIDDEN");
      expect(JSON.parse(runCli(dir, ["blueprint", "deliveries", "--json"], env).stdout).items).toEqual([]);

      const sent = runCli(dir, ["blueprint", "send", "deploy-plan", "--bot", "조수"], env);
      expect(sent.code).toBe(0);
      expect(sent.stdout).toContain("[전달됨] 조수 · 전달 ID: dlv_");
      expect(sent.stdout).toContain("채팅 「전달: 배포 정리」에서 진행을 볼 수 있습니다");
      expect(sent.stdout).toContain("Relay 서버가 꺼져 있어 봇이 아직 시작하지 않았습니다");
      const db = openDatabase(loadConfig(dir));
      try {
        expect(db.query("SELECT kind, state FROM bot_runs").all()).toEqual([{ kind: "delivery", state: "queued" }]);
        expect(db.query("SELECT title, state FROM chat_threads").all()).toEqual([{ title: "전달: 배포 정리", state: "working" }]);
      } finally { db.close(); }
    } finally { cleanup(dir); }
  }, 30_000);
});
