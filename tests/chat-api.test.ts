import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { CHAT_FIRST_NOTE, chatUploadIdOf, type ChatDetailResponse, type ChatListResponse, type ChatUploadResponse } from "@relay/core";
import { BotRegistry } from "../src/bots/registry";
import type { BotAdapter, BotChatReceipt, BotChatSendRequest, BotChatSyncRequest, BotChatUpdate } from "../src/bots/types";
import { ChatService } from "../src/chat/chat.service";
import { ChatStore } from "../src/chat/chat.store";
import { handler } from "../src/web/server";
import { fixture } from "./helpers";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const quiet = { tools: 0, notes: [], errors: [] };

/** 시키는 대로 답하는 가짜 봇. 받은 요청을 적어 두고, 보내기·확인 결과를 차례로 내준다. */
function fakeBot(options: { sync?: boolean } = {}) {
  const sent: BotChatSendRequest[] = [];
  const synced: BotChatSyncRequest[] = [];
  const receipts: Array<BotChatReceipt | Promise<BotChatReceipt>> = [];
  const updates: Array<BotChatUpdate | null> = [];
  const adapter: BotAdapter = {
    id: "fake", label: "가짜 봇",
    health: async () => ({ ok: true }),
    discover: async () => [{ id: "fake:1", adapterId: "fake", providerTargetId: "1", name: "도우미", agent: "claude", status: "online", deviceId: "local", capabilities: [], defaultDeliveryStyle: "hybrid" }],
    deliver: async () => ({ state: "sent" }),
    chatSend: async (request) => { sent.push(request); return receipts.shift() ?? { state: "working", externalRef: { chatId: "c1", turn: sent.length } }; },
    ...(options.sync === false ? {} : { chatSync: async (request: BotChatSyncRequest) => { synced.push(request); return updates.shift() ?? null; } }),
    chatOpen: async (request) => (request.externalRef?.chatId ? { ok: true } : { ok: false, error: "채팅이 없습니다." }),
  };
  return { adapter, sent, synced, receipts, updates };
}

