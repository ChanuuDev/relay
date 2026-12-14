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
  current: Task | null; upcoming: Task | null; foreign: boolean; command: string | null; changed?: boolean; adopted?: boolean; created?: string[]; memo?: { action: string; noteId: string } | null;
  designStatus?: string | null; blueprintSlug?: string | null; results?: Array<{ id: string; title: string; status: string; result: string }> };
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
    expect(started.command).toBe(`relay loop next --design ${started.design!.slice(0, 8)} --task ${started.current!.id} --result "<한 일과 확인한 방법>"`);
    // 설계 메모는 <프로젝트>/설계 폴더에 유형 design · 초안으로 남는다.
    const memo = json<{ item: { title: string; body: string }; path: Array<{ id: string; name: string }>; meta: { docType: string; docStatus: string; project: string } | null }>(dir, ["memo", "--find", started.design!]);
    expect(memo.item.title).toBe("결제 재시도 설계");
    // 읽는 자리에서 문서 유형·상태가 보인다(relay memo meta를 따로 부르지 않아도 된다). 일반 메모에는 그 줄이 없다.
    expect(memo.meta).toMatchObject({ docType: "design", docStatus: "draft", project: "shop" });
    expect(run(dir, ["memo", "--find", started.design!]).stdout).toContain("- 문서: 설계서 · 초안 · 프로젝트 shop\n");
    const plain = json<{ noteId: string }>(dir, ["memo", "write", "--path", "shop", "--title", "잡담", "--body", "본문"]).noteId;
    expect(json<{ meta: unknown }>(dir, ["memo", "--find", plain]).meta).toBeNull();
    expect(run(dir, ["memo", "--find", plain]).stdout).not.toContain("- 문서:");
    // 폴더를 읽을 때도 담긴 메모마다 붙는다.
    expect(run(dir, ["memo", "--find", memo.path[0]!.id]).stdout).toContain("- 문서: 설계서 · 초안 · 프로젝트 shop\n");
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
    // 묶음을 정하지 않고 부른 다른 세션에게는 누가 진행 중인 묶음인지 함께 보인다.
    expect(run(dir, ["loop"], OTHER).stdout).toContain(`- 결제 재시도 설계 · 완료 0/3 · 진행 중인 세션: anthropic session- · relay loop next --design ${started.design!.slice(0, 8)}`);
    expect(json<{ bundles: Array<{ owner: { provider: string; sessionId: string } }> }>(dir, ["loop"], OTHER).bundles[0]!.owner).toEqual({ provider: "anthropic", sessionId: "session-me" });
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
    const wordy = "README의 재시도 절과 CHANGELOG에 세 번까지 다시 시도한다는 설명을 더했고 문서 사이트의 링크 검사 스크립트를 처음부터 끝까지 돌려 깨진 링크가 없음을 확인했다";
    const third = json(dir, ["loop", "next", "--review", "--result", wordy], ME);
    expect(third).toMatchObject({ progress: { done: 1, review: 1, doing: 1 } });
    expect(third.current!.title).toBe("문서 고치기");
    const long = "문서 고침. README의 재시도 절과 CHANGELOG에 세 번까지 다시 시도한다는 설명을 더했고 링크 검사가 통과했다.";
    const waiting = json(dir, ["loop", "next", "--result", long], ME);
    expect(waiting).toMatchObject({ stage: "review", current: null, upcoming: null, adopted: false, progress: { done: 2, review: 1 } });
    expect(json<{ meta: { docStatus: string } }>(dir, ["memo", "meta", started.design!]).meta.docStatus).toBe("draft");

    // 사람이 검토를 마치면(완료 칸으로) 마무리한다: 설계 메모가 채택으로 바뀌고 다음 명령이 없다.
    json(dir, ["task", "done", second.current!.id]);
    const finished = json(dir, ["loop", "next", ...ref], ME);
    expect(finished).toMatchObject({ stage: "done", adopted: true, designStatus: "adopted", command: null, progress: { total: 3, done: 3 } });
    // JSON은 결과 전문을 끝난 순서대로 싣는다(검토 칸에 있던 Task는 사람이 옮긴 때가 끝난 때다).
    expect(finished.results!.map((item) => item.result)).toEqual(["큐 구현, 테스트 통과", long, wordy]);
    expect(json<{ meta: { docStatus: string } }>(dir, ["memo", "meta", started.design!]).meta.docStatus).toBe("adopted");
    expect(run(dir, ["memo", "--find", started.design!]).stdout).toContain("- 문서: 설계서 · 채택 · 프로젝트 shop\n");
    const text = run(dir, ["loop", ...ref], ME).stdout;
    expect(text).toContain("모든 Task 완료 · 3/3");
    expect(text).toContain("- 재시도 큐 만들기 — 큐 구현, 테스트 통과");
    expect(text.trimEnd().split("\n").at(-1)).toStartWith("다음: loop가 끝났습니다.");
    // 머리말에 설계 메모의 상태가 보이고, 긴 결과는 첫 문장만 보인다(전문은 --full).
    expect(text.split("\n")[0]).toBe(`Relay loop · 완료 · 완료 3/3 · 설계 ${started.design!.slice(0, 8)} (채택)`);
    expect(text).toContain("- 문서 고치기 — 문서 고침. …\n");
    expect(text).not.toContain("링크 검사가 통과했다");
    // 첫 문장이 길면 낱말 사이에서 자른다.
    expect(text).toContain("- 화면에 상태 보이기 — README의 재시도 절과 CHANGELOG에 세 번까지 다시 시도한다는 설명을 더했고 문서 사이트의 링크 검사 스크립트를 처음부터 끝까지…\n");
    expect(text).toContain(`(결과는 첫 문장만 보였습니다. 전문: relay loop --design ${started.design!.slice(0, 8)} --full)`);
    const full = run(dir, ["loop", ...ref, "--full"], ME).stdout;
    expect(full).toContain(`- 문서 고치기 — ${long}`);
    expect(full).not.toContain("첫 문장만");
    // 끝난 묶음에 다시 부르면 아무것도 바꾸지 않고, 이미 채택됐다고 알린다.
    expect(json(dir, ["loop", "next", ...ref], ME)).toMatchObject({ stage: "done", adopted: false, changed: false, designStatus: "adopted" });
    expect(run(dir, ["loop", "next", ...ref], ME).stdout).toContain("설계 메모는 이미 채택 상태입니다");
  });

  test("담당 세션 누락과 결과 재전송을 거절하고 명시한 다음 Task에는 같은 결과도 허용한다", () => {
    const first = json(dir, ["loop", "start", "--design-file", file("d.md", "# 재시도"), "--plan", plan([{ title: "A" }, { title: "B" }])], ME);
    const next = ["loop", "next", "--design", first.design!, "--result", "테스트 통과"];
    for (const args of [next, [...next, "--take"]]) expect(run(dir, args).code).toBe(2);
    const guarded = [...next, "--task", first.current!.id];
    const second = json(dir, guarded, ME);
    expect(second.current!.title).toBe("B");
    for (const args of [guarded, next, [...guarded, "--review", "--take"]]) {
      expect(run(dir, args, ME).code).toBe(2);
    }
    expect(json(dir, ["loop"], ME)).toMatchObject({ progress: { doing: 1, done: 1 }, current: { title: "B" } });
    expect(json(dir, [...next, "--task", second.current!.id, "--take"], OTHER)).toMatchObject({ stage: "done", adopted: true });
  });

  test("완료 후 바뀐 계획은 새 항목만 시작하고 같은 계획을 다시 보내도 중복하지 않는다", () => {
    const design = file("d.md", "# 확장\n원문");
    const original = [{ title: "A", memo: "단위 테스트" }, { title: "B" }];
    const start = ["loop", "start", "--design-file", design, "--plan", plan(original)];
    const first = json(dir, start, ME);
    for (const result of ["A 검사", "B 검사"]) json(dir, ["loop", "next", "--result", result], ME);
    file("d.md", "# 확장\n추가 요구");
    expect(run(dir, start, ME).code).toBe(2);
    plan([{ title: "A", memo: "변경된 조건" }]);
    expect(run(dir, start, ME).code).toBe(2);
    expect(json(dir, ["loop", "check", "--design", first.design!])).toMatchObject({ source: "# 확장\n원문" });
    plan([...original, { title: "C", memo: "통합 테스트" }]);
    const third = json(dir, start, ME);
    expect(third).toMatchObject({ stage: "work", designStatus: "draft", progress: { done: 2, total: 3 }, current: { title: "C" } });
    expect(third.created).toHaveLength(1);
    expect(json(dir, start, ME)).toMatchObject({ created: [], current: { id: third.current!.id } });
    expect(json(dir, ["loop", "check"], ME)).toMatchObject({ source: "# 확장\n추가 요구", items: expect.arrayContaining([
      expect.objectContaining({ title: "A", result: "A 검사" }), expect.objectContaining({ title: "C", memo: "통합 테스트" }),
    ]) });
    expect(json(dir, ["loop", "next", "--result", "C 검사"], ME)).toMatchObject({ stage: "done", adopted: true });
  });

  test("되돌리기 전의 기록으로 채택하지 않고 결과가 보완되면 마무리한다", () => {
    const first = json(dir, ["loop", "start", "--design-file", file("d.md", "# 재검증"), "--plan", plan([{ title: "A" }])], ME);
    const ref = ["--design", first.design!];
    const id = first.current!.id;
    json(dir, ["loop", "next", "--result", "이전 결과"], ME);
    json(dir, ["task", "reopen", id]);
    json(dir, ["task", "done", id]);
    expect(json(dir, ["loop", "next", ...ref], ME)).toMatchObject({ stage: "verify", missingResults: [id], designStatus: "draft", adopted: false });
    expect(run(dir, ["loop", "check", ...ref]).stdout).toContain(`relay task reopen ${id}`);
    json(dir, ["task", "done", id, "--result", "재검증 통과"]);
    expect(json(dir, ["loop", "next", ...ref], ME)).toMatchObject({ stage: "done", adopted: true, missingResults: [] });
  });

  test("프로젝트 자리에 폴더 경로를 주면 폴더 이름을 프로젝트로 쓴다", () => {
    const design = file("design.md", "# 경로 설계\n");
    const started = json(dir, ["loop", "start", "--design-file", design, "--plan", plan([{ title: "하나" }]), "--project", "C:\\Users\\someone\\work\\shop-api\\"], ME);
    expect(started.current!.project).toBe("shop-api");
    const memo = json<{ path: Array<{ name: string }> }>(dir, ["memo", "--find", started.design!]);
    expect(memo.path.map((part) => part.name)).toEqual(["shop-api", "설계"]);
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
    expect(json(dir, ["loop", "start", "--blueprint", "search-plan"], ME)).toMatchObject({ stage: "plan", blueprintSlug: "search-plan", command: "relay loop start --design-file <설계.md> --blueprint search-plan --plan <plan.json>" });

    const noteId = json<{ noteId: string }>(dir, ["memo", "write", "--path", "Relay/설계", "--title", "검색 설계", "--body", "설계", "--type", "design"]).noteId;
    const started = json(dir, ["loop", "start", "--design", noteId.slice(0, 8), "--blueprint", "search-plan", "--plan", tasks], ME);
    expect(started).toMatchObject({ stage: "work", design: noteId, blueprint: created.item.id, memo: null });
    expect(started.current).toMatchObject({ title: "색인 고치기", project: "relay", design: noteId, blueprint: created.item.id });
    // 받은 문단은 슬러그를 적으므로 출력도 슬러그와 ID를 함께 보인다.
    const shown = run(dir, ["loop", "--design", noteId.slice(0, 8)], ME).stdout;
    expect(shown.split("\n")[0]).toBe(`Relay loop · 진행 · 완료 0/2 · 설계 ${noteId.slice(0, 8)} · 블루프린트 search-plan (${created.item.id.slice(0, 11)})`);
    expect(shown).toContain(`- 블루프린트: search-plan · ID: ${created.item.id} (relay blueprint search-plan)`);
    expect(run(dir, ["task", "show", started.current!.id]).stdout).toContain(`- 블루프린트: search-plan · ID: ${created.item.id}`);

    // 사람이 화면에서(여기서는 relay task로) 지금 Task를 끝내고 다음 것을 되돌려도 loop는 묶음의 상태를 그대로 읽는다.
    json(dir, ["task", "done", started.current!.id, "--result", "색인 검사 통과"]);
    const next = json(dir, ["loop", "next", "--blueprint", "search-plan"], ME);
    expect(next.current).toMatchObject({ title: "측정하기", status: "doing" });
    const done = run(dir, ["loop", "next", "--result", "p95 120ms → 40ms"], ME);
    expect(done.code).toBe(0);
    expect(done.stdout).toContain("설계 메모를 채택(adopted)으로 바꿨습니다");
    // 전달받은 일이 아니면(전달 기록이 없으면) 회신하라는 안내를 내지 않는다.
    expect(done.stdout).not.toContain("relay inbox reply");
    expect(json<{ delivery: unknown; command: string | null }>(dir, ["loop", "--blueprint", "search-plan"], ME)).toMatchObject({ delivery: null, command: null });
    // 묶음을 정하지 않으면 끝나지 않은 묶음을 보인다(여기서는 없음).
    expect(json<{ bundles: unknown[] }>(dir, ["loop"], ME).bundles).toEqual([]);
  });
});
