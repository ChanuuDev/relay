import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  autoLayoutGraph, blueprintReference, canConnect, compileBlueprint, createDefaultGraph,
  maskSecretUrl, parseBlueprint, resolveBlueprint, shortBlueprintRefs,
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

  test("임의 체인(최초 지시문 → 메모 A → 중간 지시문 → 메모 B → 메모 C → 출력)이 연결 순서대로 컴파일된다", () => {
    const graph: BlueprintGraph = {
      version: 1,
      nodes: [
        { id: "pStart", type: "prompt", x: 0, y: 0, data: { kind: "goal", title: "최초 지시문", text: "1단계 요구사항 파악" } },
        { id: "nA", type: "note", x: 320, y: 0, data: { noteId: "mA", mode: "full", roleLabel: "1차 스펙" } },
        { id: "pMid", type: "prompt", x: 640, y: 0, data: { kind: "rules", title: "중간 지시문", text: "2단계 제약 확인 후 구현" } },
        { id: "nB", type: "note", x: 960, y: 0, data: { noteId: "mB", mode: "full" } },
        { id: "nC", type: "note", x: 1280, y: 0, data: { noteId: "mC", mode: "full" } },
        { id: "out", type: "output", x: 1600, y: 0, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid" } },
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
    const md = compiled.markdown;
    const i1 = md.indexOf("1단계 요구사항 파악");
    const i2 = md.indexOf("로그인 API 명세 본문");
    const i3 = md.indexOf("2단계 제약 확인 후 구현");
    const i4 = md.indexOf("토큰 만료 정책 본문");
    const i5 = md.indexOf("통합 테스트 체크리스트 본문");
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
    const first = compileBlueprint(bp, { notes, sessions: [] });
    const second = compileBlueprint(bp, { notes, sessions: [] });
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
    const raw = compileBlueprint(bp, { notes, sessions: [] }, { raw: true });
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
      const compData = await compRes.json() as { markdown: string };
      expect(compData.markdown).toContain("GET /health -> 200 OK");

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
        target: { adapterId: "webhook", targetId },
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
    } finally {
      mockHook.stop(true);
    }
  });
});
