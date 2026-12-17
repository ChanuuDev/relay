import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { BotMemoryScope, BotMemoryScopesResponse, ChatRoomDetail, ChatSpaceResponse, NativeBotView } from "@relay/core";
import { HostedPc, until } from "./support/hosted";

let serial = 0;
const requestId = () => `req-room-${String(serial += 1).padStart(4, "0")}`;

/* 봇의 기억은 봇 전체·프로젝트·대화방으로 나뉜다. 대화방 기억은 봇×방×스페이스마다 따로이고, 공통 지침·결정사항은 방의 모든 봇이 함께 본다. */
describe("기억의 범위와 방의 공통 지침", () => {
  const pc = new HostedPc("local");
  const repo = path.join(pc.dir, "shared-repo");
  let plan: NativeBotView, dev: NativeBotView, reader: NativeBotView;
  let first: ChatSpaceResponse["space"], second: ChatSpaceResponse["space"];
  let room = "", other = "";

  beforeAll(async () => {
    mkdirSync(repo);
    await pc.open();
    const make = async (name: string, level: string): Promise<NativeBotView> => (await pc.call("/api/v1/bots/native", { name, level, projectPaths: [repo] })).bot;
    plan = await make("기획 봇", "work"); dev = await make("개발 봇", "work"); reader = await make("읽기 봇", "read");
    const bots = [plan.id, dev.id, reader.id];
    const space = async (name: string) => (await until(() => pc.raw<ChatSpaceResponse>("/api/v1/chats/spaces", { name, workDir: null, bots }), (result) => result.status < 400, "스페이스 만들기")).data.space;
    first = await space("첫 스페이스"); second = await space("둘째 스페이스");
    const open = async (name: string) => (await pc.call<ChatRoomDetail>("/api/v1/chats/rooms", { name, spaceId: first.id, hostBotId: plan.id, bots })).room.id;
    room = await open("결제 개편"); other = await open("다른 방");
  }, 60_000);
  afterAll(() => pc.close(), 30_000);

  type Inside = Record<string, string>;
  type Run = { id: string; botId: string; threadId: string; state: string };
  const runs = (): Run[] => { const at = path.join(pc.dir, "local", "runs"); return !existsSync(at) ? [] : readdirSync(at).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(path.join(at, name), "utf8")) as Run); };
  const read = (id: string) => pc.call<ChatRoomDetail>(`/api/v1/chats/rooms/${id}`);
  const say = (id: string, text: string, to: NativeBotView[]) => pc.call<ChatRoomDetail>(`/api/v1/chats/rooms/${id}/messages`, { requestId: requestId(), text, attachments: [], to: to.map((bot) => bot.id) });
  /** 봇들의 차례를 살려 두고 그 안의 환경 변수를 돌려준다. 끝나면 멈춘다. */
  async function during(id: string, bots: NativeBotView[], act: (...inside: Inside[]) => Promise<void>) {
    const before = new Set(runs().map((run) => run.id));
    await say(id, "#slow 오래 걸리는 일", bots);
    const live = await until(() => runs().filter((run) => !before.has(run.id) && run.state === "running"), (list) => list.length === bots.length, "차례가 뜨기");
    const inside = bots.map((bot) => { const run = live.find((item) => item.botId === bot.id)!; return { RELAY_BOT_ID: bot.id, RELAY_RUN_ID: run.id, RELAY_CHAT_ID: run.threadId }; });
    try { await act(...inside); } finally {
      for (const env of inside) await pc.raw(`/api/v1/chats/${env.RELAY_CHAT_ID}/stop`, {});
      await until(() => read(id), (detail) => detail.room.state !== "working", "멈추기");
    }
  }
  const memory = (args: string[], env: Inside) => pc.run(["self", "memory", ...args], env);
  const names = async (args: string[], env: Inside) => { const result = await memory(args, env); expect(result.stderr).toBe(""); return result.data.files.map((file: { name: string }) => file.name) as string[]; };
  const scopes = async (bot: NativeBotView) => (await pc.call<BotMemoryScopesResponse>(`/api/v1/bots/native/${bot.id}/memory/scopes`)).scopes;
  const scopeOf = (list: BotMemoryScope[], kind: string, detail?: string, title?: string) => list.find((item) => item.kind === kind && (!detail || item.detail === detail) && (!title || item.title === title));
  const answer = async (id: string, text: string, bot: NativeBotView) => {
    await say(id, text, [bot]);
    const detail = await until(() => read(id), (value) => value.room.state !== "working", "답이 끝나기");
    const last = detail.messages.findLast((message) => message.role === "bot" && message.botId === bot.id)!;
    expect(last.state).toBe("done");
    return last.text;
  };

  test("대화방 기억은 그 봇이 그 방에서만, 프로젝트 기억은 그 폴더를 맡은 봇이 함께 본다", async () => {
    await during(room, [plan, dev, reader], async (asPlan, asDev, asReader) => {
      expect((await memory(["write", "방-사실.md", "--text", "결제는 세 번까지 다시 시도한다", "--room"], asPlan)).data).toMatchObject({ name: "방-사실.md", scope: { kind: "room", title: "결제 개편" } });
      expect((await memory(["write", "빌드.md", "--text", "빌드는 npm run build", "--project"], asPlan)).data).toMatchObject({ scope: { kind: "project", detail: repo } });
      expect((await memory(["write", "나만.md", "--text", "주인은 짧은 답을 좋아한다"], asPlan)).data).toMatchObject({ scope: { kind: "bot" } });

      // 같은 방의 다른 봇: 프로젝트 기억만 보인다.
      expect(await names(["--room"], asPlan)).toEqual(["방-사실.md"]);
      expect(await names(["--room"], asDev)).toEqual([]);
      expect(await names([], asDev)).not.toContain("나만.md");
      expect(await names(["--project"], asDev)).toEqual(["빌드.md"]);
      expect((await memory(["show", "방-사실.md", "--room"], asDev)).code).toBe(3);

      // 함께 쓰는 글은 읽은 버전이 다르면 덮어쓰지 않고, 맞으면 고치고 이력에서 되돌린다.
      const seen = (await memory(["show", "빌드.md", "--project"], asDev)).data as { version: string };
      expect((await memory(["write", "빌드.md", "--text", "덮어쓰기", "--base", "000000000000", "--project"], asDev)).data).toMatchObject({ error: { code: "CONFLICT" } });
      expect((await memory(["write", "빌드.md", "--text", "빌드는 bun run build", "--base", seen.version, "--project"], asDev)).code).toBe(0);
      const history = (await memory(["history", "빌드.md", "--project"], asPlan)).data.items as Array<{ rev: number }>;
      expect(history).toHaveLength(2);
      expect((await memory(["restore", "빌드.md", String(history.at(-1)!.rev), "--project"], asPlan)).code).toBe(0);
      expect((await memory(["show", "빌드.md", "--project"], asDev)).data.text).toContain("npm run build");

      // 읽기 수준의 봇은 함께 보는 기억을 읽기만 한다. 정해 두지 않은 폴더는 작업 수준의 봇도 쓰지 못한다.
      expect((await memory(["show", "빌드.md", "--project"], asReader)).code).toBe(0);
      expect((await memory(["write", "몰래.md", "--text", "x", "--project"], asReader)).data).toMatchObject({ error: { code: "FORBIDDEN" } });
      expect((await memory(["--project", pc.dir], asDev)).data).toMatchObject({ error: { code: "FORBIDDEN" } });
      // 남의 실행 ID로는 그 방의 기억에 닿지 못한다.
      expect((await memory(["--room"], { ...asDev, RELAY_RUN_ID: asPlan.RELAY_RUN_ID! })).data).toMatchObject({ error: { code: "FORBIDDEN" } });
    });
    // 차례가 끝난 뒤의 실행 ID로도 닿지 못한다.
    const ended = runs().find((run) => run.botId === plan.id)!;
    expect((await memory(["--room"], { RELAY_BOT_ID: plan.id, RELAY_RUN_ID: ended.id, RELAY_CHAT_ID: ended.threadId })).data).toMatchObject({ error: { code: "FORBIDDEN" } });
    // 같은 봇이 다른 방에서 일하면 앞 방의 기억이 보이지 않는다.
    await during(other, [plan], async (asPlan) => {
      expect(await names(["--room"], asPlan)).toEqual([]);
      expect(await names([], asPlan)).toContain("나만.md");
    });
  }, 90_000);

  test("대화방에서 봇이 만든 봇은 꺼져 있고, 사용자가 켜야 일한다", async () => {
    await during(room, [plan], async (asPlan) => {
      const made = await pc.run(["bot", "add", "새 검토 봇"], asPlan);
      expect(made.data).toMatchObject({ needsConsent: true, bot: { name: "새 검토 봇", enabled: false } });
      expect((await pc.run(["bot", "edit", "새 검토 봇", "--enable"], asPlan)).data).toMatchObject({ error: { code: "FORBIDDEN" } });
      // 켜는 것 말고는 지금처럼 고친다.
      expect((await pc.run(["bot", "edit", "새 검토 봇", "--description", "문서를 검토"], asPlan)).data.bot).toMatchObject({ enabled: false, description: "문서를 검토" });
    });
    // 주인이 부른 명령과 일반 채팅의 봇은 그대로다.
    expect((await pc.run(["bot", "edit", "새 검토 봇", "--enable"])).data.bot.enabled).toBe(true);
    expect((await pc.run(["bot", "add", "채팅에서 만든 봇"], { RELAY_BOT_ID: plan.id })).data.bot.enabled).toBe(true);
  }, 60_000);

  test("스페이스를 바꾸면 방의 기억은 새로 시작하고, 주인이 넘긴 것만 이어진다", async () => {
    // 이어 가는 세션에는 색인을 되풀이하지 않고, 주인이 고친 것만 한 번 알린다.
    expect(await answer(room, "지금 아는 것은", plan)).not.toContain("방-사실.md");
    const before = scopeOf(await scopes(plan), "room", "첫 스페이스", "결제 개편")!;
    await pc.call(`/api/v1/bots/native/${plan.id}/memory`, { name: "주인이-적은-것.md", text: "환불은 하루 안에", scope: before.id });
    expect(await answer(room, "더 알려 줄 것이 있습니다", plan)).toContain("바뀐 것: 주인이-적은-것.md");
    expect(await answer(room, "또 물어봅니다", plan)).not.toContain("주인이-적은-것.md");
    await pc.call(`/api/v1/bots/native/${plan.id}/memory/delete`, { name: "주인이-적은-것.md", scope: before.id });

    await pc.call(`/api/v1/chats/rooms/${room}`, { spaceId: second.id, hostBotId: plan.id, bots: [plan.id, dev.id, reader.id] });
    // 다음 차례 전에도 새 자리가 보여, 주인이 앞 기억을 골라 넘길 수 있다.
    expect(scopeOf(await scopes(plan), "room", "둘째 스페이스", "결제 개편")).toMatchObject({ files: 0 });
    const after = await answer(room, "스페이스를 바꾼 뒤", plan);
    expect(after).toContain("relay self memory --room");
    expect(after).not.toContain("방-사실.md");

    const list = await scopes(plan), old = scopeOf(list, "room", "첫 스페이스", "결제 개편")!, now = scopeOf(list, "room", "둘째 스페이스", "결제 개편")!;
    expect([old.files, now.files, scopeOf(list, "bot")!.files > 0, scopeOf(list, "project", repo)!.files]).toEqual([1, 0, true, 1]);
    expect(scopeOf(await scopes(dev), "room", "첫 스페이스", "결제 개편")!.files).toBe(0);
    // 다른 봇의 방 기억은 그 봇의 이름으로만 읽고 쓴다.
    expect((await pc.raw(`/api/v1/bots/native/${dev.id}/memory?name=${encodeURIComponent("방-사실.md")}&scope=${encodeURIComponent(old.id)}`)).status).toBe(404);

    const copied = await pc.call<BotMemoryScopesResponse>(`/api/v1/bots/native/${plan.id}/memory/copy`, { name: "방-사실.md", scope: old.id, to: now.id });
    expect(copied.scopes.find((item) => item.id === now.id)!.files).toBe(1);
    expect(await answer(room, "넘긴 뒤", plan)).toContain("바뀐 것: 방-사실.md");
    await during(room, [plan, dev], async (asPlan, asDev) => {
      expect((await memory(["show", "방-사실.md", "--room"], asPlan)).data.text).toContain("세 번까지");
      expect(await names(["--room"], asDev)).toEqual([]);
    });
  }, 90_000);

  test("공통 지침은 사용자가, 결정사항은 봇도 적고 방의 모든 봇이 다음 차례에 본다", async () => {
    // 기획 봇도 함께 부른다(못 들은 말로 `#slow`가 실리면 가짜 에이전트가 그 장면을 다시 흉내 낸다).
    await during(room, [dev, plan], async (asDev) => {
      const added = await pc.call<ChatRoomDetail>(`/api/v1/chats/rooms/${room}/rules`, { kind: "guide", text: "답은 한국어로 한다" });
      expect(added.rules).toMatchObject([{ number: 1, kind: "guide", held: false }]);
      expect((await pc.run(["room", "decide", "카드 결제부터 옮긴다"], asDev)).code).toBe(0);
      // 공통 지침은 봇이 고치지 못한다.
      expect((await pc.run(["room", "rules", "edit", "1", "--text", "영어로 한다", "--base", "1"], asDev)).data).toMatchObject({ error: {} });
    });
    const heard = await answer(room, "다음은 무엇인가요", plan);
    expect(heard).toContain("답은 한국어로 한다"); expect(heard).toContain("카드 결제부터 옮긴다");
    // 다른 방에는 보이지 않고, 이 방의 스페이스를 바꾸면 넘긴 것만 건넨다.
    expect(await answer(other, "여기는요", plan)).not.toContain("카드 결제부터");
    await pc.call(`/api/v1/chats/rooms/${room}`, { spaceId: first.id, hostBotId: plan.id, bots: [plan.id, dev.id, reader.id] });
    const held = (await read(room)).rules!;
    expect(held.map((rule) => rule.held)).toEqual([true, true]);
    await pc.call(`/api/v1/chats/rooms/${room}/rules/${held[0]!.id}`, { carry: true, expectedVersion: held[0]!.version });
    const again = await answer(room, "스페이스가 바뀌었습니다", dev);
    expect(again).toContain("답은 한국어로 한다"); expect(again).not.toContain("카드 결제부터");
  }, 90_000);

  test("대화방을 지우면 봇들이 그 방에서 쌓은 기억도 사라지고 프로젝트 기억은 남는다", async () => {
    await pc.call(`/api/v1/chats/rooms/${room}/delete`, {});
    const list = await scopes(plan);
    expect(scopeOf(list, "room", undefined, "결제 개편")).toBeUndefined();
    expect(scopeOf(list, "project", repo)!.files).toBe(1);
  }, 30_000);
});
