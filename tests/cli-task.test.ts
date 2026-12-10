import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { BoardView, Task } from "@relay/core";
import { cleanup, root, temporary } from "./helpers";

/** 세션 환경 변수는 테스트마다 정해 준다(호스트의 실제 세션이 기록에 섞이지 않게). */
function run(dir: string, args: string[], env: Record<string, string> = {}) {
  const base: Record<string, string | undefined> = { ...process.env, RELAY_DATA_DIR: dir };
  for (const key of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "GROK_SESSION_ID", "ANTIGRAVITY_CONVERSATION_ID"]) delete base[key];
  const res = Bun.spawnSync([process.execPath, path.join(root, "src/index.ts"), ...args, "--data-dir", dir], { cwd: root, env: { ...base, ...env }, stdout: "pipe", stderr: "pipe" });
  return { code: res.exitCode, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
}
const json = <T,>(dir: string, args: string[], env: Record<string, string> = {}) => {
  const result = run(dir, [...args, "--json"], env);
  if (result.code !== 0) throw new Error(`${args.join(" ")} → ${result.code}: ${result.stderr}`);
  return JSON.parse(result.stdout) as T;
};

describe("relay memo write · relay task · relay board", () => {
  let dir: string;
  beforeEach(() => { dir = temporary(); });
  afterEach(() => cleanup(dir));

  const file = (name: string, text: string) => { const target = path.join(dir, name); writeFileSync(target, text, "utf8"); return target; };

  test("설계 메모를 경로의 폴더에 쓰고, 고치고, 덧붙인다", () => {
    const design = file("design.md", "﻿# 업무 설계\r\n\r\n- 목표: 절차 확인\r\n");
    const made = json<{ action: string; noteId: string; path: Array<{ name: string }>; createdFolders: Array<{ name: string }>; meta: { docType: string; docStatus: string; project: string } }>(dir,
      ["memo", "write", "--path", "Relay / 설계", "--file", design, "--type", "design", "--project", "relay"]);
    expect(made.action).toBe("created");
    expect(made.path.map((part) => part.name)).toEqual(["Relay", "설계"]);
    expect(made.createdFolders.map((folder) => folder.name)).toEqual(["Relay", "설계"]);
    expect(made.meta).toMatchObject({ docType: "design", docStatus: "draft", project: "relay" });
    const read = json<{ item: { title: string; body: string } }>(dir, ["memo", "--find", made.noteId]);
    expect(read.item).toMatchObject({ title: "업무 설계", body: "# 업무 설계\n\n- 목표: 절차 확인\n" });

    // 같은 경로에 다시 쓰면 폴더를 새로 만들지 않는다(대소문자·앞뒤 빈칸은 가리지 않는다).
    const second = json<{ createdFolders: unknown[]; path: Array<{ id: string }> }>(dir, ["memo", "write", "--path", "relay/설계", "--title", "둘째", "--body", "본문"]);
    expect(second.createdFolders).toEqual([]);
    expect(json<{ folderId: string; createdFolders: unknown[] }>(dir, ["memo", "mkdir", "Relay/설계"])).toMatchObject({ folderId: second.path[1]!.id, createdFolders: [] });
    expect(json<{ createdFolders: Array<{ name: string }> }>(dir, ["memo", "mkdir", "Relay/설계/업무"]).createdFolders.map((folder) => folder.name)).toEqual(["업무"]);

    expect(json<{ action: string }>(dir, ["memo", "write", "--note", made.noteId.slice(0, 8), "--append", "--body", "- 덧붙임"]).action).toBe("appended");
    expect(json<{ item: { body: string } }>(dir, ["memo", "--find", made.noteId]).item.body).toBe("# 업무 설계\n\n- 목표: 절차 확인\n\n- 덧붙임");
    expect(json<{ action: string }>(dir, ["memo", "write", "--note", made.noteId, "--body", "새 본문", "--status", "adopted"]).action).toBe("updated");
    expect(json<{ action: string; revision: number | null }>(dir, ["memo", "write", "--note", made.noteId, "--body", "새 본문"])).toMatchObject({ action: "unchanged", revision: null });
    expect(json<{ item: { title: string; body: string } }>(dir, ["memo", "--find", made.noteId]).item).toMatchObject({ title: "업무 설계", body: "새 본문" });

    expect(run(dir, ["memo", "write", "--title", "본문 없음"]).code).toBe(2);
    expect(run(dir, ["memo", "write", "--note", made.noteId, "--path", "A", "--body", "x"]).code).toBe(2);
    expect(run(dir, ["memo", "write", "--note", "missing-note-id", "--body", "x"]).code).toBe(3);
  });

  test("묶음을 등록해 보드에 올리고, 시작·기록·완료하며 세션을 남긴다", () => {
    const noteId = json<{ noteId: string }>(dir, ["memo", "write", "--path", "Relay/설계", "--title", "업무 설계", "--body", "설계"]).noteId;
    const plan = file("plan.json", JSON.stringify({ project: "relay", design: noteId.slice(0, 8), provider: "anthropic",
      tasks: [{ title: "코어 고치기", memo: "완료 조건: 테스트", notes: [noteId] }, { title: "CLI 만들기" }, { title: "화면 고치기" }] }));
    const planned = json<{ design: string; created: string[]; items: Task[] }>(dir, ["task", "plan", plan]);
    expect(planned.design).toBe(noteId);
    expect(planned.items.map((item) => [item.title, item.board, item.status, item.position, item.design, item.provider, item.project]))
      .toEqual([["코어 고치기", true, "todo", 1, noteId, "anthropic", "relay"], ["CLI 만들기", true, "todo", 2, noteId, "anthropic", "relay"], ["화면 고치기", true, "todo", 3, noteId, "anthropic", "relay"]]);
    const [first, second, third] = planned.items.map((item) => item.id) as [string, string, string];

    const env = { CLAUDE_CODE_SESSION_ID: "session-abc" };
    expect(json<{ item: Task }>(dir, ["task", "next", "--design", noteId.slice(0, 8)]).item.id).toBe(first);
    const started = json<{ changed: boolean; item: Task; progress: { done: number; total: number } }>(dir, ["task", "start", first.slice(0, 8), "--note", "코어부터"], env);
    expect(started.item).toMatchObject({ status: "doing", board: true });
    expect(started.item.log).toEqual([{ at: expect.any(Number), kind: "start", text: "코어부터", provider: "anthropic", sessionId: "session-abc" }]);
    expect(started.progress).toMatchObject({ done: 0, total: 3 });
    expect(json<{ changed: boolean }>(dir, ["task", "start", first], env).changed).toBe(false);
    json(dir, ["task", "note", first, "결정:", "필드", "셋만"], env);
    const done = json<{ item: Task; progress: { done: number }; next: Task | null }>(dir, ["task", "done", first, "--result", "테스트 통과"], env);
    expect(done.item).toMatchObject({ status: "done", completedAt: expect.any(Number) });
    expect(done.item.log.map((entry) => [entry.kind, entry.text])).toEqual([["start", "코어부터"], ["note", "결정: 필드 셋만"], ["done", "테스트 통과"]]);
    expect(done.progress.done).toBe(1);
    expect(done.next?.id).toBe(second);

    // 세션을 직접 줄 수 있고, 검토 요청은 검토 칸으로 옮긴다.
    const review = json<{ item: Task }>(dir, ["task", "review", second, "--result", "확인 부탁", "--session-id", "thread-9", "--session-provider", "openai"]);
    expect(review.item).toMatchObject({ status: "review", board: true });
    expect(review.item.log.at(-1)).toMatchObject({ kind: "review", provider: "openai", sessionId: "thread-9" });
    expect(json<{ item: Task }>(dir, ["task", "reopen", second]).item.status).toBe("todo");

    const text = run(dir, ["task", "show", first]).stdout;
    expect(text).toContain("- 설계 메모: 업무 설계 · 메모 ID: " + noteId);
    expect(text).toContain("## 작업 기록");
    expect(text).toContain("완료 · anthropic session- — 테스트 통과");
    const list = run(dir, ["task"]).stdout;
    expect(list).toContain("(완료 1개는 --all)");
    expect(list).not.toContain("코어 고치기");
    expect(json<{ items: Task[] }>(dir, ["task", "list", "--all", "--design", noteId]).items).toHaveLength(3);
    expect(json<{ items: Task[] }>(dir, ["task", "list", "--status", "done"]).items.map((item) => item.id)).toEqual([first]);

    // 같은 파일을 id와 함께 다시 넣으면 새로 만들지 않고 고친다.
    const again = file("again.json", JSON.stringify({ tasks: [{ id: third, title: "화면 고치기(범위 줄임)" }] }));
    expect(json<{ created: string[]; updated: string[]; items: Task[] }>(dir, ["task", "plan", again])).toMatchObject({ created: [], updated: [third], items: [{ title: "화면 고치기(범위 줄임)", design: noteId }] });
    expect(run(dir, ["task", "plan", file("bad.json", JSON.stringify({ design: "no-such-note", tasks: [{ title: "x" }] }))]).code).toBe(3);
    expect(run(dir, ["task", "plan", file("empty.json", "{}")]).code).toBe(2);
  });

  test("Task 하나를 등록·고치고, 보드에 놓고 내리고 지운다", () => {
    const noteId = json<{ noteId: string }>(dir, ["memo", "write", "--title", "참고", "--body", "참고 글"]).noteId;
    const added = json<{ item: Task }>(dir, ["task", "add", "따로", "하는", "일", "--memo", "내용", "--project", "relay", "--provider", "openai", "--note", noteId.slice(0, 8)]);
    expect(added.item).toMatchObject({ title: "따로 하는 일", memo: "내용", project: "relay", provider: "openai", notes: [noteId], board: false, status: "todo" });
    const id = added.item.id;
    const boarded = json<{ item: Task }>(dir, ["task", "add", "바로 진행", "--board", "doing", "--id", "fixed-id"]);
    expect(boarded.item).toMatchObject({ id: "fixed-id", status: "doing", board: true });
    expect(run(dir, ["task", "add", "겹침", "--id", "fixed-id"]).code).toBe(2);

    const updated = json<{ item: Task }>(dir, ["task", "update", id, "--title", "고친 일", "--provider", "none", "--design", noteId, "--remove-note", noteId.slice(0, 8), "--memo-file", file("memo.txt", "파일 내용\n")]);
    expect(updated.item).toMatchObject({ title: "고친 일", provider: null, design: noteId, notes: [], memo: "파일 내용", project: "relay" });

    expect(json<{ item: Task }>(dir, ["board", "place", id]).item).toMatchObject({ board: true, status: "todo" });
    expect(json<{ item: Task }>(dir, ["board", "place", id, "--status", "doing", "--index", "0"]).item).toMatchObject({ board: true, status: "doing" });
    const view = json<BoardView>(dir, ["board"]);
    expect(view.columns.find((column) => column.status === "doing")!.items.map((item) => item.id)).toEqual([id, "fixed-id"]);
    expect(json<BoardView>(dir, ["board", "--design", noteId.slice(0, 8)]).columns.flatMap((column) => column.items).map((item) => item.id)).toEqual([id]);
    const text = run(dir, ["board", "--project", "relay"]).stdout;
    expect(text).toContain("업무 보드 · 보드 1개 · 인벤토리 0개 · 프로젝트 relay");
    expect(text).toContain("## 진행 중 (1)\n1. 고친 일 · relay · ID: ");

    expect(json<{ changed: number; item: Task }>(dir, ["board", "remove", id])).toMatchObject({ changed: 1, item: { board: false } });
    json(dir, ["task", "done", "fixed-id"]);
    expect(json<{ changed: number }>(dir, ["board", "clear-done"]).changed).toBe(1);
    expect(json<{ deleted: string }>(dir, ["task", "delete", id]).deleted).toBe(id);
    expect(run(dir, ["task", "show", id]).code).toBe(3);
    expect(run(dir, ["board", "place", id]).code).toBe(3);
    expect(run(dir, ["task", "list", "--status", "later"]).code).toBe(2);
  });
});
