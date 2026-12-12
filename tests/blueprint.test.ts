import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  autoLayoutGraph, blueprintReference, botDeliveryMessage, canConnect, compileBlueprint, createDefaultGraph,
  deliveryWorkflow, maskSecretUrl, parseBlueprint, parseDeliveryRequest, resolveBlueprint, shortBlueprintRefs, taskWorkflowInstruction,
  type Blueprint, type BlueprintGraph, type NoteItem,
} from "@relay/core";
import { BlueprintStore } from "../src/blueprint/blueprint.store";
import { BotRegistry } from "../src/bots/registry";
import { WebhookBotAdapter } from "../src/bots/webhook.adapter";
import { NoteStore } from "../src/notes/notes.store";
import { handler } from "../src/web/server";
import { fixture } from "./helpers";

const note = (id: string, title: string, body: string, parentId: string | null = null, updatedAt = 100): NoteItem => ({
  id, kind: "note", parentId, title, body, position: null, createdAt: 10, updatedAt,
});
const folder = (id: string, name: string, parentId: string | null = null): NoteItem => ({
  id, kind: "folder", parentId, name, position: null, createdAt: 10, updatedAt: 10,
});

function sampleBlueprint(graph: BlueprintGraph, extra: Partial<Blueprint> = {}): Blueprint {
  return {
    id: "bp_00000001",
    slug: "deploy-plan",
    title: "배포 설계도",
    description: "배포 전 체크리스트와 정책",
    project: "my-app",
    graph,
    createdAt: 1000,
    updatedAt: 2000,
    ...extra,
  };
}

