import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ChatDetailResponse, ChatMessage, ChatPreviewResponse, ChatReceipt, ChatTargetsResponse, NativeBotEngine, NativeBotView } from "@relay/core";
import { HostedPc, until } from "./support/hosted";

let serial = 0;
const requestId = () => `req-host-${String(serial += 1).padStart(4, "0")}`;

describe.each(["local", "central"] as const)("PostgreSQL에 둔 채팅을 이 PC에서 실행한다 (%s)", (place) => {
  const pc = new HostedPc(place);
  let bot: NativeBotView;
  beforeAll(async () => { await pc.open(); bot = (await pc.call("/api/v1/bots/native", { name: "조수", level: "work", ask: true })).bot; }, 60_000);
  afterAll(() => pc.close(), 30_000);

  const read = (id: string) => pc.call<ChatDetailResponse>(`/api/v1/chats/${id}`);
  const idle = (id: string) => until(() => read(id), (detail) => detail.thread.state !== "working", "답이 끝나기");
  const start = (text: string) => pc.call<ChatDetailResponse>("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${bot.id}` }, text });
  const send = (id: string, text: string) => pc.call<ChatDetailResponse>(`/api/v1/chats/${id}/messages`, { text });
  const turn = async (id: string, text: string, engine: NativeBotEngine) => {
    const body = { text, attachments: [], expectedRouteVersion: (await read(id)).thread.routeVersion!, target: { engine, model: null, effort: null }, handoff: { mode: "auto" } };
    const preview = await pc.call<ChatPreviewResponse>(`/api/v1/chats/${id}/preview`, body);
    const receipt = await pc.call<ChatReceipt>(`/api/v1/chats/${id}/turns`, { ...body, requestId: requestId(), handoff: { mode: "auto", previewId: preview.previewId } });
    return { preview, receipt };
  };
  const last = (detail: ChatDetailResponse): ChatMessage => detail.messages.at(-1)!;

  test("Claude → Codex → Claude로 이어 쓴다. 앞 대화는 새 세션의 첫 말에만 실린다", async () => {
    const { thread: { id } } = await start("빨간 단추는 쓰지 마세요");
    const first = await idle(id);
    expect(last(first)).toMatchObject({ role: "assistant", state: "done", engine: "claude", observedModel: "fake-model" });
    expect(last(first).text).toContain("빨간 단추는 쓰지 마세요");
    expect(first.thread).toMatchObject({ origin: "manual", activeEngine: "claude", routingVersion: 1, pendingTurn: null, deviceId: pc.service.deviceId });

    await send(id, "초록으로 바꿔 주세요");
    expect(last(await idle(id)).text).toBe("받은 말: 초록으로 바꿔 주세요");

    const targets = await pc.call<ChatTargetsResponse>(`/api/v1/chats/${id}/targets`);
    expect(targets.choices.filter((item) => item.available).map((item) => item.engine).sort()).toEqual(["antigravity", "claude", "codex", "grok"]);

    const codex = await turn(id, "테스트를 붙여 주세요", "codex");
    expect(codex.preview).toMatchObject({ fresh: true, requiresConsent: true });
    const second = await idle(id);
    expect(last(second)).toMatchObject({ state: "done", engine: "codex", switchedFrom: "claude" });
    expect(last(second).text).toContain("빨간 단추는 쓰지 마세요");
    expect(last(second).text).toContain("테스트를 붙여 주세요");

    await turn(id, "고마워요", "claude");
    const third = await idle(id);
    expect(last(third)).toMatchObject({ engine: "claude", switchedFrom: "codex" });
    expect(last(third).text).toContain("테스트를 붙여 주세요");
    // 사람이 쓴 말은 그대로 남는다(안내와 발췌는 에이전트에게만 간다).
    expect(third.messages.filter((item) => item.role === "user").map((item) => item.text)).toEqual(["빨간 단추는 쓰지 마세요", "초록으로 바꿔 주세요", "테스트를 붙여 주세요", "고마워요"]);
    // 장부는 끝나면 지운다. SQLite는 생기지 않는다.
    expect(readdirSync(path.join(pc.dir, "local", "execution"))).toEqual([]);
    expect(readdirSync(pc.dir).filter((name) => name.startsWith("relay.db"))).toEqual([]);
  }, 60_000);

  test("답하는 중에 말을 더하고, 허락하고, 멈춘다", async () => {
    const more = await start("#more 함께 들어 주세요");
    const live = await until(() => read(more.thread.id), (detail) => detail.messages.at(-1)?.activity?.open === true, "말을 더할 수 있기");
    const { turnId, runId } = live.thread.pendingTurn!;
    await pc.call(`/api/v1/chats/${more.thread.id}/messages`, { text: "이것도요", intent: "steer", turnId, runId, requestId: requestId() });
    const heard = await idle(more.thread.id);
    expect(last(heard).text).toContain("이것도요");

    const ask = await start("#ask 올려 주세요");
    const asked = await until(() => read(ask.thread.id), (detail) => Boolean(detail.messages.at(-1)?.activity?.asks?.length), "허락을 묻기");
    await pc.call(`/api/v1/chats/${ask.thread.id}/answer`, { ask: asked.messages.at(-1)!.activity!.asks![0]!.id, answer: "allow" });
    expect(last(await idle(ask.thread.id))).toMatchObject({ state: "done" });

    const slow = await start("#slow 오래 걸리는 일");
    await until(() => read(slow.thread.id), (detail) => detail.thread.pendingTurn?.state === "accepted", "시작하기");
    await pc.call(`/api/v1/chats/${slow.thread.id}/stop`, {});
    const stopped = await idle(slow.thread.id);
    expect(last(stopped).error).toContain("답을 멈췄습니다");
    expect(stopped.thread.pendingTurn).toBeNull();
  }, 60_000);

  test.each(["codex", "antigravity"] as const)("%s는 작업을 마치기 전에 같은 실행으로 추가 질문을 받는다", async (engine) => {
    const { thread: { id } } = await start("준비");
    await idle(id);
    await turn(id, "진행 중 #steer", engine);
    const live = await until(() => read(id), detail => last(detail)?.activity?.open === true && detail.thread.pendingTurn?.state === "accepted", "입력 준비");
    const { turnId, runId } = live.thread.pendingTurn!;
    const body = { text: "지금 어디까지 했나요?", intent: "steer", turnId, runId, requestId: requestId() };
    await pc.call("/api/v1/chats/" + id + "/messages", body);
    const result = await idle(id);
    expect(last(result)).toMatchObject({ turnId, engine, state: "done" });
    expect(last(result).text).toContain(body.text);
    expect(result.messages.filter(m => m.text === body.text)).toHaveLength(1);
  }, 60_000);

  test("원격 실행기의 스티어링에서도 전체 액세스 봇은 다른 채팅 첨부를 대화 기록 파일로 내보내 전달한다", async () => {
    const ref = await start("참고할 이전 대화 내용");
    await idle(ref.thread.id);
    const fullBot = (await pc.call("/api/v1/bots/native", { name: "전체 조수", level: "full" })).bot;
    const active = await pc.call<ChatDetailResponse>("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${fullBot.id}` }, text: "#more 기다려 줘" });
    const live = await until(() => read(active.thread.id), (detail) => detail.messages.at(-1)?.activity?.open === true && detail.thread.pendingTurn?.state === "accepted", "말을 더할 수 있기");
    const { turnId, runId } = live.thread.pendingTurn!;
    await pc.call(`/api/v1/chats/${active.thread.id}/messages`, {
      text: "이 대화 참고해 줘",
      attachments: [{ kind: "chat", id: ref.thread.id, name: ref.thread.title }],
      intent: "steer", turnId, runId, requestId: requestId(),
    });
    const done = await idle(active.thread.id);
    expect(last(done).text).toContain("다른 채팅");
    expect(last(done).text).toContain(".md");
    expect(last(done).text).not.toContain("내보내지 못했습니다");
  }, 60_000);

  test("대기 메시지는 한 번씩 순서대로 전달하고 중단한 작업 뒤에는 보내지 않는다", async () => {
    const { thread: { id } } = await start("첫 말");
    await idle(id);
    const { receipt } = await turn(id, "확인해 줘 #later", "codex");
    const { turnId, runId } = receipt.detail.thread.pendingTurn!;
    const route = "/api/v1/chats/" + id + "/messages";
    const body = { text: "첫 추가", intent: "queue", turnId, runId, requestId: requestId() };
    const queued = await pc.call<ChatDetailResponse>(route, body);
    expect(last(queued)).toMatchObject({ role: "user", state: "working", text: body.text });
    await pc.call(route, body);
    expect((await pc.raw(route, { ...body, text: "다른 내용" })).status).toBe(409);
    await pc.call(route, { ...body, requestId: requestId(), text: "둘째 추가" });
    const result = await idle(id);
    expect(last(result)).toMatchObject({ role: "assistant", engine: "codex", state: "done" });
    expect(last(result).text).toContain("첫 추가\n\n둘째 추가");
    expect(result.messages.slice(-3, -1).map((m) => [m.text, m.state])).toEqual([["첫 추가", "done"], ["둘째 추가", "done"]]);
    expect(result.messages).toHaveLength(7);
    expect((await pc.raw(route, { ...body, requestId: requestId() })).status).toBe(409);

    const slow = await send(id, "추가 확인 #later");
    const pending = slow.thread.pendingTurn!;
    await pc.call(route, { ...body, requestId: requestId(), turnId: pending.turnId, runId: pending.runId });
    await pc.call("/api/v1/chats/" + id + "/stop", {});
    const stopped = await idle(id);
    expect(last(stopped)).toMatchObject({ role: "user", state: "failed", text: body.text });
    expect(last(stopped).error).toContain("전송하지 않았습니다");
    expect(stopped.thread.pendingTurn).toBeNull();
    await pc.call("/api/v1/chats/" + id + "/retry", {});
    const retried = await idle(id);
    expect(last(retried).text).toContain("추가 확인 #later");
    expect(last(retried).text).not.toContain("첫 추가");
    expect(retried.messages.at(-2)?.state).toBe("failed");
  }, 60_000);

  test("실패한 차례를 다시 시키면 새 답으로 남고, 실패한 답은 그대로다", async () => {
    const { thread: { id } } = await start("#crash 하나");
    const failed = await idle(id);
    expect(last(failed)).toMatchObject({ state: "failed" });
    await pc.call(`/api/v1/chats/${id}/retry`, {});
    const again = await idle(id);
    expect(again.messages.filter((item) => item.role === "assistant").map((item) => item.state)).toEqual(["failed", "failed"]);
  }, 60_000);

  test("Relay를 다시 켜도 돌던 차례가 한 번만 실행되고 답이 이어서 들어온다", async () => {
    const { thread: { id } } = await start("#more 다시 켜기");
    await until(() => read(id), (detail) => detail.messages.at(-1)?.activity?.open === true, "말을 더할 수 있기");
    const runs = path.join(pc.dir, "local", "runs");
    const count = readdirSync(runs).length;
    await pc.stop();
    await pc.start();
    const { turnId, runId } = (await read(id)).thread.pendingTurn!;
    // 다시 붙은 차례에는 말을 더할 수 없다(입력이 앞 프로세스의 것이다). 멈출 수는 있다.
    expect(readdirSync(path.join(pc.dir, "local", "execution"))).toEqual([`${runId}.json`]);
    await until(() => pc.raw(`/api/v1/chats/${id}/stop`, { turnId, runId }), ({ status }) => status === 200, "멈추기");
    expect(last(await idle(id)).error).toContain("답을 멈췄습니다");
    expect(readdirSync(runs)).toHaveLength(count);
  }, 60_000);

  test("장부와 실행 기록을 잃으면 다시 실행하지 않고 결과 확인을 청한다", async () => {
    const { thread: { id } } = await start("#slow 잃어버릴 일");
    const working = await until(() => read(id), (detail) => detail.thread.pendingTurn?.state === "accepted", "시작하기");
    const { runId, turnId } = working.thread.pendingTurn!;
    await pc.stop();
    const run = JSON.parse(readFileSync(path.join(pc.dir, "local", "runs", `${runId}.json`), "utf8")) as { pid: number };
    try { process.kill(run.pid); } catch { /* 이미 끝났다 */ }
    for (const file of [path.join("runs", `${runId}.json`), path.join("execution", `${runId}.json`)]) await Bun.file(path.join(pc.dir, "local", file)).delete();
    await pc.start();
    const held = await until(() => read(id), (detail) => detail.thread.pendingTurn?.state === "uncertain", "결과 확인을 청하기");
    expect((await pc.raw(`/api/v1/chats/${id}/messages`, { text: "이어서" })).status).toBe(409);
    await pc.call(`/api/v1/chats/${id}/resolve`, { turnId, runId, expectedRouteVersion: held.thread.routeVersion, action: "acknowledge" });
    await send(id, "이어서");
    expect(last(await idle(id)).state).toBe("done");
  }, 60_000);

  test("예약과 봇 설정은 이 PC의 파일에 있고, 저장소에는 폴더 경로와 허락 규칙이 가지 않는다", async () => {
    await pc.call(`/api/v1/bots/native/${bot.id}`, { projectPaths: [pc.dir], allowedTools: ["Bash(git status *)"] });
    const { schedule } = await pc.call(`/api/v1/bots/native/${bot.id}/schedules`, { title: "아침 점검", text: "상태를 알려 주세요", rule: { kind: "daily", time: "09:00", days: [] } });
    await pc.call(`/api/v1/bots/native/${bot.id}/schedules/${schedule.id}/run`, {});
    const list = await until(() => pc.call("/api/v1/chats"), (value) => value.items.some((item: { title: string; state: string }) => item.title.includes("아침 점검") && item.state === "idle"), "예약의 답");
    const chat = list.items.find((item: { title: string }) => item.title.includes("아침 점검"));
    expect((await read(chat.id)).thread.origin).toBe("schedule");
    const known = JSON.stringify((await pc.direct("/api/v1/chats")).data) + JSON.stringify(await (await fetch(`${pc.service.url}/api/v1/execution/bots`, { method: "POST", headers: { Authorization: `Bearer ${pc.service.token}`, "x-relay-device": pc.service.deviceId, "Content-Type": "application/json" }, body: "{}" })).json().catch(() => ({})));
    expect(known).not.toContain("git status");
    expect(known).not.toContain(path.basename(path.dirname(pc.dir)) + path.sep);
    expect(existsSync(path.join(pc.dir, "local", "bots.json"))).toBe(true);
  }, 60_000);

  test("터미널에서 만든 봇이 화면에 나오고, 블루프린트를 그 봇에게 전달하면 채팅과 전달 기록이 함께 끝난다", async () => {
    const made = await pc.cli(["bot", "add", "터미널 조수"]);
    expect(made.data.bot).toMatchObject({ name: "터미널 조수", level: "full" });
    expect((await pc.call("/api/v1/bots/native")).items.map((item: { name: string }) => item.name)).toContain("터미널 조수");
    const print = await pc.cli(["blueprint", "create", "--title", "점검 설계", "--goal", "상태를 살펴본다"]);
    await until(() => pc.direct("/api/v1/bots"), ({ data }) => data.items.some((item: { id: string }) => item.id.includes(made.data.bot.id)), "서버가 새 봇을 알기");
    const sent = await pc.cli(["blueprint", "send", print.data.item.id, "--bot", "터미널 조수"]);
    expect(sent.code, sent.stderr).toBe(0);
    const { delivery } = sent.data;
    const done = await until(async () => (await pc.direct("/api/v1/deliveries?limit=10")).data.items.find((item: { id: string }) => item.id === delivery.id), (item) => item?.state === "finished", "전달이 끝나기");
    const { threadId } = done.externalRef;
    const detail = await idle(threadId);
    expect(detail.thread.origin).toBe("delivery");
    expect(last(detail).text).toContain(`relay inbox reply ${delivery.id}`);
    expect(readdirSync(pc.dir).filter((name) => name.startsWith("relay.db"))).toEqual([]);
  }, 60_000);

  test("첨부한 파일: 중앙 서버에는 경로를 보내지 않고, 이 PC의 화면과 봇에게는 경로로 보인다", async () => {
    const upload = await pc.call("/api/v1/chats/uploads", { name: "메모.txt", type: "text/plain", data: Buffer.from("첨부 내용").toString("base64") });
    const attachment = { kind: "upload", id: upload.id, name: upload.name, path: upload.path, type: upload.type, size: upload.size };
    const sent = await pc.call<ChatDetailResponse>("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${bot.id}` }, text: "읽어 주세요", attachments: [attachment] });
    const detail = await idle(sent.thread.id);
    expect(detail.messages[0]!.attachments[0]!.path).toBe(attachment.path);
    expect(last(detail).text).toContain("메모.txt");
    expect(last(detail).text).toContain(attachment.path);
    const stored = (await pc.direct<ChatDetailResponse>(`/api/v1/chats/${sent.thread.id}`)).data.messages[0]!.attachments[0]!.path!;
    if (place === "local") expect(stored).toBe(attachment.path); else expect(stored).toStartWith("relay-device://");
    await pc.call(`/api/v1/chats/${sent.thread.id}/delete`, {});
    expect((await pc.raw(`/api/v1/chats/${sent.thread.id}`)).status).toBe(404);
    expect(existsSync(attachment.path)).toBe(false);
  }, 60_000);
});