describe("채팅 API", () => {
  let f: ReturnType<typeof fixture>;
  let bot: ReturnType<typeof fakeBot>;
  let service: ChatService;
  let clock: number;
  let call: (method: string, pathname: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>;
  const uploads = () => path.join(f.config.dataDirectory, "chat-uploads");
  const make = (adapter: BotAdapter) => new ChatService(new ChatStore(f.db), new BotRegistry([adapter]), uploads(), () => clock);
  const wire = (target: ChatService, config = f.config) => {
    const handle = handler(f.service, config, { chat: target });
    const host = `127.0.0.1:${f.config.webPort}`;
    const origin = `http://${host}`;
    return (method: string, pathname: string, body?: unknown, headers: Record<string, string> = {}) => Promise.resolve(handle(new Request(`${origin}${pathname}`, {
      method,
      headers: { Host: host, Origin: origin, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })));
  };
  /** 답 확인 간격(1초)을 넘겨 다시 묻는다. */
  const sync = async (id: string) => { clock += 1_500; return await (await call("GET", `/api/v1/chats/${id}?sync=1`)).json() as ChatDetailResponse; };
  const start = async (text = "배포 절차를 정리해 주세요", attachments: unknown[] = []) => {
    const response = await call("POST", "/api/v1/chats", { target: { adapterId: "fake", targetId: "fake:1" }, text, attachments });
    expect(response.status).toBe(201);
    const detail = await response.json() as ChatDetailResponse;
    await service.settled();
    return detail;
  };

  beforeEach(() => {
    f = fixture();
    bot = fakeBot();
    clock = 1_000_000;
    service = make(bot.adapter);
    call = wire(service);
  });
  afterEach(async () => { await service.settled(); f.close(); });

  test("채팅할 수 있는 봇 목록을 돌려준다", async () => {
    const response = await call("GET", "/api/v1/chats/bots");
    expect(response.status).toBe(200);
    const body = await response.json() as { items: unknown[]; adapters: Array<{ id: string }> };
    expect(body.items).toEqual([{ id: "fake:1", adapterId: "fake", name: "도우미", agent: "claude", status: "online" }]);
    expect(body.adapters.map((adapter) => adapter.id)).toEqual(["fake"]);
    expect((await call("GET", "/api/v1/chats/bots?refresh=1")).status).toBe(200);
    expect((await call("GET", "/api/v1/chats/bots?x=1")).status).toBe(400);
  });

  test("새 채팅: 말을 저장하고 곧바로 답하며, 봇에게는 머리말과 첨부 목록을 붙여 보낸다", async () => {
    const created = await start("배포 절차를 정리해 주세요\n표로 부탁합니다", [{ kind: "note", name: "배포 메모", id: "a1b2c3d4" }, { kind: "file", name: "deploy.sh", path: "C:\\work\\deploy.sh" }]);
    expect(created.thread).toMatchObject({ adapterId: "fake", targetId: "fake:1", targetName: "도우미", agent: "claude", title: "배포 절차를 정리해 주세요", state: "working", messageCount: 2 });
    expect(created.messages.map((message) => [message.role, message.state, message.text])).toEqual([
      ["user", "done", "배포 절차를 정리해 주세요\n표로 부탁합니다"],
      ["assistant", "working", ""],
    ]);
    expect(created.messages[0]!.attachments).toHaveLength(2);

    expect(bot.sent).toHaveLength(1);
    const request = bot.sent[0]!;
    expect(request).toMatchObject({ threadId: created.thread.id, messageId: created.messages[0]!.id, target: { targetId: "fake:1", label: "도우미" }, title: "배포 절차를 정리해 주세요", externalRef: null, history: [] });
    expect(request.text.startsWith(CHAT_FIRST_NOTE)).toBe(true);
    expect(request.text).toContain("배포 절차를 정리해 주세요\n표로 부탁합니다");
    expect(request.text).toContain("[첨부 — Relay Chat]\n- Relay 메모 「배포 메모」 · 메모 ID: a1b2c3d4");
    expect(request.text).toContain("- 파일: C:\\work\\deploy.sh");

    // 보낸 뒤에는 봇 쪽 채팅을 가리키는 값이 남고, 보내는 중 표시는 사라진다.
    const sentState = await (await call("GET", `/api/v1/chats/${created.thread.id}`)).json() as ChatDetailResponse;
    expect(sentState.thread.externalRef).toEqual({ chatId: "c1", turn: 1 });
  });

  test("새 채팅은 다른 봇 어댑터가 느려도 기다리지 않는다", async () => {
    // 다른 앱(Orca)을 찾느라 멈춘 어댑터가 있어도, 고른 봇의 어댑터에만 묻고 시작한다.
    const stuck: BotAdapter = { id: "stuck", label: "느린 봇", health: () => new Promise(() => {}), discover: async () => [], deliver: async () => ({ state: "sent" }), chatSend: async () => ({ state: "working" }) };
    const registry = new BotRegistry([stuck, bot.adapter]);
    void registry.list();
    const slow = new ChatService(new ChatStore(f.db), registry, uploads(), () => clock);
    const created = await slow.start({ target: { adapterId: "fake", targetId: "fake:1" }, text: "들리나요", attachments: [] });
    await slow.settled();
    expect(created.thread).toMatchObject({ adapterId: "fake", state: "working" });
    expect(bot.sent).toHaveLength(1);
    await expect(slow.start({ target: { adapterId: "fake", targetId: "fake:없음" }, text: "들리나요", attachments: [] })).rejects.toThrow("채팅할 봇을 찾을 수 없습니다");
    await expect(slow.start({ target: { adapterId: "없음", targetId: "fake:1" }, text: "들리나요", attachments: [] })).rejects.toThrow("채팅할 봇을 찾을 수 없습니다");
  });

  test("화면이 물을 때 답을 확인한다: 진행 과정 → 끝난 답, 바뀌지 않았으면 304", async () => {
    const created = await start();
    const id = created.thread.id;
    bot.updates.push({ state: "working", text: "", activity: { tools: 2, lastTool: "Bash", notes: ["살펴보는 중입니다."], errors: [] } });
    const working = await sync(id);
    expect(working.thread.state).toBe("working");
    expect(working.messages[1]).toMatchObject({ state: "working", text: "", activity: { tools: 2, lastTool: "Bash", notes: ["살펴보는 중입니다."] } });
    expect(bot.synced[0]).toEqual({ threadId: id, targetName: "도우미", externalRef: { chatId: "c1", turn: 1 } });

    // 간격 안에 다시 물으면 봇에게 묻지 않는다.
    await call("GET", `/api/v1/chats/${id}?sync=1`);
    expect(bot.synced).toHaveLength(1);

    bot.updates.push({ state: "done", text: "| 단계 | 명령 |\n|---|---|\n| 1 | build |", activity: { tools: 3, lastTool: "Read", notes: ["살펴보는 중입니다."], errors: [] }, externalRef: { chatId: "c1", turn: 1, seen: true } });
    const done = await sync(id);
    expect(done.thread).toMatchObject({ state: "idle", error: null, preview: "| 단계 | 명령 | |---|---| | 1 | build |", externalRef: { chatId: "c1", turn: 1, seen: true } });
    expect(done.messages[1]).toMatchObject({ role: "assistant", state: "done", text: "| 단계 | 명령 |\n|---|---|\n| 1 | build |", activity: { tools: 3 } });

    const again = await call("GET", `/api/v1/chats/${id}?sync=1`, undefined, { "If-None-Match": `"${done.revision}"` });
    expect(again.status).toBe(304);
    expect(bot.synced).toHaveLength(2); // 끝난 채팅은 더 묻지 않는다.

    const list = await call("GET", "/api/v1/chats");
    expect(list.headers.get("etag")).toBe(`"${done.revision}"`);
    const items = (await list.json() as ChatListResponse).items;
    expect(items.map((thread) => [thread.id, thread.state])).toEqual([[id, "idle"]]);
    expect((await call("GET", "/api/v1/chats", undefined, { "If-None-Match": `"${done.revision}"` })).status).toBe(304);
  });

  test("목록을 sync로 물으면 답을 기다리는 채팅을 모두 확인한다", async () => {
    const created = await start();
    bot.updates.push({ state: "done", text: "끝났습니다.", activity: quiet });
    clock += 1_500;
    const list = await (await call("GET", "/api/v1/chats?sync=1")).json() as ChatListResponse;
    expect(list.items[0]).toMatchObject({ id: created.thread.id, state: "idle", preview: "끝났습니다." });
  });

  test("이어 말하기: 앞선 대화와 봇 쪽 채팅 값을 함께 넘기고, 답하는 중에는 받지 않는다", async () => {
    const created = await start("첫 말", [{ kind: "note", name: "메모", id: "n1" }]);
    const id = created.thread.id;
    expect((await call("POST", `/api/v1/chats/${id}/messages`, { text: "끼어들기" })).status).toBe(409);

    bot.updates.push({ state: "done", text: "첫 답", activity: quiet });
    await sync(id);
    const response = await call("POST", `/api/v1/chats/${id}/messages`, { text: "두 번째 말" });
    expect(response.status).toBe(201);
    const next = await response.json() as ChatDetailResponse;
    expect(next.messages.map((message) => [message.role, message.state])).toEqual([["user", "done"], ["assistant", "done"], ["user", "done"], ["assistant", "working"]]);
    await service.settled();

    const request = bot.sent[1]!;
    expect(request.text).toBe("두 번째 말");
    expect(request.externalRef).toEqual({ chatId: "c1", turn: 1 });
    expect(request.history).toEqual([
      { role: "user", text: "첫 말\n\n[첨부 — Relay Chat]\n- Relay 메모 「메모」 · 메모 ID: n1 (`relay memo --find n1`로 읽습니다. /relay-memo 스킬)" },
      { role: "assistant", text: "첫 답" },
    ]);
    expect(typeof request.spill).toBe("function");
    const spilled = request.spill!("긴 글 전문");
    expect(spilled.startsWith(path.join(uploads(), "messages", id))).toBe(true);
    expect(readFileSync(spilled, "utf8")).toBe("긴 글 전문");
  });

  test("보내자마자 답하는 봇(Webhook)은 확인 없이 답이 채워진다", async () => {
    bot.receipts.push({ state: "done", reply: "**바로** 답합니다.", externalRef: { profileId: "p1" } });
    const created = await start();
    const detail = await (await call("GET", `/api/v1/chats/${created.thread.id}`)).json() as ChatDetailResponse;
    expect(detail.thread).toMatchObject({ state: "idle", externalRef: { profileId: "p1" } });
    expect(detail.messages[1]).toMatchObject({ state: "done", text: "**바로** 답합니다." });
    expect(bot.synced).toHaveLength(0);
  });

  test("보내기에 실패하면 실패로 남고, 다시 보내면 같은 말을 다시 보낸다", async () => {
    bot.receipts.push({ state: "failed", error: "Orca CLI를 찾을 수 없습니다." });
    const created = await start("안녕하세요");
    const id = created.thread.id;
    const failed = await (await call("GET", `/api/v1/chats/${id}?sync=1`)).json() as ChatDetailResponse;
    expect(failed.thread).toMatchObject({ state: "failed", error: "Orca CLI를 찾을 수 없습니다.", externalRef: null });
    expect(failed.messages[1]).toMatchObject({ state: "failed", error: "Orca CLI를 찾을 수 없습니다." });
    expect(bot.synced).toHaveLength(0);

    const retried = await call("POST", `/api/v1/chats/${id}/retry`, {});
    expect(retried.status).toBe(200);
    const body = await retried.json() as ChatDetailResponse;
    expect(body.thread.state).toBe("working");
    expect(body.messages).toHaveLength(2);
    expect(body.messages[1]).toMatchObject({ state: "working", error: null, text: "" });
    await service.settled();
    expect(bot.sent).toHaveLength(2);
    expect(bot.sent[1]!.text).toBe(bot.sent[0]!.text); // 첫 말이므로 머리말도 다시 붙는다.
    expect(bot.sent[1]!.messageId).toBe(created.messages[0]!.id);

    bot.updates.push({ state: "failed", text: "하다 만 답", activity: { tools: 1, lastTool: "Bash", notes: [], errors: ["권한이 없습니다."] }, error: "봇이 답을 끝내지 못했습니다 (error). 권한이 없습니다." });
    const broken = await sync(id);
    expect(broken.thread.state).toBe("failed");
    expect(broken.messages[1]).toMatchObject({ state: "failed", text: "하다 만 답", error: "봇이 답을 끝내지 못했습니다 (error). 권한이 없습니다." });

    // 실패한 말이 없으면 다시 보낼 수 없다.
    await call("POST", `/api/v1/chats/${id}/retry`, {});
    await service.settled();
    bot.updates.push({ state: "done", text: "됐습니다.", activity: quiet });
    await sync(id);
    expect((await call("POST", `/api/v1/chats/${id}/retry`, {})).status).toBe(400);
  });

  test("기다리기를 그만두면 그 답은 실패로 남고 새 말을 보낼 수 있다", async () => {
    const created = await start();
    const id = created.thread.id;
    const stopped = await (await call("POST", `/api/v1/chats/${id}/stop`, {})).json() as ChatDetailResponse;
    expect(stopped.thread.state).toBe("idle");
    expect(stopped.messages[1]!.state).toBe("failed");
    expect(stopped.messages[1]!.error).toContain("기다리기를 그만두었습니다");
    // 마지막 답을 멈춘 채팅이라고 알리고, 이어 말하면 사라진다.
    const marked = async () => ((await (await call("GET", "/api/v1/chats")).json()) as ChatListResponse).items.find((item) => item.id === id)!.stopped;
    expect([stopped.thread.stopped, await marked()]).toEqual([true, true]);
    // 늦게 온 답은 쓰지 않는다.
    bot.updates.push({ state: "done", text: "늦은 답", activity: quiet });
    expect((await sync(id)).messages[1]!.text).toBe("");
    expect((await call("POST", `/api/v1/chats/${id}/messages`, { text: "다시 물어볼게요" })).status).toBe(201);
    expect(await marked()).toBeUndefined();
    await service.settled();
    expect(bot.sent[1]!.externalRef).toEqual({ chatId: "c1", turn: 1 });
  });

  test("보내는 중에 서버가 꺼졌던 말과 답을 받아 올 수 없는 봇은 실패로 알린다", async () => {
    let release!: (receipt: BotChatReceipt) => void;
    bot.receipts.push(new Promise<BotChatReceipt>((resolve) => { release = resolve; }));
    const response = await call("POST", "/api/v1/chats", { target: { adapterId: "fake", targetId: "fake:1" }, text: "닿았을까" });
    const id = (await response.json() as ChatDetailResponse).thread.id;
    // 보내는 중에는 답을 확인하지 않는다.
    expect((await sync(id)).thread.state).toBe("working");
    expect(bot.synced).toHaveLength(0);

    // 같은 저장소로 새 서비스를 띄운다(서버가 다시 시작된 것과 같다).
    const restarted = make(bot.adapter);
    const again = wire(restarted);
    clock += 1_500;
    const interrupted = await (await again("GET", `/api/v1/chats/${id}?sync=1`)).json() as ChatDetailResponse;
    expect(interrupted.thread.state).toBe("failed");
    expect(interrupted.thread.error).toContain("다시 시작되어");
    expect(interrupted.thread.externalRef).toBeNull();
    release({ state: "working", externalRef: { chatId: "late" } });
    await service.settled();

    // 답을 확인하는 통로가 없는 봇인데 기다리는 답이 남아 있으면 실패로 돌린다.
    const mute = fakeBot({ sync: false });
    mute.receipts.push({ state: "working", externalRef: { chatId: "m1" } });
    const muted = make(mute.adapter);
    const viaMute = wire(muted);
    const created = await (await viaMute("POST", "/api/v1/chats", { target: { adapterId: "fake", targetId: "fake:1" }, text: "들리나요" })).json() as ChatDetailResponse;
    await muted.settled();
    const unreachable = await (await viaMute("GET", `/api/v1/chats/${created.thread.id}?sync=1`)).json() as ChatDetailResponse;
    expect(unreachable.thread.state).toBe("failed");
    expect(unreachable.messages[1]!.error).toContain("답을 받아 올 수 없습니다");
  });

  test("추론 강도: 새 채팅에 정해 보내고, 바꾸면 다음 말부터 쓰며, 비우면 다시 봇 설정을 따른다", async () => {
    const response = await call("POST", "/api/v1/chats", { target: { adapterId: "fake", targetId: "fake:1" }, text: "안녕", effort: "high" });
    expect(response.status).toBe(201);
    const created = await response.json() as ChatDetailResponse;
    const id = created.thread.id;
    await service.settled();
    expect(created.thread.effort).toBe("high");
    expect(bot.sent[0]!.effort).toBe("high");

    const say = async (text: string) => {
      bot.updates.push({ state: "done", text: "네.", activity: quiet });
      await sync(id);
      await call("POST", `/api/v1/chats/${id}/messages`, { text });
      await service.settled();
      return bot.sent.at(-1)!;
    };
    const changed = await call("POST", `/api/v1/chats/${id}/effort`, { effort: "low" });
    expect((await changed.json() as ChatDetailResponse).thread.effort).toBe("low");
    expect((await say("이어서")).effort).toBe("low");
    expect((await (await call("GET", "/api/v1/chats")).json() as ChatListResponse).items[0]!.effort).toBe("low");
    const cleared = await (await call("POST", `/api/v1/chats/${id}/effort`, { effort: null })).json() as ChatDetailResponse;
    expect(cleared.thread).not.toHaveProperty("effort");
    expect(await say("또")).not.toHaveProperty("effort");

    for (const body of [{ effort: "extreme" }, { effort: "low", model: "x" }, []]) expect((await call("POST", `/api/v1/chats/${id}/effort`, body)).status).toBe(400);
    expect((await call("POST", "/api/v1/chats", { target: { adapterId: "fake", targetId: "fake:1" }, text: "안녕", effort: "extreme" })).status).toBe(400);
    expect((await call("POST", "/api/v1/chats/cht_없음/effort", { effort: "low" })).status).toBe(404);
    expect((await call("GET", `/api/v1/chats/${id}/effort`)).status).toBe(405);
  });

  test("모델: 새 채팅에 정해 보내고, 바꾸면 다음 말부터 쓰며, 추론 강도와 따로 남는다", async () => {
    const target = { adapterId: "fake", targetId: "fake:1" };
    const created = await (await call("POST", "/api/v1/chats", { target, text: "안녕", model: "opus", effort: "high" })).json() as ChatDetailResponse;
    const id = created.thread.id;
    await service.settled();
    expect(created.thread).toMatchObject({ model: "opus", effort: "high" });
    expect(bot.sent[0]).toMatchObject({ model: "opus", effort: "high" });

    const changed = await (await call("POST", `/api/v1/chats/${id}/model`, { model: "claude-sonnet-5-5[1m]" })).json() as ChatDetailResponse;
    expect(changed.thread).toMatchObject({ model: "claude-sonnet-5-5[1m]", effort: "high" });
    bot.updates.push({ state: "done", text: "네.", activity: quiet });
    await sync(id);
    await call("POST", `/api/v1/chats/${id}/messages`, { text: "이어서" });
    await service.settled();
    expect(bot.sent[1]).toMatchObject({ model: "claude-sonnet-5-5[1m]", effort: "high" });

    const cleared = await (await call("POST", `/api/v1/chats/${id}/model`, { model: null })).json() as ChatDetailResponse;
    expect(cleared.thread).not.toHaveProperty("model");
    expect(cleared.thread.effort).toBe("high");
    expect((await (await call("GET", "/api/v1/chats")).json() as ChatListResponse).items[0]).not.toHaveProperty("model");

    // 모델 이름은 명령 인자로 가므로 정한 글자만 받는다.
    for (const body of [{ model: "--dangerous" }, { model: "a b" }, { model: "x\"y" }, { model: 3 }, { model: "opus", effort: "low" }]) expect((await call("POST", `/api/v1/chats/${id}/model`, body)).status).toBe(400);
    expect((await call("POST", "/api/v1/chats", { target, text: "안녕", model: "$(x)" })).status).toBe(400);
    expect((await call("POST", "/api/v1/chats/cht_없음/model", { model: "opus" })).status).toBe(404);
    expect((await call("GET", `/api/v1/chats/${id}/model`)).status).toBe(405);
  });

  test("이름 바꾸기 · 봇 앱에서 열기 · 지우기", async () => {
    const created = await start();
    const id = created.thread.id;
    const renamed = await (await call("POST", `/api/v1/chats/${id}/rename`, { title: "  배포 절차  " })).json() as ChatDetailResponse;
    expect(renamed.thread.title).toBe("배포 절차");
    expect((await call("POST", `/api/v1/chats/${id}/rename`, { title: "" })).status).toBe(400);
    expect(await (await call("POST", `/api/v1/chats/${id}/open`, {})).json()).toEqual({ schemaVersion: 1, ok: true });

    const removed = await call("POST", `/api/v1/chats/${id}/delete`, {});
    expect(await removed.json()).toMatchObject({ schemaVersion: 1, deleted: true });
    expect((await call("GET", `/api/v1/chats/${id}`)).status).toBe(404);
    expect((await (await call("GET", "/api/v1/chats")).json() as ChatListResponse).items).toEqual([]);
  });

  test("붙여 넣은 그림과 파일을 이 PC에 저장하고, 채팅을 지우면 그 채팅만 쓰던 파일을 치운다", async () => {
    const uploaded = await call("POST", "/api/v1/chats/uploads", { name: "화면 캡처", type: "image/png", data: PNG.toString("base64") });
    expect(uploaded.status).toBe(201);
    const image = await uploaded.json() as ChatUploadResponse;
    expect(image).toMatchObject({ schemaVersion: 1, name: "화면 캡처", size: PNG.length, type: "image/png", image: true });
    expect(image.id).toMatch(/^[0-9a-f]{32}$/);
    expect(image.path).toBe(path.join(uploads(), image.id.slice(0, 2), `${image.id}-화면 캡처.png`));
    expect(chatUploadIdOf(image.path)).toBe(image.id);
    expect(readFileSync(image.path).equals(PNG)).toBe(true);

    const shown = await call("GET", `/api/v1/chats/uploads/${image.id}`);
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/png");
    expect(shown.headers.get("content-disposition")).toBeNull();
    expect(Buffer.from(await shown.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await call("GET", `/api/v1/chats/uploads/${image.id}`, undefined, { "If-None-Match": `"${image.id}"` })).status).toBe(304);

    // 그림이라고 했어도 서명이 그림이 아니면 그림으로 보이지 않고 내려받기로만 준다.
    const text = await (await call("POST", "/api/v1/chats/uploads", { name: "..\\로그:1.txt", type: "image/png", data: Buffer.from("<script>alert(1)</script>").toString("base64") })).json() as ChatUploadResponse;
    expect(text).toMatchObject({ type: "application/octet-stream", image: false, name: "..\\로그:1.txt" });
    expect(path.basename(text.path)).toBe(`${text.id}-_로그_1.txt`);
    const download = await call("GET", `/api/v1/chats/uploads/${text.id}`);
    expect(download.headers.get("content-type")).toBe("application/octet-stream");
    expect(download.headers.get("content-disposition")).toBe("attachment");
    expect(download.headers.get("content-security-policy")).toContain("sandbox");

    expect((await call("POST", "/api/v1/chats/uploads", { name: "빈 것", data: "" })).status).toBe(400);
    expect((await call("GET", `/api/v1/chats/uploads/${"0".repeat(32)}`)).status).toBe(404);

    // 두 채팅이 같은 그림을 쓰면, 한 채팅을 지워도 그림은 남는다.
    const attachment = { kind: "image", name: "화면 캡처", path: image.path, size: image.size, type: image.type };
    const first = await start("그림 봐 주세요", [attachment]);
    bot.updates.push({ state: "done", text: "봤습니다.", activity: quiet });
    await sync(first.thread.id);
    const second = await start("같은 그림입니다", [attachment]);
    expect(bot.sent[0]!.text).toContain(`- 그림: ${image.path} (붙여 넣은 그림입니다. 파일을 직접 열어 봅니다)`);
    await call("POST", `/api/v1/chats/${first.thread.id}/delete`, {});
    expect(existsSync(image.path)).toBe(true);
    await call("POST", `/api/v1/chats/${second.thread.id}/delete`, {});
    expect(existsSync(image.path)).toBe(false);
    // 올린 파일이 아닌 이 PC의 파일은 지우지 않는다(위 text 파일은 어느 채팅에도 붙지 않았으니 그대로다).
    expect(existsSync(text.path)).toBe(true);
  });

  test("다른 채팅을 붙이면 그때의 대화를 기록 파일로 내보내 경로를 봇에게 전하고, 채팅을 지우면 그 파일도 치운다", async () => {
    const source = await start("배포 절차를 정리해 주세요");
    bot.updates.push({ state: "done", text: "1. build\n2. push", activity: quiet });
    await sync(source.thread.id);

    const created = await start("앞선 대화를 이어서 롤백 절차도 정리해 주세요", [
      { kind: "chat", name: "배포 절차를 정리해 주세요", id: source.thread.id, path: "C:\\somewhere\\else.md" },
      { kind: "blueprint", name: "배포 설계도", id: "bp_3f9a1c" },
      { kind: "session", name: "배포 세션", id: "ses-77", provider: "anthropic" },
    ]);
    const attached = created.messages[0]!.attachments;
    expect(attached.map((item) => item.kind)).toEqual(["chat", "blueprint", "session"]);
    const record = attached[0]!;
    // 화면이 보낸 경로는 쓰지 않고, 보내는 채팅의 폴더에 새로 내보낸 파일을 가리킨다.
    expect(record.path!.startsWith(path.join(uploads(), "messages", created.thread.id))).toBe(true);
    expect(record.type).toBe("text/markdown");
    const text = readFileSync(record.path!, "utf8");
    expect(record.size).toBe(Buffer.byteLength(text, "utf8"));
    expect(text).toContain("# 채팅 기록: 배포 절차를 정리해 주세요");
    expect(text).toContain(`- 채팅 ID: ${source.thread.id}`);
    expect(text).toMatch(/## 사용자 · [\d-]+ [\d:]+\n\n배포 절차를 정리해 주세요\n\n## 도우미 · [\d-]+ [\d:]+\n\n1\. build\n2\. push\n$/);

    const request = bot.sent[1]!;
    expect(request.text).toContain(`- 다른 채팅 「배포 절차를 정리해 주세요」의 대화 기록: ${record.path} (Relay Chat에서 나눈 다른 대화입니다. 파일을 직접 열어 봅니다)`);
    expect(request.text).toContain("- Relay 블루프린트 「배포 설계도」 · Blueprint ID: bp_3f9a1c (`relay blueprint bp_3f9a1c`로 설계도를 읽습니다. /relay-blueprint 스킬)");
    expect(request.text).toContain("- Relay 세션 「배포 세션」 · Session ID: ses-77 (`relay show ses-77 --provider anthropic --history`로 요약과 이력을 읽습니다. /relay-session 스킬)");

    // 자기 자신과 없는 채팅은 붙일 수 없다. 거절한 말은 저장하지 않는다.
    bot.updates.push({ state: "done", text: "정리했습니다.", activity: quiet });
    await sync(created.thread.id);
    const self = await call("POST", `/api/v1/chats/${created.thread.id}/messages`, { text: "이것도", attachments: [{ kind: "chat", name: "나", id: created.thread.id }] });
    expect(self.status).toBe(400);
    const gone = await call("POST", `/api/v1/chats/${created.thread.id}/messages`, { text: "이것도", attachments: [{ kind: "chat", name: "없는 채팅", id: "cht_missing" }] });
    expect(gone.status).toBe(404);
    expect((await call("POST", "/api/v1/chats", { target: { adapterId: "fake", targetId: "fake:1" }, text: "새로", attachments: [{ kind: "chat", name: "없는 채팅", id: "cht_missing" }] })).status).toBe(404);
    expect((await (await call("GET", "/api/v1/chats")).json() as ChatListResponse).items).toHaveLength(2);
    expect((await (await call("GET", `/api/v1/chats/${created.thread.id}`)).json() as ChatDetailResponse).messages).toHaveLength(2);

    // 붙인 원본 채팅을 지워도 내보낸 기록은 남고, 보낸 채팅을 지우면 함께 사라진다.
    await call("POST", `/api/v1/chats/${source.thread.id}/delete`, {});
    expect(existsSync(record.path!)).toBe(true);
    await call("POST", `/api/v1/chats/${created.thread.id}/delete`, {});
    expect(existsSync(record.path!)).toBe(false);
  });

  test("같은 출처의 JSON 쓰기만 받고, 없는 채팅·봇·잘못된 입력을 가려낸다", async () => {
    const host = `127.0.0.1:${f.config.webPort}`;
    const handle = handler(f.service, f.config, { chat: service });
    const raw = (init: RequestInit & { headers: Record<string, string> }, pathname = "/api/v1/chats") => Promise.resolve(handle(new Request(`http://${host}${pathname}`, init)));
    const body = JSON.stringify({ target: { adapterId: "fake", targetId: "fake:1" }, text: "안녕" });
    expect((await raw({ method: "POST", headers: { Host: host, "Content-Type": "application/json" }, body })).status).toBe(403);
    expect((await raw({ method: "POST", headers: { Host: host, Origin: "http://evil.example", "Content-Type": "application/json" }, body })).status).toBe(403);
    expect((await raw({ method: "POST", headers: { Host: host, Origin: `http://${host}`, "Content-Type": "text/plain" }, body })).status).toBe(415);
    expect((await raw({ method: "GET", headers: { Host: host, "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    expect((await raw({ method: "DELETE", headers: { Host: host, Origin: `http://${host}` } })).status).toBe(405);
    expect(bot.sent).toHaveLength(0);

    expect((await call("POST", "/api/v1/chats", { target: { adapterId: "fake", targetId: "fake:없음" }, text: "안녕" })).status).toBe(404);
    expect((await call("POST", "/api/v1/chats", { target: { adapterId: "fake", targetId: "fake:1" }, text: "" })).status).toBe(400);
    expect((await call("POST", "/api/v1/chats", { target: { adapterId: "fake", targetId: "fake:1" }, text: "안녕", extra: 1 })).status).toBe(400);
    expect((await call("GET", "/api/v1/chats/cht_없음")).status).toBe(404);
    expect((await call("POST", "/api/v1/chats/cht_없음/messages", { text: "안녕" })).status).toBe(404);
    expect((await call("POST", "/api/v1/chats/cht_없음/delete", {})).status).toBe(404);
    expect((await call("GET", "/api/v1/chats?sync=yes")).status).toBe(400);
    expect((await call("GET", "/api/v1/chats?page=2")).status).toBe(400);
    expect((await call("GET", "/api/v1/chats/bots/extra")).status).toBe(404);
    expect((await call("POST", "/api/v1/chats/bots", {})).status).toBe(405);
    expect((await call("GET", "/api/v1/chats/cht_1/messages")).status).toBe(405);

    // 채팅 기능을 주지 않은 서버에는 경로가 없다.
    const bare = handler(f.service, f.config, {});
    expect((await Promise.resolve(bare(new Request(`http://${host}/api/v1/chats`, { headers: { Host: host } })))).status).toBe(404);
  });

  test("원격 모드에서도 채팅은 이 PC에서 처리한다", async () => {
    const remote = { ...f.config, mode: "remote" as const, remote: { url: "https://relay.example.invalid", deviceId: "dev-1", deviceName: "시험 PC", token: "t" } } as unknown as typeof f.config;
    const viaRemote = wire(service, remote);
    const created = await viaRemote("POST", "/api/v1/chats", { target: { adapterId: "fake", targetId: "fake:1" }, text: "원격 모드에서 보냅니다" });
    expect(created.status).toBe(201);
    await service.settled();
    expect(bot.sent).toHaveLength(1);
    const list = await (await viaRemote("GET", "/api/v1/chats")).json() as ChatListResponse;
    expect(list.items).toHaveLength(1);
  });
});
