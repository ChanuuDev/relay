import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type supertest from "supertest";
import { sql } from "drizzle-orm";
import { AuthService } from "../src/auth/auth.service.js";
import { BOT, FakePc } from "./chat-kit.js";
import { testApp, type TestApp } from "./helpers.js";

/** supertest 요청은 then/end를 불러야 떠난다. 응답을 기다리지 않고 먼저 보내 둔다. */
const start = (request: supertest.Test) => new Promise<supertest.Response>((resolve, reject) => request.end((error, response) => (error ? reject(error) : resolve(response))));
const headerValue = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

describe("PC 파일 중계", () => {
  let t: TestApp;
  let device: string;
  beforeEach(async () => {
    t = await testApp();
    device = (await t.post("/api/v1/devices/register", { name: "office-pc", platform: "win32" }).expect(200)).body.device.id;
  });
  afterEach(async () => { await t.close(); });

  test("장치 이름만 변경하고 기기 ID와 다른 장치의 이름을 유지한다", async () => {
    const other = (await t.post("/api/v1/devices/register", { name: "second" }).expect(200)).body.device.id;
    const rename = (name: string) => t.post("/api/v1/devices/rename", { name }).set("X-Relay-Device", device);
    await t.post("/api/v1/devices/rename", { name: "new" }).expect(403);
    await rename("second").expect(409);
    await rename(" ").expect(400);
    expect((await rename(" 작업실 ").expect(200)).body.device).toMatchObject({ id: device, name: "작업실" });
    expect((await t.get("/api/v1/pcs").expect(200)).body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: device, name: "작업실" }), expect.objectContaining({ id: other, name: "second" }),
    ]));
  });

  const poll = (wait = 5, features?: string) => {
    const request = t.get(`/api/v1/agent/next?wait=${wait}`).set("X-Relay-Device", device);
    return start(features === undefined ? request : request.set("X-Relay-Features", features));
  };
  const online = async () => {
    for (let index = 0; index < 50; index += 1) {
      const items = (await t.get("/api/v1/pcs").expect(200)).body.items as { id: string; online: boolean }[];
      if (items.find((item) => item.id === device)?.online) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("PC가 연결되지 않았습니다.");
  };
  const reply = (id: string, status: number, headers: Record<string, string>, body: string) => t.raw.post(`/api/v1/agent/reply/${id}`)
    .set("Authorization", `Bearer ${t.token}`).set("X-Relay-Device", device).set("Content-Type", "application/octet-stream")
    .set("X-Relay-Status", String(status)).set("X-Relay-Headers", headerValue(headers)).send(Buffer.from(body));

  test("브라우저 요청을 기다리던 PC에 넘기고, PC가 흘려보낸 응답을 허용한 헤더만 붙여 돌려준다", async () => {
    const waiting = poll();
    await online();
    const browsing = start(t.get(`/api/v1/pcs/${device}/files?path=${encodeURIComponent("C:\\Users")}`).set("Range", "bytes=0-9"));
    const job = (await waiting).body.job as { id: string; method: string; path: string; query: string; headers: Record<string, string>; body: string | null };
    expect(job).toMatchObject({ method: "GET", path: "/api/v1/files", query: `path=${encodeURIComponent("C:\\Users")}`, headers: { range: "bytes=0-9" }, body: null });
    await reply(job.id, 200, { "content-type": "application/json; charset=utf-8", "x-evil": "1", etag: '"7"' }, JSON.stringify({ schemaVersion: 1, path: "C:\\Users" })).expect(204);
    const response = await browsing;
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ schemaVersion: 1, path: "C:\\Users" });
    expect(response.headers.etag).toBe('"7"');
    expect(response.headers["x-evil"]).toBeUndefined();
    // 끝난 요청에 다시 답할 수 없다.
    await reply(job.id, 200, {}, "again").expect(404);
  });

  test("저장 같은 쓰기는 JSON 본문을 그대로 넘기고, PC가 준 오류 상태도 그대로 돌려준다", async () => {
    const waiting = poll();
    await online();
    const saving = start(t.post(`/api/v1/pcs/${device}/files/save`, { path: "C:\\a.txt", data: "aGk=", modified: null }));
    const job = (await waiting).body.job as { id: string; method: string; path: string; body: string };
    expect(job.method).toBe("POST");
    expect(job.path).toBe("/api/v1/files/save");
    expect(JSON.parse(job.body)).toEqual({ path: "C:\\a.txt", data: "aGk=", modified: null });
    await reply(job.id, 409, { "content-type": "application/json" }, JSON.stringify({ schemaVersion: 1, error: { code: "CONFLICT", message: "바뀜" } })).expect(204);
    const response = await saving;
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("CONFLICT");
  });

  test("원격 메신저에서 메시지와 주제, 규칙을 중계하고 봇 전용 경로는 막는다", async () => {
    const base = `/api/v1/pcs/${device}/chats/rooms`;
    for (const action of ["messages", "agendas", "agendas/a/close", "agendas/a/links", "agendas/a/links/remove", "rules", "rules/r", "rules/r/delete"]) {
      const waiting = poll(5, "files,chat");
      await online();
      const sending = start(t.post(`${base}/room_1/${action}`, { text: "누가 할래?" }));
      const job = (await waiting).body.job as { id: string; body: string };
      expect(job).toMatchObject({ method: "POST", path: `/api/v1/chats/rooms/room_1/${action}` });
      expect(JSON.parse(job.body)).toEqual({ text: "누가 할래?" });
      await reply(job.id, 201, { "content-type": "application/json" }, "{}").expect(204);
      expect((await sending).status).toBe(201);
    }
    await t.post(`${base}/self`, {}).expect(404);
    await t.post(`${base}/room_1/unknown`, {}).expect(404);
  });

  test("스페이스 새 채팅에서 배치된 봇을 지정한 PC에 조회한다", async () => {
    const path = "/chats/spaces/spc_1/targets";
    const url = `/api/v1/pcs/${device}${path}`;
    const waiting = poll(5, "files,chat");
    await online();
    const reading = start(t.get(url));
    const job = (await waiting).body.job as { id: string };
    expect(job).toMatchObject({ method: "GET", path: `/api/v1${path}`, body: null });
    const targets = { schemaVersion: 1, bots: [{ id: "bot_1" }] };
    await reply(job.id, 200, { "content-type": "application/json" }, JSON.stringify(targets)).expect(204);
    expect((await reading).body).toEqual(targets);
    await t.post(url, {}).expect(404);

    const picture = poll(5, "files,chat");
    const looking = start(t.get(`/api/v1/pcs/${device}/chats/spaces/spc_1/image`));
    const wanted = (await picture).body.job as { id: string };
    expect(wanted).toMatchObject({ method: "GET", path: "/api/v1/chats/spaces/spc_1/image" });
    await reply(wanted.id, 200, { "content-type": "application/json" }, "{}").expect(204);
    expect((await looking).status).toBe(200);
    await t.post(`/api/v1/pcs/${device}/chats/spaces/spc_1/image`, {}).expect(404);

    const next = poll(5, "files,chat");
    const first = { spaceId: "spc_1", target: { adapterId: "native", targetId: targets.bots[0]!.id }, text: "안녕", attachments: [] };
    const sending = start(t.post(`/api/v1/pcs/${device}/chats`, first));
    const create = (await next).body.job as { id: string; body: string };
    expect(create).toMatchObject({ method: "POST", path: "/api/v1/chats" });
    expect(JSON.parse(create.body)).toEqual(first);
    await reply(create.id, 201, { "content-type": "application/json" }, "{}").expect(204);
    expect((await sending).status).toBe(201);
  });

  test("프로필은 봇 PC의 소유자만 읽고 교체한다", async () => {
    const route = `/api/v1/pcs/${device}/bots/native/bot_0123456789ab/profile`;
    await t.db.execute(sql`INSERT INTO users (id, name) VALUES ('other', 'other')`);
    const other = await t.app.get(AuthService).createToken("other", "other-device");
    await t.raw.get(route).expect(401);
    await t.raw.get(route).set("Authorization", `Bearer ${other.token}`).expect(404);
    await t.raw.post(route).set("Authorization", `Bearer ${other.token}`).send({ base: null, data: null }).expect(404);
    const pending = poll(5, "chat");
    await online();
    const loading = start(t.get(route));
    const job = (await pending).body.job;
    expect(job).toMatchObject({ method: "GET", path: "/api/v1/bots/native/bot_0123456789ab/profile" });
    const photo = { version: "v1", data: "test" };
    await reply(job.id, 200, { "content-type": "application/json", "cache-control": "no-store" }, JSON.stringify(photo)).expect(204);
    const response = await loading;
    expect(response.body).toEqual(photo);
    expect(response.headers["cache-control"]).toBe("no-store");
    const next = poll(5, "chat");
    const saving = start(t.post(route, { base: "v1", data: null }));
    const change = (await next).body.job;
    expect(change).toMatchObject({ method: "POST", path: job.path });
    expect(JSON.parse(change.body)).toEqual({ base: "v1", data: null });
    await reply(change.id, 409, {}, "").expect(204);
    expect((await saving).status).toBe(409);
  });

  test("채팅을 나누는 PC에는 채팅 요청을 건네고, 바뀌지 않았다는 답(304)도 그대로 돌려준다", async () => {
    const reading = poll(5, "files, chat");
    await online();
    expect((await t.get("/api/v1/pcs").expect(200)).body.items[0]).toMatchObject({ id: device, online: true, chat: true });
    const list = start(t.get(`/api/v1/pcs/${device}/chats?sync=1`).set("If-None-Match", '"12"'));
    const job = (await reading).body.job as { id: string };
    expect(job).toMatchObject({ method: "GET", path: "/api/v1/chats", query: "sync=1", headers: { "if-none-match": '"12"' }, body: null });
    await reply(job.id, 304, { etag: '"12"' }, "").expect(204);
    const unchanged = await list;
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.etag).toBe('"12"');

    const waiting = poll(5, "files,chat");
    const sending = start(t.post(`/api/v1/pcs/${device}/chats/cht_1-a/messages`, { text: "안녕", attachments: [] }));
    const said = (await waiting).body.job as { id: string; body: string };
    expect(said).toMatchObject({ method: "POST", path: "/api/v1/chats/cht_1-a/messages", query: "" });
    expect(JSON.parse(said.body)).toEqual({ text: "안녕", attachments: [] });
    await reply(said.id, 201, { "content-type": "application/json" }, JSON.stringify({ schemaVersion: 1, revision: 13 })).expect(204);
    expect(await sending).toMatchObject({ status: 201, body: { revision: 13 } });

    const usage = poll(5, "files,chat");
    const asking = start(t.get(`/api/v1/pcs/${device}/bots/native/usage?engine=claude`));
    const asked = (await usage).body.job as { id: string };
    expect(asked).toMatchObject({ method: "GET", path: "/api/v1/bots/native/usage", query: "engine=claude" });
    await reply(asked.id, 200, { "content-type": "application/json" }, "{}").expect(204);
    expect((await asking).status).toBe(200);

    // 봇 만들기·성격·기억·예약(4단계 경로까지)도 PC로 그대로 건넨다.
    const bot = "bot_0123456789ab";
    const sch = "sch_0123456789ab";
    for (const [method, sub, body] of [
      ["post", "bots/native", { name: "원격 봇" }],
      ["post", `bots/native/${bot}`, { level: "work" }],
      ["get", `bots/native/${bot}/schedules/${sch}`, undefined],
      ["post", `bots/native/${bot}/memory/delete`, { name: "memo.md" }],
      ["post", `bots/native/${bot}/schedules/${sch}/run`, {}],
      // Bots: 성격·기억의 변경 이력과 되돌리기, 스킬 보관함과 배정.
      ["get", `bots/native/${bot}/soul/history`, undefined],
      ["post", `bots/native/${bot}/soul/restore`, { rev: 2 }],
      ["get", `bots/native/${bot}/memory/history`, undefined],
      ["post", `bots/native/${bot}/memory/restore`, { name: "memo.md", rev: 1 }],
      ["get", "bots/native/skills", undefined],
      ["post", "bots/native/skills", { name: "weekly-report", text: "---\nname: weekly-report\ndescription: d\n---\n" }],
      ["post", "bots/native/skills/delete", { name: "weekly-report" }],
      ["get", `bots/native/${bot}/skills`, undefined],
      ["post", `bots/native/${bot}/skills`, { names: ["weekly-report"] }],
    ] as const) {
      const wait = poll(5, "files,chat");
      const req = start(method === "get" ? t.get(`/api/v1/pcs/${device}/${sub}`) : t.post(`/api/v1/pcs/${device}/${sub}`, body));
      const nextJob = (await wait).body.job as { id: string; method: string; path: string; body: string | null };
      expect(nextJob).toMatchObject({ method: method.toUpperCase(), path: `/api/v1/${sub}` });
      if (body !== undefined) expect(JSON.parse(nextJob.body ?? "null")).toEqual(body);
      await reply(nextJob.id, 200, { "content-type": "application/json" }, "{}").expect(204);
      expect((await req).status).toBe(200);
    }
  });

  test("PC 화면을 여는 요청과 허용하지 않는 메서드는 건네지 않고, 채팅을 나누지 않는 PC는 바로 알린다", async () => {
    const waiting = poll(2, "files,chat");
    await online();
    for (const [method, path] of [["post", "bots/native/usage"], ["post", "bots/native/engines"], ["get", "bots/native/bot_0123456789ab/delete"],
      ["get", "bots/native/bot_0123456789ab/mcp"], ["get", "bots/native/bot_0123456789ab/memory/delete"], ["get", "bots/native/skills/delete"], ["get", "bots/native/bot_0123456789ab/soul/restore"], ["post", "bots/native/bot_0123456789ab/soul/history"], ["get", "bots/native/bot_0123456789ab/schedules/sch_0123456789ab/run"],
      ["post", "chats/cht_1/open"], ["get", "chats/cht_1/..%2f..%2fnotes"], ["get", "chats/a/b/c"], ["get", "notes"], ["get", "chats/uploads/short!"]] as const) {
      const response = await (method === "get" ? t.get(`/api/v1/pcs/${device}/${path}`) : t.post(`/api/v1/pcs/${device}/${path}`, {}));
      expect([path, response.status]).toEqual([path, 404]);
    }
    expect((await t.get("/api/v1/pcs/dev_unknown/chats")).status).toBe(404);
    expect((await t.raw.get(`/api/v1/pcs/${device}/chats`)).status).toBe(401);
    expect((await waiting).status).toBe(204);

    // 옛 Relay는 무엇을 나누는지 알리지 않는다. 파일은 되고 채팅은 바로 거절한다.
    const old = poll(2);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect((await t.get("/api/v1/pcs").expect(200)).body.items[0]).toMatchObject({ online: true, chat: false });
    const refused = await t.get(`/api/v1/pcs/${device}/chats`);
    expect([refused.status, refused.body.error.code]).toEqual([503, "PC_NO_CHAT"]);
    expect((await old).status).toBe(204);
  });

  test("저장소를 나누는 PC에는 정한 Git 요청만 건네고, 바뀌지 않았다는 답(304)도 그대로 돌려준다", async () => {
    const at = `/api/v1/pcs/${device}/git`, query = `path=${encodeURIComponent("C:\\work")}`, waiting = poll(5, "files,git");
    await online();
    expect((await t.get("/api/v1/pcs").expect(200)).body.items[0]).toMatchObject({ id: device, online: true, chat: false, git: true });
    for (const [method, sub] of [["get", "config"], ["get", "repos"], ["get", "runs/r_1/cancel"], ["post", "status"], ["post", "runs/r_1/other"], ["get", "a/b/c"]] as const) {
      expect([sub, (await (method === "get" ? t.get(`${at}/${sub}`) : t.post(`${at}/${sub}`, {}))).status]).toEqual([sub, 404]);
    }
    expect((await t.get(`/api/v1/pcs/dev_unknown/git/status?${query}`)).status).toBe(404);
    expect((await t.raw.get(`${at}/status?${query}`)).status).toBe(401);
    const reading = start(t.get(`${at}/status?${query}`).set("If-None-Match", '"g1"')), job = (await waiting).body.job as { id: string };
    expect(job).toMatchObject({ method: "GET", path: "/api/v1/git/status", query, headers: { "if-none-match": '"g1"' }, body: null });
    await reply(job.id, 304, { etag: '"g1"' }, "").expect(204);
    expect(await reading).toMatchObject({ status: 304, headers: { etag: '"g1"' } });
    for (const [sub, body] of [["repos", { paths: ["C:\\work"] }], ["runs", { path: "C:\\work", id: "r_1", action: { do: "fetch" } }], ["runs/r_1/cancel", { path: "C:\\work" }]] as const) {
      const wait = poll(5, "files,git"), sending = start(t.post(`${at}/${sub}`, body)), next = (await wait).body.job as { id: string; body: string };
      expect(next).toMatchObject({ method: "POST", path: `/api/v1/git/${sub}` }); expect(JSON.parse(next.body)).toEqual(body);
      await reply(next.id, 200, { "content-type": "application/json" }, "{}").expect(204);
      expect((await sending).status).toBe(200);
    }
  });

  test("저장소를 볼 수 없는 까닭을 나눠 알린다: 꺼진 PC, 옛 PC, 파일을 나누지 않는 PC", async () => {
    const url = `/api/v1/pcs/${device}/git/status?path=x`, code = async () => { const response = await t.get(url); return [response.status, response.body.error.code]; };
    expect(await code()).toEqual([503, "PC_OFFLINE"]);
    for (const [features, reason] of [["files,chat", "PC_NO_GIT"], [undefined, "PC_NO_GIT"], ["chat", "PC_NO_FILES"]] as const) {
      const waiting = poll(1, features);
      // 앞의 대기가 끝난 뒤에도 잠시 연결된 것으로 보므로, 이번 대기가 서버에 닿을 때까지 기다린다.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await t.get("/api/v1/pcs").expect(200)).body.items[0]).toMatchObject({ online: true, git: false });
      expect(await code()).toEqual([503, reason]);
      expect((await waiting).status).toBe(204);
    }
  });

  test("기다리는 PC가 없으면 바로 알리고, 모르는 기기·기기 없는 대기·밖의 경로는 막는다", async () => {
    const offline = await t.get(`/api/v1/pcs/${device}/files/places`);
    expect(offline.status).toBe(503);
    expect(offline.body.error.code).toBe("PC_OFFLINE");
    expect((await t.get("/api/v1/pcs").expect(200)).body.items[0]).toMatchObject({ id: device, name: "office-pc", online: false });
    expect((await t.get("/api/v1/pcs/dev_unknown/files/places")).status).toBe(404);
    expect((await t.get("/api/v1/agent/next?wait=0")).status).toBe(400);
    expect((await t.get("/api/v1/agent/next?wait=99").set("X-Relay-Device", device)).status).toBe(400);
    expect((await t.get(`/api/v1/pcs/${device}/files/open`)).status).toBe(404);
    expect((await t.raw.get(`/api/v1/pcs/${device}/files/places`)).status).toBe(401);
    // 아무 요청도 없으면 PC의 대기는 204로 끝난다.
    expect((await t.get("/api/v1/agent/next?wait=0").set("X-Relay-Device", device)).status).toBe(204);
  });
});

