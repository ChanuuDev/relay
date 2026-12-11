import { afterEach, beforeEach, expect, test } from "bun:test";
import { createDefaultGraph, type Blueprint, type BotDelivery, type BotListResponse } from "@relay/core";
import type { BotDeliveryReceipt, BotDeliveryRequest } from "../src/bots/types";
import type { Config } from "../src/config";
import { REMOTE_REFUSED, startBotDispatcher } from "../src/bots/dispatcher";
import { cleanup, temporary } from "./helpers";

// 원격 모드의 로컬 서버는 떠 있는 내내 이 PC의 봇을 보고하고, CLI(relay blueprint send)가 원격 서버에 남긴 전달 요청을 가져가 봇에 전한다.
let dir: string;
let server: ReturnType<typeof Bun.serve>;
let reports: number, pending: BotDelivery[], claimed: string[], reported: Array<{ id: string; body: Record<string, unknown> }>;
let stop: (() => void) | undefined;

const graph = createDefaultGraph();
for (const node of graph.nodes) if (node.type === "prompt") node.data = { ...node.data, text: "올해 날씨를 계절별로 정리한다" };
const blueprint: Blueprint = { id: "bp_weather-1", slug: "weather-plan", title: "날씨 정리", description: "", project: "loop-test", graph, schemaVersion: 1, createdAt: 1, updatedAt: 2 } as Blueprint;
const delivery = (id: string): BotDelivery => ({ id, blueprintId: blueprint.id, blueprintTitle: blueprint.title, compiledHash: "", deliveryStyle: "inline", adapterId: "orca", targetId: "orca:bot-1", targetName: "시험 봇",
  deviceId: "dev-test", subject: "날씨 정리", extraNote: "", options: {}, state: "requested", externalRef: null, summary: null, error: null, replies: [], createdAt: Date.now(), updatedAt: Date.now() });

beforeEach(() => {
  dir = temporary(); reports = 0; pending = []; claimed = []; reported = [];
  process.env.RELAY_ALLOW_HTTP = "1";
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url), route = url.pathname;
    const body = request.method === "POST" ? await request.json() as Record<string, unknown> : undefined;
    if (route === "/api/v1/bots/report") { reports++; return Response.json({ schemaVersion: 1, count: 1 }); }
    if (route === "/api/v1/deliveries") return Response.json({ schemaVersion: 1, items: url.searchParams.get("state") === "requested" ? pending.filter((item) => !claimed.includes(item.id)) : [] });
    const claim = /^\/api\/v1\/deliveries\/([^/]+)\/claim$/.exec(route);
    if (claim) { claimed.push(decodeURIComponent(claim[1]!)); return Response.json({ schemaVersion: 1 }); }
    const report = /^\/api\/v1\/deliveries\/([^/]+)\/report$/.exec(route);
    if (report) { reported.push({ id: decodeURIComponent(report[1]!), body: body! }); return Response.json({ schemaVersion: 1 }); }
    // 실제 서버처럼 설계도를 item에 담아 준다.
    if (route === `/api/v1/blueprints/${blueprint.id}`) return Response.json({ schemaVersion: 1, item: blueprint, shortId: "bp_weather" });
    if (route === "/api/v1/notes") return Response.json({ schemaVersion: 1, revision: 1, items: [] });
    if (route === "/api/v1/sessions") return Response.json({ schemaVersion: 1, items: [], total: 0 });
    return Response.json({ error: { code: "NOT_FOUND", message: route } }, { status: 404 });
  } });
});
afterEach(() => { stop?.(); stop = undefined; server.stop(true); cleanup(dir); });

test("디스패처는 요청 시간 제한이 지난 뒤에도 봇을 보고하고, 대기 중인 전달을 가져가 설계도를 조립해 봇에 전한다", async () => {
  const config = { dataDirectory: dir, databasePath: "", webHost: "127.0.0.1", webPort: 0, retentionDays: 30, mode: "remote",
    remote: { url: `http://127.0.0.1:${server.port}`, token: "test-token", deviceId: "dev-test", deviceName: "시험 PC" } } as Config;
  const delivered: BotDeliveryRequest[] = [];
  const registry = {
    list: async (): Promise<BotListResponse> => ({ schemaVersion: 1, adapters: [{ id: "orca", label: "Orca 봇", ok: true, count: 1 }], items: [{ id: "orca:bot-1", adapterId: "orca", name: "시험 봇", status: "online" }] } as unknown as BotListResponse),
    deliver: async (request: BotDeliveryRequest): Promise<BotDeliveryReceipt> => { delivered.push(request); return { state: "sent", externalRef: { chatId: "chat-1" }, summary: "전달함" }; },
    checkDelivery: async () => null,
  };
  const dispatcher = startBotDispatcher(config, registry, { requestMs: 400, pollMs: 100 });
  stop = () => dispatcher.stop();
  await Bun.sleep(150);
  expect(reports).toBe(1);

  // 요청 하나의 시간 제한(400ms)보다 한참 뒤에 생긴 전달 요청도 가져간다.
  await Bun.sleep(700);
  pending.push(delivery("dlv_after-deadline"));
  for (let waited = 0; waited < 3000 && !reported.length; waited += 50) await Bun.sleep(50);

  expect(claimed).toEqual(["dlv_after-deadline"]);
  expect(delivered).toHaveLength(1);
  expect(delivered[0]).toMatchObject({ deliveryId: "dlv_after-deadline", blueprintId: blueprint.id, subject: "날씨 정리", target: { adapterId: "orca", targetId: "orca:bot-1", deviceId: "dev-test" } });
  expect(delivered[0]!.compiled.markdown).toContain("올해 날씨를 계절별로 정리한다");
  expect(delivered[0]!.compiled.markdown).toContain("relay blueprint weather-plan");
  // 새 설계도의 기본 작업 절차(plan)가 전달문에 실린다.
  expect(delivered[0]!.compiled.workflowText).toContain("relay loop start --blueprint weather-plan");
  expect(reported).toEqual([{ id: "dlv_after-deadline", body: { deviceId: "dev-test", state: "sent", externalRef: { chatId: "chat-1" }, summary: "전달함" } }]);
});

