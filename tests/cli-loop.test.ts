import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { Task } from "@relay/core";
import { cleanup, root, temporary } from "./helpers";

/** 세션 환경 변수는 테스트마다 정해 준다(호스트의 실제 세션이 기록에 섞이지 않게). */
function run(dir: string, args: string[], env: Record<string, string> = {}) {
  const base: Record<string, string | undefined> = { ...process.env, RELAY_DATA_DIR: dir };
  for (const key of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "GROK_SESSION_ID", "ANTIGRAVITY_CONVERSATION_ID"]) delete base[key];
  const res = Bun.spawnSync([process.execPath, path.join(root, "src/index.ts"), ...args, "--data-dir", dir], { cwd: root, env: { ...base, ...env }, stdout: "pipe", stderr: "pipe" });
  return { code: res.exitCode, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
}
type Loop = { stage: string | null; design: string | null; blueprint: string | null; progress: { total: number; todo: number; doing: number; review: number; done: number };
  current: Task | null; upcoming: Task | null; foreign: boolean; command: string | null; changed?: boolean; adopted?: boolean; created?: string[]; memo?: { action: string; noteId: string } | null };
const json = <T = Loop,>(dir: string, args: string[], env: Record<string, string> = {}) => {
  const result = run(dir, [...args, "--json"], env);
  if (result.code !== 0) throw new Error(`${args.join(" ")} → ${result.code}: ${result.stderr}`);
  return JSON.parse(result.stdout) as T;
};
const ME = { CLAUDE_CODE_SESSION_ID: "session-me" };
const OTHER = { CODEX_THREAD_ID: "session-other" };