describe("꺼진 PC의 채팅", () => {
  let t: TestApp;
  beforeEach(async () => { t = await testApp(); });
  afterEach(async () => { await t.close(); });

  test("채팅을 이 서버에 두는 PC면 꺼져 있어도 목록과 기록을 읽고, 보내기와 봇 목록은 PC가 꺼졌다고 알린다", async () => {
    const pc = await new FakePc(t).connect(), other = await new FakePc(t, "다른 PC").connect();
    const { thread } = await pc.start("하나");
    await pc.run("답 하나");
    const at = `/api/v1/pcs/${pc.deviceId}`;
    const list = await t.get(`${at}/chats`).expect(200);
    expect(list.body).toMatchObject({ offline: true, items: [{ id: thread.id }] });
    await t.get(`${at}/chats`).set("If-None-Match", list.headers.etag!).expect(304);
    const detail = await t.get(`${at}/chats/${thread.id}`).expect(200);
    expect(detail.body.messages.map((item: { text: string }) => item.text)).toEqual(["하나", "답 하나"]);
    await t.get(`${at}/chats/${thread.id}`).set("If-None-Match", detail.headers.etag!).expect(304);
    // PC가 있어야 하는 일은 여기서 대신 답하지 않는다.
    expect((await t.get(`${at}/chats/bots`).expect(503)).body.error.code).toBe("PC_OFFLINE");
    expect((await t.post(`${at}/chats`, { target: { adapterId: "native", targetId: `native:${BOT}` }, text: "둘" }).expect(503)).body.error.code).toBe("PC_OFFLINE");
    expect((await t.post(`${at}/chats/${thread.id}/messages`, { text: "둘" }).expect(503)).body.error.code).toBe("PC_OFFLINE");
    // 다른 PC의 채팅은 그 PC의 주소로 열리지 않는다.
    expect((await t.get(`/api/v1/pcs/${other.deviceId}/chats/${thread.id}`)).status).not.toBe(200);
  });

  test("채팅이 PC에만 있으면 꺼진 PC라고만 알린다", async () => {
    const device = (await t.post("/api/v1/devices/register", { name: "old-pc", platform: "win32" }).expect(200)).body.device.id as string;
    expect((await t.get(`/api/v1/pcs/${device}/chats`).expect(503)).body.error.code).toBe("PC_OFFLINE");
  });
});