describe("Blueprint 공용 엔진 (@relay/core)", () => {
  test("canConnect: 포트 호환성·자기 연결·중복·순환을 막는다", () => {
    const graph: BlueprintGraph = {
      version: 1,
      nodes: [
        { id: "n1", type: "note", x: 0, y: 0, data: { noteId: "m1", mode: "full" } },
        { id: "p1", type: "prompt", x: 0, y: 120, data: { kind: "goal", title: "목표", text: "배포" } },
        { id: "g1", type: "group", x: 260, y: 0, data: { heading: "섹션", priority: "must" } },
        { id: "g2", type: "group", x: 520, y: 0, data: { heading: "섹션2", priority: "should" } },
        { id: "out", type: "output", x: 780, y: 0, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid" } },
      ],
      edges: [
        { id: "e1", source: "n1", sourcePort: "out", target: "g1", targetPort: "in", order: 0 },
        { id: "e2", source: "g1", sourcePort: "out", target: "g2", targetPort: "in", order: 0 },
      ],
    };
    expect(canConnect(graph.nodes, graph.edges, "n1", "out", "n1", "in").ok).toBe(false);
    // context·directive 핀은 자유롭게 이어 지시문↔메모 흐름을 만들 수 있고, 최종 출력(blueprint)만 되돌릴 수 없다.
    expect(canConnect(graph.nodes, graph.edges, "n1", "out", "p1", "in").ok).toBe(true);
    expect(canConnect(graph.nodes, graph.edges, "p1", "out", "n1", "in").ok).toBe(true);
    expect(canConnect(graph.nodes, graph.edges, "out", "out", "n1", "in").ok).toBe(false);
    expect(canConnect(graph.nodes, graph.edges, "p1", "out", "out", "directive").ok).toBe(true);
    expect(canConnect(graph.nodes, graph.edges, "n1", "out", "g1", "in").ok).toBe(false);
    // g2 → g1은 순환이므로 거부한다.
    expect(canConnect(graph.nodes, graph.edges, "g2", "out", "g1", "in").ok).toBe(false);
    expect(canConnect(graph.nodes, graph.edges, "g2", "out", "out", "context").ok).toBe(true);
  });

  test("계층형 주제 박스·메모 중첩 트리(A → A-1, A-2(→ A-2-1), A-3(→ A-3-1, A-3-2)): 본문 대신 ID 트리를 생성해 봇이 탐색하게 한다", () => {
    const graph: BlueprintGraph = {
      version: 1,
      nodes: [
        { id: "pGoal", type: "prompt", x: 0, y: 0, data: { kind: "goal", title: "업무 목표", text: "트리 구조를 따라 메모를 읽고 구현하세요." } },
        { id: "gA", type: "group", x: 640, y: 120, data: { heading: "A", priority: "must", description: "최상위 주제 박스" } },
        { id: "nA1", type: "note", x: 320, y: 0, data: { noteId: "note_a1_0001", mode: "ref", roleLabel: "핵심 스펙" } },
        { id: "nA2", type: "note", x: 320, y: 140, data: { noteId: "note_a2_0002", mode: "ref" } },
        { id: "nA21", type: "note", x: 0, y: 140, data: { noteId: "note_a21_003", mode: "ref" } },
        { id: "gA3", type: "group", x: 320, y: 280, data: { heading: "A-3", priority: "must" } },
        { id: "nA31", type: "note", x: 0, y: 260, data: { noteId: "note_a31_004", mode: "ref" } },
        { id: "nA32", type: "note", x: 0, y: 380, data: { noteId: "note_a32_005", mode: "ref" } },
        { id: "out", type: "output", x: 960, y: 120, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid", contentMode: "tree" } },
      ],
      edges: [
        { id: "e0", source: "pGoal", sourcePort: "out", target: "out", targetPort: "directive", order: 0 },
        { id: "e1", source: "nA1", sourcePort: "out", target: "gA", targetPort: "in", order: 0 },
        { id: "e2", source: "nA21", sourcePort: "out", target: "nA2", targetPort: "in", order: 0 },
        { id: "e3", source: "nA2", sourcePort: "out", target: "gA", targetPort: "in", order: 1 },
        { id: "e4", source: "nA31", sourcePort: "out", target: "gA3", targetPort: "in", order: 0 },
        { id: "e5", source: "nA32", sourcePort: "out", target: "gA3", targetPort: "in", order: 1 },
        { id: "e6", source: "gA3", sourcePort: "out", target: "gA", targetPort: "in", order: 2 },
        { id: "e7", source: "gA", sourcePort: "out", target: "out", targetPort: "must", order: 0 },
      ],
    };
    const notes = [
      note("note_a1_0001", "A-1", "본문 A-1의 아주 긴 상세 내용(기본 모드에서는 실리지 않음)"),
      note("note_a2_0002", "A-2", "본문 A-2의 상세 내용"),
      note("note_a21_003", "A-2-1", "본문 A-2-1의 상세 내용"),
      note("note_a31_004", "A-3-1", "본문 A-3-1의 상세 내용"),
      note("note_a32_005", "A-3-2", "본문 A-3-2의 상세 내용"),
    ];
    const compiled = compileBlueprint(sampleBlueprint(graph), { notes, sessions: [] });
    expect(compiled.contentMode).toBe("tree");
    expect(compiled.treeText).toBe([
      "A — 최상위 주제 박스",
      " └ A-1 (note_a1_) — 핵심 스펙",
      " └ A-2 (note_a2_)",
      "  └ A-2-1 (note_a21)",
      " └ A-3",
      "  └ A-3-1 (note_a31)",
      "  └ A-3-2 (note_a32)",
    ].join("\n"));
    // 기본 트리 모드에서는 메모 본문 전체를 싣지 않고 ID와 탐색 명령을 전달한다.
    expect(compiled.markdown).toContain("## 지시사항");
    expect(compiled.markdown).toContain("트리 구조를 따라 메모를 읽고 구현하세요.");
    expect(compiled.markdown).toContain("## 설계도 구조");
    expect(compiled.markdown).toContain(" └ A-2 (note_a2_)");
    expect(compiled.markdown).toContain("  └ A-2-1 (note_a21)");
    expect(compiled.markdown).toContain("relay memo --find <ID>");
    expect(compiled.markdown).not.toContain("본문 A-1의 아주 긴 상세 내용");
    expect(compiled.markdown).not.toContain("본문 A-2-1의 상세 내용");

    // 봇 전달 메시지(hybrid)에도 전체 계층 ID 트리가 그대로 실린다.
    const msg = botDeliveryMessage(compiled, "hybrid", "우선 A-1부터 확인하세요.");
    expect(msg).toContain("A — 최상위 주제 박스");
    expect(msg).toContain("  └ A-3-2 (note_a32)");
    expect(msg).toContain("우선 A-1부터 확인하세요.");
    expect(msg).toContain("relay memo --find <ID>");
    expect(msg).not.toContain("본문 A-1의 아주 긴 상세 내용");

    // --full 모드에서는 본문까지 함께 포함한다.
    const full = compileBlueprint(sampleBlueprint(graph), { notes, sessions: [] }, { contentMode: "full" });
    expect(full.markdown).toContain("본문 A-1의 아주 긴 상세 내용");
    expect(full.markdown).toContain("본문 A-2-1의 상세 내용");
  });

  test("빈 컨텍스트 메모(prompt kind: context): 트리에서 [메모]로 구분되고 본문은 '작성한 컨텍스트 메모' 섹션에 실린다", () => {
    const graph: BlueprintGraph = {
      version: 1,
      nodes: [
        { id: "pGoal", type: "prompt", x: 0, y: 0, data: { kind: "goal", title: "작업 목표", text: "배포 점검을 진행하세요." } },
        { id: "pCtx", type: "prompt", x: 0, y: 140, data: { kind: "context", title: "임시 운영 메모", text: "야간 배치 종료 후에만 반영" } },
        { id: "gA", type: "group", x: 320, y: 140, data: { heading: "배포 묶음", priority: "must" } },
        { id: "out", type: "output", x: 640, y: 80, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid", contentMode: "tree" } },
      ],
      edges: [
        { id: "e1", source: "pGoal", sourcePort: "out", target: "out", targetPort: "directive", order: 0 },
        { id: "e2", source: "pCtx", sourcePort: "out", target: "gA", targetPort: "in", order: 0 },
        { id: "e3", source: "gA", sourcePort: "out", target: "out", targetPort: "must", order: 0 },
      ],
    };
    const compiled = compileBlueprint(sampleBlueprint(graph), { notes: [], sessions: [] });
    expect(compiled.treeText).toContain(" └ [메모] 임시 운영 메모");
    expect(compiled.markdown).toContain("## 지시사항");
    expect(compiled.markdown).toContain("배포 점검을 진행하세요.");
    expect(compiled.markdown).toContain("## 작성한 컨텍스트 메모");
    expect(compiled.markdown).toContain("야간 배치 종료 후에만 반영");
    expect(compiled.directives.some((d) => d.text === "야간 배치 종료 후에만 반영")).toBe(true);
  });

  test("임의 체인(최초 지시문 → 메모 A → 중간 지시문 → 메모 B → 메모 C → 출력)이 본문 포함 모드에서 연결 순서대로 컴파일된다", () => {
    const graph: BlueprintGraph = {
      version: 1,
      nodes: [
        { id: "pStart", type: "prompt", x: 0, y: 0, data: { kind: "goal", title: "최초 지시문", text: "1단계 요구사항 파악" } },
        { id: "nA", type: "note", x: 320, y: 0, data: { noteId: "mA", mode: "full", roleLabel: "1차 스펙" } },
        { id: "pMid", type: "prompt", x: 640, y: 0, data: { kind: "rules", title: "중간 지시문", text: "2단계 제약 확인 후 구현" } },
        { id: "nB", type: "note", x: 960, y: 0, data: { noteId: "mB", mode: "full" } },
        { id: "nC", type: "note", x: 1280, y: 0, data: { noteId: "mC", mode: "full" } },
        { id: "out", type: "output", x: 1600, y: 0, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid", contentMode: "full" } },
      ],
      edges: [
        { id: "e1", source: "pStart", sourcePort: "out", target: "nA", targetPort: "in", order: 0 },
        { id: "e2", source: "nA", sourcePort: "out", target: "pMid", targetPort: "in", order: 0 },
        { id: "e3", source: "pMid", sourcePort: "out", target: "nB", targetPort: "in", order: 0 },
        { id: "e4", source: "nB", sourcePort: "out", target: "nC", targetPort: "in", order: 0 },
        { id: "e5", source: "nC", sourcePort: "out", target: "out", targetPort: "must", order: 0 },
      ],
    };
    const notes = [
      note("mA", "요구사항 메모", "로그인 API 명세 본문"),
      note("mB", "보안 메모", "토큰 만료 정책 본문"),
      note("mC", "검증 메모", "통합 테스트 체크리스트 본문"),
    ];
    const compiled = compileBlueprint(sampleBlueprint(graph), { notes, sessions: [] });
    expect(compiled.manifest.prompts).toBe(2);
    expect(compiled.manifest.notes.map((n) => n.id)).toEqual(["mA", "mB", "mC"]);
    const bodyMd = compiled.markdown.slice(compiled.markdown.indexOf("## 필수 기준"));
    const i1 = bodyMd.indexOf("1단계 요구사항 파악");
    const i2 = bodyMd.indexOf("로그인 API 명세 본문");
    const i3 = bodyMd.indexOf("2단계 제약 확인 후 구현");
    const i4 = bodyMd.indexOf("토큰 만료 정책 본문");
    const i5 = bodyMd.indexOf("통합 테스트 체크리스트 본문");
    expect(i1).toBeGreaterThan(-1);
    expect(i1).toBeLessThan(i2);
    expect(i2).toBeLessThan(i3);
    expect(i3).toBeLessThan(i4);
    expect(i4).toBeLessThan(i5);
  });

  test("compileBlueprint: 결정론적 순서, 우선순위 중복 제거, 섹션 추출, 비밀 가림, 경고·예산 축약", () => {
    const graph: BlueprintGraph = {
      version: 1,
      nodes: [
        { id: "p1", type: "prompt", x: 0, y: 0, data: { kind: "goal", title: "목표", text: "릴리스 검증 완료" } },
        { id: "n1", type: "note", x: 0, y: 120, data: { noteId: "m1", mode: "full", roleLabel: "기준 스펙" } },
        { id: "n2", type: "note", x: 0, y: 240, data: { noteId: "m2", mode: "section", heading: "체크리스트" } },
        { id: "n3", type: "note", x: 0, y: 360, data: { noteId: "m1", mode: "full" } },
        { id: "n4", type: "note", x: 0, y: 480, data: { noteId: "missing", mode: "full" } },
        { id: "gMust", type: "group", x: 260, y: 120, data: { heading: "필수 기준", priority: "must" } },
        { id: "gRef", type: "group", x: 260, y: 320, data: { heading: "참고 자료", priority: "reference" } },
        { id: "out", type: "output", x: 560, y: 160, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid" } },
      ],
      edges: [
        { id: "e0", source: "p1", sourcePort: "out", target: "out", targetPort: "directive", order: 0 },
        { id: "e1", source: "n2", sourcePort: "out", target: "gMust", targetPort: "in", order: 1 },
        { id: "e2", source: "n1", sourcePort: "out", target: "gMust", targetPort: "in", order: 0 },
        { id: "e3", source: "n3", sourcePort: "out", target: "gRef", targetPort: "in", order: 0 },
        { id: "e4", source: "n4", sourcePort: "out", target: "gRef", targetPort: "in", order: 1 },
        { id: "e5", source: "gMust", sourcePort: "out", target: "out", targetPort: "must", order: 0 },
        { id: "e6", source: "gRef", sourcePort: "out", target: "out", targetPort: "context", order: 1 },
      ],
    };
    const bp = sampleBlueprint(graph);
    const notes = [
      note("m1", "인증 정책", "토큰은 api_key = secret_demo_value_1234567890 로 두지 않는다."),
      note("m2", "배포 안내", "# 개요\n소개 문장\n## 체크리스트\n- 마이그레이션 확인\n## 기타\n제외될 줄"),
    ];
    const first = compileBlueprint(bp, { notes, sessions: [] }, { contentMode: "full" });
    const second = compileBlueprint(bp, { notes, sessions: [] }, { contentMode: "full" });
    expect(first.compiledHash).toBe(second.compiledHash);
    expect(first.markdown).toBe(second.markdown);
    // m1은 gMust(must)에서 1회만 포함되고 gRef(reference)에서는 중복 제거된다.
    expect(first.manifest.notes.map((n) => n.id)).toEqual(["m1", "m2"]);
    expect(first.markdown).toContain("## 지시사항");
    expect(first.markdown).toContain("릴리스 검증 완료");
    expect(first.markdown).toContain("마이그레이션 확인");
    expect(first.markdown).not.toContain("제외될 줄");
    expect(first.markdown).toContain("[가림]");
    expect(first.markdown).not.toContain("secret_demo_value_1234567890");
    expect(first.redacted).toBeGreaterThanOrEqual(1);
    expect(first.warnings.some((w) => w.code === "MISSING_NOTE" && w.nodeId === "n4")).toBe(true);
    // --raw 모드에서는 원문 유지
    const raw = compileBlueprint(bp, { notes, sessions: [] }, { contentMode: "full", raw: true });
    expect(raw.markdown).toContain("secret_demo_value_1234567890");
  });

  test("폴더·필터·대체 문서 경고·자동 정렬·ID 해석·URL 마스킹", () => {
    const f1 = folder("f1", "아키텍처");
    const mOld = note("m_old", "옛 결정", "옛 내용", "f1", 10);
    const mNew = note("m_new", "새 결정", "새 내용", "f1", 20);
    const graph: BlueprintGraph = {
      version: 1,
      nodes: [
        { id: "fn", type: "folder", x: 10, y: 10, data: { sourceKind: "folder", target: "f1", recursive: true, sortBy: "updated" } },
        { id: "flt", type: "filter", x: 20, y: 20, data: { excludeSuperseded: true } },
        { id: "out", type: "output", x: 30, y: 30, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "link" } },
      ],
      edges: [
        { id: "e1", source: "fn", sourcePort: "out", target: "flt", targetPort: "in", order: 0 },
        { id: "e2", source: "flt", sourcePort: "out", target: "out", targetPort: "context", order: 0 },
      ],
    };
    const compiled = compileBlueprint(sampleBlueprint(graph), {
      notes: [f1, mOld, mNew],
      sessions: [],
      meta: [
        { noteId: "m_old", docType: "decision", docStatus: "superseded", project: "my-app", sourceRepo: "", sourcePath: "", sourceCommit: "", supersededBy: "m_new", updatedAt: 15 },
        { noteId: "m_new", docType: "decision", docStatus: "adopted", project: "my-app", sourceRepo: "", sourcePath: "", sourceCommit: "", supersededBy: null, updatedAt: 20 },
      ],
    });
    expect(compiled.manifest.notes.map((n) => n.id)).toEqual(["m_new"]);

    const laidOut = autoLayoutGraph(graph);
    const xOf = (id: string) => laidOut.nodes.find((n) => n.id === id)!.x;
    expect(xOf("fn")).toBeLessThan(xOf("flt"));
    expect(xOf("flt")).toBeLessThan(xOf("out"));

    const list = [sampleBlueprint(graph, { id: "bp_aaa11111", slug: "alpha" }), sampleBlueprint(graph, { id: "bp_bbb22222", slug: "beta" })];
    expect(resolveBlueprint(list, "alpha").id).toBe("bp_aaa11111");
    expect(resolveBlueprint(list, "bp_bbb").id).toBe("bp_bbb22222");
    expect(shortBlueprintRefs(list.map((b) => b.id)).get("bp_aaa11111")?.length).toBeGreaterThanOrEqual(6);
    expect(blueprintReference(list[0]!, "bp_aaa")).toContain("Blueprint ID: alpha");
    expect(maskSecretUrl("https://hooks.example.com/services/T00/B00/secret?token=abc")).toBe("https://hooks.example.com/services/••••?••••");
  });

  test("작업 절차: plan이면 설계 메모 → Task → 업무 보드 문단이 컴파일 결과와 전달 메시지에 한 번씩 붙는다", () => {
    const graph = (workflow?: "plan" | "direct"): BlueprintGraph => ({
      version: 1,
      nodes: [
        { id: "p1", type: "prompt", x: 0, y: 0, data: { kind: "goal", title: "목표", text: "결제 모듈을 고친다" } },
        { id: "out", type: "output", x: 400, y: 0, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid", contentMode: "tree", ...(workflow ? { workflow } : {}) } },
      ],
      edges: [{ id: "e1", source: "p1", sourcePort: "out", target: "out", targetPort: "directive", order: 0 }],
    });
    const heading = "## 작업 절차 (Relay 업무)";
    const count = (text: string) => text.split(heading).length - 1;

    // 예전 설계도(값 없음)와 direct는 문단이 없고 결과가 서로 같다.
    const legacy = compileBlueprint(sampleBlueprint(graph()), { notes: [] });
    const direct = compileBlueprint(sampleBlueprint(graph("direct")), { notes: [] });
    expect(legacy).toMatchObject({ workflow: "direct", workflowText: "" });
    expect(legacy.markdown).not.toContain(heading);
    expect(direct.compiledHash).toBe(legacy.compiledHash);

    const plan = compileBlueprint(sampleBlueprint(graph("plan")), { notes: [] });
    expect(plan.workflow).toBe("plan");
    expect(plan.workflowText).toBe(taskWorkflowInstruction({ blueprintRef: "deploy-plan", project: "my-app" }));
    expect(plan.workflowText).toContain("relay loop start --blueprint deploy-plan --project \"my-app\" --design-file");
    expect(plan.workflowText).toContain('--project "my-app"');
    expect(count(plan.markdown)).toBe(1);
    expect(plan.markdown.indexOf(heading)).toBeLessThan(plan.markdown.indexOf("## 탐색 방법"));
    expect(plan.compiledHash).not.toBe(legacy.compiledHash);
    for (const style of ["link", "hybrid", "inline"] as const) {
      const message = botDeliveryMessage(plan, style, "추가 지시", { deliveryId: "dlv_1" });
      expect(count(message)).toBe(1);
      expect(message.indexOf(heading)).toBeLessThan(message.indexOf("## 결과 회신"));
      // 회신 문단은 본문의 맨 끝이고, Orca가 뒤에 붙이는 회신 안내를 짚어 따르지 않게 한다.
      expect(message).toContain("relay inbox reply dlv_1 --stdin");
      expect(message.trimEnd().split("\n").at(-1)).toContain("`orca orchestration reply --id …` 안내는 따르지 않습니다");
      expect(botDeliveryMessage(legacy, style, "", { deliveryId: "dlv_1" })).not.toContain(heading);
    }

    // 이번 한 번만 덮어쓰기: 컴파일 옵션, 전달 요청, 전달 기록의 options.
    expect(compileBlueprint(sampleBlueprint(graph("plan")), { notes: [] }, { workflow: "direct" }).markdown).toBe(legacy.markdown);
    expect(compileBlueprint(sampleBlueprint(graph()), { notes: [] }, { workflow: "plan" }).markdown).toBe(plan.markdown);
    expect(taskWorkflowInstruction({ blueprintRef: "bp_1" })).toContain("--project <프로젝트>");
    const target = { adapterId: "orca", targetId: "bot-1" };
    expect(parseDeliveryRequest({ target, workflow: "plan" }).workflow).toBe("plan");
    expect(parseDeliveryRequest({ target }).workflow).toBeUndefined();
    expect(() => parseDeliveryRequest({ target, workflow: "later" })).toThrow();
    expect([deliveryWorkflow({ workflow: "direct" }), deliveryWorkflow({ workflow: "x" }), deliveryWorkflow(null)]).toEqual(["direct", undefined, undefined]);

    // 저장 형식은 기존 plan을 보존하고, 새 설계도는 바로 작업으로 시작한다.
    const output = (bp: Blueprint) => bp.graph.nodes.find((node) => node.type === "output")!.data;
    expect(output(parseBlueprint(sampleBlueprint(graph("plan"))))).toMatchObject({ workflow: "plan" });
    expect(output(parseBlueprint(sampleBlueprint(graph("direct"))))).not.toHaveProperty("workflow");
    expect(output(parseBlueprint(sampleBlueprint(graph())))).not.toHaveProperty("workflow");
    expect(compileBlueprint(sampleBlueprint(createDefaultGraph()), { notes: [] })).toMatchObject({ workflow: "direct", workflowText: "" });
    expect(() => parseBlueprint(sampleBlueprint({ ...graph(), nodes: graph().nodes.map((node) => node.type === "output" ? { ...node, data: { ...node.data, workflow: "later" as never } } : node) }))).toThrow();
  });

  test("parseBlueprint: 출력 노드가 정확히 1개가 아니면 거부", () => {
    const empty = { id: "bp_bad", title: "잘못됨", graph: { version: 1, nodes: [], edges: [] } };
    expect(() => parseBlueprint(empty)).toThrow();
  });
});

describe("SQLite BlueprintStore 및 로컬 HTTP API", () => {
  let f: ReturnType<typeof fixture>;
  beforeEach(() => { f = fixture(); });
  afterEach(() => { f.close(); });

  test("CRUD, revision 증가, merge, deliveries, bot_profiles 비밀 마스킹", () => {
    const store = new BlueprintStore(f.db);
    expect(store.list()).toEqual({ schemaVersion: 1, revision: 0, items: [] });

    const bp = sampleBlueprint(createDefaultGraph(() => `n_${Math.random().toString(36).slice(2, 8)}`));
    const applied = store.apply({ upserts: [bp], deletes: [] });
    expect(applied.revision).toBe(1);
    expect(store.list().items).toHaveLength(1);

    // merge는 더 최근 수정본을 남긴다.
    const merged = store.merge([{ ...bp, title: "더 최신", updatedAt: bp.updatedAt + 50 }]);
    expect(merged).toMatchObject({ added: 0, updated: 1, kept: 0, revision: 2 });
    expect(store.get(bp.id)?.title).toBe("더 최신");

    // 봇 프로필 비밀 URL·토큰은 공개 뷰에 절대 원문으로 나가지 않는다.
    const profile = store.saveProfile({
      adapterId: "webhook",
      name: "테스트 웹훅",
      description: "테스트용",
      url: "https://hooks.example.com/secret-path-999",
      authHeader: "Authorization",
      authToken: "Bearer top-secret-token",
    });
    expect(profile.endpointMasked).toBe("https://hooks.example.com/••••");
    expect(profile.hasSecret).toBe(true);
    expect(JSON.stringify(store.listProfiles())).not.toContain("secret-path-999");
    expect(JSON.stringify(store.listProfiles())).not.toContain("top-secret-token");
    expect(store.getProfileSecret(profile.id)?.secret.url).toBe("https://hooks.example.com/secret-path-999");

    // 전달 기록 생성·갱신·회신
    const dlv = store.createDelivery({
      id: "dlv_1", blueprintId: bp.id, blueprintTitle: "더 최신", compiledHash: "abc123",
      deliveryStyle: "hybrid", adapterId: "webhook", targetId: `webhook:${profile.id}`, targetName: "테스트 웹훅",
      deviceId: "local", subject: "테스트", extraNote: "", options: {}, state: "requested",
      externalRef: null, summary: null, error: null, replies: [],
    });
    const updated = store.updateDelivery(dlv.id, { state: "sent", summary: "HTTP 200", reply: { at: Date.now(), from: "user", text: "확인 부탁" } });
    expect(updated.state).toBe("sent");
    expect(updated.replies).toHaveLength(1);
    expect(store.listDeliveries({ blueprintId: bp.id })).toHaveLength(1);
  });

  test("로컬 HTTP API: /api/v1/blueprints, ETag 304, /api/v1/bots/profiles, /api/v1/blueprints/:id/deliver, reply", async () => {
    const received: unknown[] = [];
    const mockHook = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        received.push({ auth: req.headers.get("authorization"), body: await req.json() });
        return Response.json({ ok: true, id: "msg_1", reply: "수신 완료" });
      },
    });
    try {
      const notes = new NoteStore(f.db);
      notes.apply({ upserts: [note("n_spec", "API 명세", "GET /health -> 200 OK")], deletes: [] });
      const bpStore = new BlueprintStore(f.db);
      const registry = new BotRegistry([new WebhookBotAdapter(bpStore)], () => bpStore.listProfiles());
      const handle = handler(f.service, f.config, { notes, blueprints: { store: bpStore, registry } });
      const host = `127.0.0.1:${f.config.webPort}`;
      const origin = `http://${host}`;
      const call = (method: string, pathname: string, body?: unknown, extraHeaders: Record<string, string> = {}) =>
        handle(new Request(`${origin}${pathname}`, {
          method,
          headers: { Host: host, Origin: origin, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...extraHeaders },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }));

      const bp = sampleBlueprint({
        version: 1,
        nodes: [
          { id: "n1", type: "note", x: 40, y: 60, data: { noteId: "n_spec", mode: "full" } },
          { id: "out", type: "output", x: 400, y: 60, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid" } },
        ],
        edges: [{ id: "e1", source: "n1", sourcePort: "out", target: "out", targetPort: "context", order: 0 }],
      });

      const saveRes = await call("POST", "/api/v1/blueprints", { upserts: [bp], deletes: [] });
      expect(saveRes.status).toBe(200);
      const listRes = await call("GET", "/api/v1/blueprints");
      expect(listRes.status).toBe(200);
      const etag = listRes.headers.get("etag")!;
      const notMod = await call("GET", "/api/v1/blueprints", undefined, { "If-None-Match": etag });
      expect(notMod.status).toBe(304);

      const compRes = await call("POST", `/api/v1/blueprints/${bp.id}/compile`, {});
      expect(compRes.status).toBe(200);
      const compData = await compRes.json() as { markdown: string; treeText: string; contentMode: string };
      expect(compData.contentMode).toBe("tree");
      expect(compData.treeText).toContain("API 명세 (n_spec)");
      expect(compData.markdown).not.toContain("GET /health -> 200 OK");

      const fullRes = await call("POST", `/api/v1/blueprints/${bp.id}/compile`, { contentMode: "full" });
      expect(fullRes.status).toBe(200);
      const fullData = await fullRes.json() as { markdown: string };
      expect(fullData.markdown).toContain("GET /health -> 200 OK");

      const profRes = await call("POST", "/api/v1/bots/profiles", {
        upsert: {
          adapterId: "webhook", name: "로컬 훅 봇", url: `http://127.0.0.1:${mockHook.port}/hook`,
          authHeader: "Authorization", authToken: "Bearer local-test",
        },
      });
      expect(profRes.status).toBe(200);
      const profData = await profRes.json() as { profile: { id: string } };

      const botsRes = await call("GET", "/api/v1/bots");
      const botsData = await botsRes.json() as { items: Array<{ id: string; name: string }> };
      const targetId = `webhook:${profData.profile.id}`;
      expect(botsData.items.some((b) => b.id === targetId)).toBe(true);

      const dlvRes = await call("POST", `/api/v1/blueprints/${bp.id}/deliver`, {
        target: { adapterId: "webhook", targetId, label: "로컬 훅 봇" },
        subject: "검증 요청",
        extraNote: "확인 부탁드립니다.",
        deliveryStyle: "inline",
      });
      expect(dlvRes.status).toBe(200);
      const dlvData = await dlvRes.json() as { delivery: { id: string; state: string } };
      expect(dlvData.delivery.state).toBe("sent");
      expect(received).toHaveLength(1);
      expect((received[0] as { auth: string }).auth).toBe("Bearer local-test");

      const replyRes = await call("POST", `/api/v1/deliveries/${dlvData.delivery.id}/reply`, { body: "추가 확인 완료" });
      expect(replyRes.status).toBe(200);
      expect(received).toHaveLength(2);
      // Webhook 동기 reply("수신 완료")가 자동으로 수신함에 적재됐는지 확인
      const inbox1 = await (await call("GET", "/api/v1/inbox")).json() as { unreadCount: number; items: Array<{ id: string; body: string }> };
      expect(inbox1.unreadCount).toBe(1);
      expect(inbox1.items[0]!.body).toContain("수신 완료");

      // 봇이 relay:<deliveryId> 형태로 전문 Markdown 결과를 수신함에 회신하면 전달 상태도 finished로 동기화된다.
      const botReturnRes = await call("POST", "/api/v1/inbox", {
        deliveryId: `relay:${dlvData.delivery.id}`,
        state: "finished",
        body: "## 검증 보고서\n\n- `GET /health` 200 OK 확인\n- 모든 항목 정상",
      });
      expect(botReturnRes.status).toBe(200);
      const botReturn = await botReturnRes.json() as { item: { id: string; senderName: string; subject: string; body: string }; delivery: { state: string } };
      expect(botReturn.item.senderName).toBe("로컬 훅 봇");
      expect(botReturn.item.subject).toBe("검증 요청");
      expect(botReturn.delivery.state).toBe("finished");

      // 읽음 처리 및 삭제
      const readRes = await (await call("POST", "/api/v1/inbox/read", { ids: [botReturn.item.id], read: true })).json() as { unreadCount: number };
      expect(readRes.unreadCount).toBe(1);
      const readAll = await (await call("POST", "/api/v1/inbox/read", { all: true, read: true })).json() as { unreadCount: number };
      expect(readAll.unreadCount).toBe(0);
      const delRes = await (await call("POST", `/api/v1/inbox/${botReturn.item.id}/delete`, {})).json() as { deleted: boolean };
      expect(delRes.deleted).toBe(true);
    } finally {
      mockHook.stop(true);
    }
  });
});