describe("relay loop", () => {
  let dir: string;
  beforeEach(() => { dir = temporary(); });
  afterEach(() => cleanup(dir));
  const file = (name: string, text: string) => { const target = path.join(dir, name); writeFileSync(target, text, "utf8"); return target; };
  const plan = (tasks: Array<Record<string, unknown>>, more: Record<string, unknown> = {}) => file("plan.json", JSON.stringify({ project: "shop", ...more, tasks }));

  test("start 한 번으로 설계 메모·Task 등록·첫 Task 시작까지 하고, next로 끝까지 가면 설계 메모를 채택으로 바꾼다", () => {
    const design = file("design.md", "# 결제 재시도 설계\n\n- 목표: 실패한 결제를 다시 시도한다\n");
    const tasks = plan([{ title: "재시도 큐 만들기", memo: "완료 조건: 단위 테스트" }, { title: "화면에 상태 보이기" }, { title: "문서 고치기" }]);

    // 묶음이 없을 때의 상태: 오류가 아니라 시작하는 법을 알린다.
    expect(json(dir, ["loop"], ME)).toMatchObject({ stage: null, command: "relay loop start --design-file <설계.md> --plan <plan.json>" });
    expect(run(dir, ["loop", "next"], ME).code).toBe(2);

    const started = json(dir, ["loop", "start", "--design-file", design, "--plan", tasks], ME);
    expect(started).toMatchObject({ stage: "work", progress: { total: 3, todo: 2, doing: 1, done: 0 }, memo: { action: "created" }, changed: true, foreign: false });
    expect(started.created).toHaveLength(3);
    expect(started.current).toMatchObject({ title: "재시도 큐 만들기", status: "doing", board: true, project: "shop", provider: "anthropic", design: started.design });
    expect(started.current!.log.at(-1)).toMatchObject({ kind: "start", provider: "anthropic", sessionId: "session-me" });
    expect(started.upcoming!.title).toBe("화면에 상태 보이기");
    expect(started.command).toBe(`relay loop next --design ${started.design!.slice(0, 8)} --result "<한 일과 확인한 방법>"`);
    // 설계 메모는 <프로젝트>/설계 폴더에 유형 design · 초안으로 남는다.
    const memo = json<{ item: { title: string; body: string }; path: Array<{ name: string }> }>(dir, ["memo", "--find", started.design!]);
    expect(memo.item.title).toBe("결제 재시도 설계");
    expect(memo.path.map((part) => part.name)).toEqual(["shop", "설계"]);
    expect(json<{ meta: { docType: string; docStatus: string; project: string } }>(dir, ["memo", "meta", started.design!]).meta).toMatchObject({ docType: "design", docStatus: "draft", project: "shop" });

    // 같은 명령을 다시 불러도 메모와 Task가 겹쳐 생기지 않는다. 설계 글이 바뀌었으면 메모만 고친다.
    writeFileSync(design, "# 결제 재시도 설계\n\n- 목표: 세 번까지 다시 시도한다\n", "utf8");
    const again = json(dir, ["loop", "start", "--design-file", design, "--plan", tasks], ME);
    expect(again).toMatchObject({ design: started.design, memo: { action: "updated", noteId: started.design }, created: [], progress: { total: 3 } });
    expect(again.current!.id).toBe(started.current!.id);
    expect(json<{ total: number }>(dir, ["task", "list", "--all"]).total).toBe(3);

    // 결과 없이 부르면 아무것도 끝내지 않고 지금 Task를 다시 보인다(이 세션의 묶음은 옵션 없이 찾는다).
    const same = json(dir, ["loop", "next"], ME);
    expect(same).toMatchObject({ changed: false, progress: { done: 0, doing: 1 } });
    expect(same.current!.id).toBe(started.current!.id);
    expect(json(dir, ["loop"], ME).current!.id).toBe(started.current!.id);
    expect(run(dir, ["loop", "next", "--result", "  "], ME).code).toBe(2);

    // 다른 세션은 남이 시작한 Task를 끝내지 못한다(--take로 이어받을 때만).
    const ref = ["--design", started.design!.slice(0, 8)];
    expect(json(dir, ["loop", ...ref], OTHER)).toMatchObject({ foreign: true });
    const refused = run(dir, ["loop", "next", ...ref, "--result", "남의 일", "--json"], OTHER);
    expect(refused.code).toBe(2);
    expect(JSON.parse(refused.stderr).error.code).toBe("CONFLICT");

    // 끝낼 때마다 next: 지금 Task를 완료로 옮기고 다음 할 일을 시작해 돌려준다.
    const second = json(dir, ["loop", "next", "--result", "큐 구현, 테스트 통과"], ME);
    expect(second).toMatchObject({ stage: "work", changed: true, progress: { done: 1, doing: 1, todo: 1 } });
    expect(second.current).toMatchObject({ title: "화면에 상태 보이기", status: "doing" });
    expect(json<{ item: Task }>(dir, ["task", "show", started.current!.id]).item.log.at(-1)).toMatchObject({ kind: "done", text: "큐 구현, 테스트 통과", sessionId: "session-me" });

    // 사람의 확인이 필요하면 검토 칸으로. 남은 것이 검토뿐이면 채택하지 않고 기다린다.
    const third = json(dir, ["loop", "next", "--review", "--result", "화면 확인 부탁"], ME);
    expect(third).toMatchObject({ progress: { done: 1, review: 1, doing: 1 } });
    expect(third.current!.title).toBe("문서 고치기");
    const waiting = json(dir, ["loop", "next", "--result", "문서 고침"], ME);
    expect(waiting).toMatchObject({ stage: "review", current: null, upcoming: null, adopted: false, progress: { done: 2, review: 1 } });
    expect(json<{ meta: { docStatus: string } }>(dir, ["memo", "meta", started.design!]).meta.docStatus).toBe("draft");

    // 사람이 검토를 마치면(완료 칸으로) 마무리한다: 설계 메모가 채택으로 바뀌고 다음 명령이 없다.
    json(dir, ["task", "done", second.current!.id]);
    const finished = json(dir, ["loop", "next", ...ref], ME);
    expect(finished).toMatchObject({ stage: "done", adopted: true, command: null, progress: { total: 3, done: 3 } });
    expect(json<{ meta: { docStatus: string } }>(dir, ["memo", "meta", started.design!]).meta.docStatus).toBe("adopted");
    const text = run(dir, ["loop", ...ref], ME).stdout;
    expect(text).toContain("모든 Task 완료 · 3/3");
    expect(text).toContain("- 재시도 큐 만들기 — 큐 구현, 테스트 통과");
    expect(text.trimEnd().split("\n").at(-1)).toStartWith("다음: loop가 끝났습니다.");
    expect(json(dir, ["loop", "next", ...ref], ME)).toMatchObject({ stage: "done", adopted: false, changed: false });
  });

  test("블루프린트에서 나온 묶음: 프로젝트를 설계도에서 받고, 있는 설계 메모로도 시작하며, 화면에서 옮긴 Task를 따라간다", () => {
    const created = json<{ item: { id: string; slug: string } }>(dir, ["blueprint", "create", "--title", "검색 개선", "--goal", "검색을 빠르게 한다", "--project", "relay", "--slug", "search-plan"]);
    const tasks = file("plan.json", JSON.stringify({ tasks: [{ title: "색인 고치기" }, { title: "측정하기" }] }));
    // 묶음의 열쇠(설계 메모나 블루프린트)가 없으면 받지 않는다. 설계 글만 주고 분해를 빼도 받지 않는다.
    expect(run(dir, ["loop", "start", "--plan", tasks], ME).code).toBe(2);
    expect(run(dir, ["loop", "start", "--design-file", file("d.md", "# 설계"), "--blueprint", "search-plan"], ME).code).toBe(2);
    expect(json<{ total: number }>(dir, ["task", "list", "--all"]).total).toBe(0);
    // 등록 전에는 무엇을 써야 하는지 알린다.
    expect(json(dir, ["loop", "--blueprint", "search-plan"], ME)).toMatchObject({ stage: "plan", blueprint: created.item.id });
    expect(json(dir, ["loop", "start", "--blueprint", "search-plan"], ME)).toMatchObject({ stage: "plan", command: "relay loop start --design-file <설계.md> --blueprint " + created.item.id + " --plan <plan.json>" });

    const noteId = json<{ noteId: string }>(dir, ["memo", "write", "--path", "Relay/설계", "--title", "검색 설계", "--body", "설계", "--type", "design"]).noteId;
    const started = json(dir, ["loop", "start", "--design", noteId.slice(0, 8), "--blueprint", "search-plan", "--plan", tasks], ME);
    expect(started).toMatchObject({ stage: "work", design: noteId, blueprint: created.item.id, memo: null });
    expect(started.current).toMatchObject({ title: "색인 고치기", project: "relay", design: noteId, blueprint: created.item.id });

    // 사람이 화면에서(여기서는 relay task로) 지금 Task를 끝내고 다음 것을 되돌려도 loop는 묶음의 상태를 그대로 읽는다.
    json(dir, ["task", "done", started.current!.id]);
    const next = json(dir, ["loop", "next", "--blueprint", "search-plan"], ME);
    expect(next.current).toMatchObject({ title: "측정하기", status: "doing" });
    const done = run(dir, ["loop", "next", "--result", "p95 120ms → 40ms"], ME);
    expect(done.code).toBe(0);
    expect(done.stdout).toContain("설계 메모를 채택(adopted)으로 바꿨습니다");
    expect(done.stdout).toContain("relay inbox reply <deliveryId> --stdin");
    // 묶음을 정하지 않으면 끝나지 않은 묶음을 보인다(여기서는 없음).
    expect(json<{ bundles: unknown[] }>(dir, ["loop"], ME).bundles).toEqual([]);
  });
});
