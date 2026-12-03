import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { testApp, type TestApp } from "./helpers.js";

function sampleBp(noteId: string) {
  return {
    id: "bp_remote_1",
    slug: "remote-plan",
    title: "원격 설계도",
    description: "원격 서버 블루프린트 테스트",
    project: "my-app",
    graph: {
      version: 1,
      nodes: [
        { id: "p1", type: "prompt", x: 0, y: 0, data: { kind: "goal", title: "목표", text: "배포 점검" } },
        { id: "n1", type: "note", x: 0, y: 120, data: { noteId, mode: "full" } },
        { id: "out", type: "output", x: 420, y: 60, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid" } },
      ],
      edges: [
        { id: "e1", source: "p1", sourcePort: "out", target: "out", targetPort: "directive", order: 0 },
        { id: "e2", source: "n1", sourcePort: "out", target: "out", targetPort: "context", order: 0 },
      ],
    },
    createdAt: 100,
    updatedAt: 200,
  };
}

async function startMockWebhook(): Promise<{ server: Server; url: string; received: Array<{ auth?: string; body: unknown }> }> {
  const received: Array<{ auth?: string; body: unknown }> = [];
  const server = createServer((req, res) => {
    let data = "";
    req.on("data", (chunk) => { data += chunk; });
    req.on("end", () => {
      received.push({ auth: req.headers.authorization, body: data ? JSON.parse(data) : null });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, id: "msg_remote_1", reply: "원격 훅 수신됨" }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}/hook`, received };
}

describe("원격 Blueprint · Bot · Delivery API", () => {
  let t: TestApp;
  beforeEach(async () => { t = await testApp(); });
  afterEach(async () => { await t.close(); });

  test("블루프린트 저장·ETag 304·컴파일·삭제", async () => {
    const empty = await t.get("/api/v1/blueprints").expect(200);
    expect(empty.body).toEqual({ schemaVersion: 1, revision: 0, items: [] });
    expect(empty.headers.etag).toBe('"0"');

    await t.post("/api/v1/notes", {
      upserts: [{ id: "n_doc", kind: "note", parentId: null, title: "서버 정책", body: "타임아웃은 30초다." }],
      deletes: [],
    }).expect(200);

    const saved = (await t.post("/api/v1/blueprints", { upserts: [sampleBp("n_doc")], deletes: [] }).expect(200)).body;
    expect(saved.revision).toBe(1);
    await t.get("/api/v1/blueprints").set("If-None-Match", '"1"').expect(304);

    const compiled = (await t.post("/api/v1/blueprints/remote-plan/compile", {}).expect(200)).body;
    expect(compiled.contentMode).toBe("tree");
    expect(compiled.markdown).toContain("배포 점검");
    expect(compiled.treeText).toContain("서버 정책 (n_doc)");
    expect(compiled.markdown).not.toContain("타임아웃은 30초다.");

    const compiledFull = (await t.post("/api/v1/blueprints/remote-plan/compile", { contentMode: "full" }).expect(200)).body;
    expect(compiledFull.markdown).toContain("타임아웃은 30초다.");

    await t.post("/api/v1/blueprints", { upserts: [], deletes: ["bp_remote_1"] }).expect(200);
    expect((await t.get("/api/v1/blueprints").expect(200)).body.items).toEqual([]);
  });

  test("Webhook 봇 프로필 저장(비밀 마스킹)·직접 전달·간단 회신", async () => {
    const mock = await startMockWebhook();
    try {
      await t.post("/api/v1/notes", {
        upserts: [{ id: "n_doc", kind: "note", parentId: null, title: "규칙", body: "롤백 준비 필수" }],
        deletes: [],
      }).expect(200);
      await t.post("/api/v1/blueprints", { upserts: [sampleBp("n_doc")], deletes: [] }).expect(200);

      const saved = (await t.post("/api/v1/bots/profiles", {
        upsert: {
          adapterId: "webhook", name: "원격 웹훅 봇", description: "자동 알림",
          url: mock.url, authHeader: "Authorization", authToken: "Bearer secret-remote-1",
        },
      }).expect(200)).body;
      expect(saved.profile.hasSecret).toBe(true);
      expect(JSON.stringify(saved.profile)).not.toContain("secret-remote-1");

      const bots = (await t.get("/api/v1/bots").expect(200)).body;
      const targetId = `webhook:${saved.profile.id}`;
      expect(bots.items.some((b: { id: string }) => b.id === targetId)).toBe(true);

      const delivered = (await t.post("/api/v1/blueprints/remote-plan/deliver", {
        target: { adapterId: "webhook", targetId },
        subject: "원격 배포 검토",
        extraNote: "우선 확인",
        deliveryStyle: "hybrid",
      }).expect(200)).body;
      expect(delivered.delivery.state).toBe("sent");
      expect(mock.received).toHaveLength(1);
      expect(mock.received[0]!.auth).toBe("Bearer secret-remote-1");

      const replied = (await t.post(`/api/v1/deliveries/${delivered.delivery.id}/reply`, { body: "추가 확인 완료" }).expect(200)).body;
      expect(replied.delivery.replies.length).toBeGreaterThanOrEqual(1);
      expect(mock.received).toHaveLength(2);
    } finally {
      await new Promise<void>((resolve) => mock.server.close(() => resolve()));
    }
  });

  test("로컬 PC 봇 보고·원격 큐 전달·기기 claim/report 흐름", async () => {
    const devA = (await t.post("/api/v1/devices/register", { name: "Workstation-1", platform: "win32" }).expect(200)).body.device.id as string;
    const devB = (await t.post("/api/v1/devices/register", { name: "Workstation-2", platform: "win32" }).expect(200)).body.device.id as string;
    await t.post("/api/v1/blueprints", { upserts: [sampleBp("n_missing")], deletes: [] }).expect(200);

    await t.post("/api/v1/bots/report", {
      deviceId: devA,
      deviceName: "Workstation-1",
      adapterId: "orca",
      targets: [{
        id: "orca:bot-dev",
        adapterId: "orca",
        providerTargetId: "bot-dev",
        name: "dev-bot",
        agent: "codex",
        description: "코드 담당",
        status: "online",
        deviceId: devA,
        deviceName: "Workstation-1",
        capabilities: ["discover", "chats", "link_delivery", "inline_delivery", "reply"],
        defaultDeliveryStyle: "hybrid",
      }],
    }).set("X-Relay-Device", devA).expect(200);

    const bots = (await t.get("/api/v1/bots").expect(200)).body;
    expect(bots.items.some((b: { id: string; deviceName?: string }) => b.id === "orca:bot-dev" && b.deviceName === "Workstation-1")).toBe(true);

    // Orca 봇 전달은 원격 서버에서 'requested' 상태로 큐에 들어간다.
    const queued = (await t.post("/api/v1/blueprints/remote-plan/deliver", {
      target: { adapterId: "orca", targetId: "orca:bot-dev", deviceId: devA, label: "dev-bot" },
      subject: "원격 작업 요청",
    }).expect(200)).body;
    expect(queued.delivery.state).toBe("requested");

    // 다른 기기의 claim은 403으로 막힌다.
    await t.post(`/api/v1/deliveries/${queued.delivery.id}/claim`, { deviceId: devB }).set("X-Relay-Device", devB).expect(403);

    // 소유 기기가 claim → report하면 sent 상태가 된다.
    const claimed = (await t.post(`/api/v1/deliveries/${queued.delivery.id}/claim`, { deviceId: devA }).set("X-Relay-Device", devA).expect(200)).body;
    expect(claimed.delivery.state).toBe("claimed");

    const reported = (await t.post(`/api/v1/deliveries/${queued.delivery.id}/report`, {
      deviceId: devA,
      state: "sent",
      externalRef: { chatId: "chat-77", messageId: "msg-88" },
      summary: "Workstation-1 Orca 봇에 전달됨",
    }).set("X-Relay-Device", devA).expect(200)).body;
    expect(reported.delivery.state).toBe("sent");
    expect(reported.delivery.summary).toContain("Workstation-1");

    // 봇이 원격 Relay Inbox에 작업 결과 전문을 회신 → 수신함 적재 + 전달 상태 finished 동기화 + 읽음/삭제 검증
    const inboxCreated = (await t.post("/api/v1/inbox", {
      deliveryId: `relay:${queued.delivery.id}`,
      state: "finished",
      body: "## 원격 작업 완료\n\n- 테스트 모두 통과",
    }).set("X-Relay-Device", devA).expect(200)).body;
    expect(inboxCreated.item.senderName).toBe("dev-bot");
    expect(inboxCreated.item.blueprintId).toBe("bp_remote_1");
    expect(inboxCreated.delivery.state).toBe("finished");

    const inboxList = (await t.get("/api/v1/inbox").expect(200)).body;
    expect(inboxList.unreadCount).toBe(1);
    expect(inboxList.items[0].body).toContain("테스트 모두 통과");

    const one = (await t.get(`/api/v1/inbox/${inboxCreated.item.id}`).expect(200)).body;
    expect(one.item.id).toBe(inboxCreated.item.id);

    const readOut = (await t.post("/api/v1/inbox/read", { ids: [inboxCreated.item.id], read: true }).expect(200)).body;
    expect(readOut.unreadCount).toBe(0);

    const delOut = (await t.post(`/api/v1/inbox/${inboxCreated.item.id}/delete`, {}).expect(200)).body;
    expect(delOut.deleted).toBe(true);
  });
});