const remoteConfig = (bots?: Config["bots"]) => ({ dataDirectory: dir, databasePath: "", webHost: "127.0.0.1", webPort: 0, retentionDays: 30, mode: "remote",
  remote: { url: `http://127.0.0.1:${server.port}`, token: "test-token", deviceId: "dev-test", deviceName: "시험 PC" }, ...(bots ? { bots } : {}) }) as Config;
const quietRegistry = (delivered: BotDeliveryRequest[]) => ({
  list: async (): Promise<BotListResponse> => ({ schemaVersion: 1, adapters: [], items: [], profiles: [], refreshedAt: 0 }),
  deliver: async (request: BotDeliveryRequest): Promise<BotDeliveryReceipt> => { delivered.push(request); return { state: "sent", externalRef: {} }; },
  checkDelivery: async () => null,
});
const native = (id: string): BotDelivery => ({ ...delivery(id), adapterId: "native", targetId: "native:bot_1" });
async function until(done: () => boolean) { for (let waited = 0; waited < 3000 && !done(); waited += 25) await Bun.sleep(25); }

test("기본 설정에서 Relay 봇은 다른 기기의 전달을 받지 않고, 잠시 뒤 까닭을 적어 거절한다. Orca 봇은 그대로 받는다", async () => {
  const delivered: BotDeliveryRequest[] = [];
  const dispatcher = startBotDispatcher(remoteConfig(), quietRegistry(delivered), { pollMs: 50, refuseMs: 400 });
  stop = () => dispatcher.stop();
  pending.push(native("dlv_native"), delivery("dlv_orca"));
  await until(() => reported.length >= 1);
  // Orca 봇의 전달은 바로 나가고, Relay 봇의 요청은 이 PC의 화면이 가져갈 틈을 두고 기다린다.
  expect(claimed).toEqual(["dlv_orca"]);
  expect(delivered.map((item) => item.target.adapterId)).toEqual(["orca"]);
  await until(() => reported.length >= 2);
  expect(delivered).toHaveLength(1);
  expect(reported[1]).toEqual({ id: "dlv_native", body: { deviceId: "dev-test", state: "failed", error: REMOTE_REFUSED } });
});

test("bots.native.acceptRemote를 켜면 Relay 봇도 받고, bots.orca.acceptRemote를 끄면 Orca 봇만 받지 않는다", async () => {
  const delivered: BotDeliveryRequest[] = [];
  const dispatcher = startBotDispatcher(remoteConfig({ native: { acceptRemote: true }, orca: { acceptRemote: false } }), quietRegistry(delivered), { pollMs: 50, refuseMs: 50 });
  stop = () => dispatcher.stop();
  pending.push(delivery("dlv_orca"), native("dlv_native"));
  await until(() => reported.length >= 1);
  await Bun.sleep(250);
  expect(claimed).toEqual(["dlv_native"]);
  expect(delivered.map((item) => item.deliveryId)).toEqual(["dlv_native"]);
  expect(reported.map((item) => item.body.state)).toEqual(["sent"]);
});

test("봇이 바뀌었다고 알리면 다음 주기를 기다리지 않고 봇 목록을 보고한다", async () => {
  const registry = { ...quietRegistry([]), list: async (): Promise<BotListResponse> => ({ schemaVersion: 1, adapters: [{ id: "native", label: "Relay 봇", ok: true, count: 0 }], items: [], profiles: [], refreshedAt: 0 }) };
  const dispatcher = startBotDispatcher(remoteConfig(), registry, { pollMs: 60_000 });
  stop = () => dispatcher.stop();
  await until(() => reports === 1);
  dispatcher.report();
  await until(() => reports === 2);
  expect(reports).toBe(2);
});
