import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ChatDetailResponse, ChatRoomDetail, ChatMessage, ChatPreviewResponse, ChatReceipt, ChatSpaceResponse, ChatSpacesResponse, ChatTargetsResponse, NativeBotEngine, NativeBotView } from "@relay/core";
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
  const turn = async (id: string, text: string, engine: NativeBotEngine, botId?: string) => {
    const body = { text, attachments: [], expectedRouteVersion: (await read(id)).thread.routeVersion!, target: { engine, model: null, effort: null, ...(botId ? { botId } : {}) }, handoff: { mode: "auto" } };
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
    expect(last(first).activity?.guide).toMatchObject({ memory: true, bot: 0, room: 0, project: 0 });
    expect(first.thread).toMatchObject({ origin: "manual", activeEngine: "claude", routingVersion: 1, pendingTurn: null, deviceId: pc.service.deviceId });

    await send(id, "초록으로 바꿔 주세요");
    const resumed = last(await idle(id)).text;
    expect(resumed).toEndWith("[현재 요청]\n초록으로 바꿔 주세요");
    expect(resumed).not.toContain("빨간 단추는 쓰지 마세요");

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

  test("스페이스: 작업 디렉토리에서 띄우고 지침과 기억은 봇의 집 폴더에 둔다. 쓸 수 없는 폴더에서는 실행하지 않는다", async () => {
    const work = path.join(pc.dir, "work-repo");
    mkdirSync(work);
    writeFileSync(path.join(work, "AGENTS.md"), "프로젝트 지침\n");
    const dev = (await pc.call("/api/v1/bots/native", { name: "개발 봇", level: "full" })).bot as NativeBotView;
    const { space } = await pc.call<ChatSpaceResponse>("/api/v1/chats/spaces", { name: "릴레이", workDir: work, bots: [dev.id, bot.id] });
    expect(space).toMatchObject({ name: "릴레이", workDir: work, workDirName: "work-repo", deviceId: pc.service.deviceId });
    expect(space.bots.map((item) => item.name)).toEqual(["개발 봇", "조수"]);
    expect((await pc.call<ChatSpacesResponse>("/api/v1/chats/spaces")).items.map((item) => item.workDir)).toEqual([work]);
    // 중앙 서버에는 폴더 이름과 이 PC만 푸는 참조만 간다.
    const stored = (await pc.direct<ChatSpacesResponse>("/api/v1/chats/spaces")).data.items[0]!;
    if (place === "central") expect(stored.workDir).toMatch(/^relay-device:\/\//); else expect(stored.workDir).toBe(work);
    // 없는 폴더는 작업 디렉토리로 받지 않는다.
    expect((await pc.raw("/api/v1/chats/spaces", { name: "없는 곳", workDir: path.join(pc.dir, "nowhere"), bots: [] })).data).toMatchObject({ error: { code: "WORKDIR_UNUSABLE" } });

    // 스페이스는 봇의 권한을 넓히지 않는다: 프로젝트 폴더에 이 폴더가 없는 작업 수준 봇은 고를 수 없다.
    const targets = await pc.call<ChatTargetsResponse>(`/api/v1/chats/spaces/${space.id}/targets`);
    expect(targets.space).toMatchObject({ id: space.id, workDir: work });
    const helper = targets.bots!.find((item) => item.botId === bot.id)!, developer = targets.bots!.find((item) => item.botId === dev.id)!;
    expect(helper.available).toBe(false);
    expect(helper.reason).toContain("프로젝트 폴더");
    expect(developer.available).toBe(true);
    expect(developer.choices.filter((item) => item.available).map((item) => item.engine).sort()).toEqual(["antigravity", "claude", "codex", "grok"]);

    const real = realpathSync(work), home = path.join(pc.dir, "bots", dev.id);
    const started = await pc.call<ChatDetailResponse>("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${dev.id}` }, text: "#where 어디인가요", spaceId: space.id });
    const id = started.thread.id;
    const first = await idle(id);
    expect(first.thread.spaceId).toBe(space.id);
    expect(last(first)).toMatchObject({ state: "done", engine: "claude", botId: dev.id, botName: "개발 봇" });
    // Claude Code는 작업 디렉토리에서 뜨고, 집 폴더를 더해 그 지침을 읽는다. 작업 위치를 입력에 중복하지 않는다.
    expect(last(first).text).toContain(`[cwd:${real}]`);
    expect(last(first).text).toContain(`[add-dir:${home}]`);
    expect(last(first).text).toContain("[md:1] [note:yes]");
    expect(last(first).text).toContain("#where 어디인가요 [cwd:");
    expect(last(first).text).not.toContain("지금 작업 폴더");
    expect(readFileSync(path.join(home, "CLAUDE.md"), "utf8")).toContain("개발 봇");

    // 같은 봇을 Codex로 부르면 작업 디렉토리에서 열고, 집 폴더의 지침을 말머리에 실어 보낸다.
    await turn(id, "#where 코덱스는요", "codex", dev.id);
    const second = await idle(id);
    expect(last(second)).toMatchObject({ state: "done", engine: "codex", botId: dev.id });
    expect(last(second).text).toContain(`[cwd:${real}]`);
    expect(last(second).text).toContain("지금 작업 폴더");
    expect(last(second).text).toContain("내장 봇 「개발 봇」");
    await turn(id, "#where 안티그래비티 #steer", "antigravity", dev.id);
    const live = await until(() => read(id), detail => last(detail)?.activity?.open === true && detail.thread.pendingTurn?.state === "accepted", "스페이스 추가 입력");
    const { turnId, runId } = live.thread.pendingTurn!;
    await pc.call("/api/v1/chats/" + id + "/messages", { text: "같은 실행에서 확인", intent: "steer", turnId, runId, requestId: requestId() });
    const agy = last(await idle(id));
    expect(agy).toMatchObject({ turnId, engine: "antigravity", state: "done" });
    expect(agy.text).toContain("[cwd:" + real + "]");
    expect(agy.text).toContain("내장 봇 「개발 봇」");
    expect(agy.text).toContain("같은 실행에서 확인");
    expect(existsSync(path.join(work, ".agents", "hooks.json"))).toBe(false);

    // 작업 디렉토리의 지침 파일은 그대로다. 봇의 지침 파일을 거기에 만들지 않는다.
    expect(readFileSync(path.join(work, "AGENTS.md"), "utf8")).toBe("프로젝트 지침\n");
    expect(existsSync(path.join(work, "CLAUDE.md"))).toBe(false);
    expect(existsSync(path.join(work, "SOUL.md"))).toBe(false);

    // 폴더가 옮겨지면 보내기 전에 알리고, 보내도 다른 폴더에서 실행하지 않는다.
    renameSync(work, path.join(pc.dir, "moved-repo"));
    const gone = await pc.call<ChatTargetsResponse>(`/api/v1/chats/${id}/targets`);
    expect(gone.space?.workDirIssue).toMatchObject({ kind: "missing" });
    expect(gone.bots!.every((item) => !item.available)).toBe(true);
    await turn(id, "#where 지금은요", "codex", dev.id);
    const third = await idle(id);
    expect(last(third)).toMatchObject({ state: "failed" });
    expect(last(third).error).toContain("찾을 수 없습니다");
    expect(last(third).error).toContain("다른 폴더에서는 실행하지 않았습니다");
    expect(last(third).error).not.toContain(pc.dir);

    // 작업 디렉토리를 풀면 봇의 집 폴더에서 새 세션으로 시작한다.
    await pc.call<ChatSpaceResponse>(`/api/v1/chats/spaces/${space.id}`, { workDir: null });
    await turn(id, "#where 집에서요", "claude", dev.id);
    const fourth = await idle(id);
    expect(last(fourth)).toMatchObject({ state: "done", engine: "claude" });
    expect(last(fourth).text).toContain(`[cwd:${realpathSync(home)}]`);
    expect(last(fourth).text).toContain("[add-dir:] ");
    expect(last(fourth).text).toContain("[note:no]");

    // 이미지는 화면이 자른 PNG를 받아 작은 WebP로 줄여 저장소에 둔다.
    const icon = readFileSync(path.join(import.meta.dir, "../src/web/public/icons/providers/openai.png"));
    const pictured = (await pc.call<ChatSpaceResponse>(`/api/v1/chats/spaces/${space.id}`, { image: icon.toString("base64") })).space;
    const image = await pc.call<{ version: string; data: string }>(`/api/v1/chats/spaces/${space.id}/image`);
    expect(image.version).toBe(pictured.image!);
    const info = await new Bun.Image(Buffer.from(image.data, "base64")).metadata();
    expect(info.format).toBe("webp");
    expect(Math.max(info.width, info.height)).toBeLessThanOrEqual(256);
    expect((await pc.raw(`/api/v1/chats/spaces/${space.id}`, { image: Buffer.from("<svg/>").toString("base64") })).status).toBe(400);
    expect((await pc.call<ChatSpaceResponse>(`/api/v1/chats/spaces/${space.id}`, { image: null })).space.image).toBeUndefined();

    // 미분류로 빼고, 스페이스를 지운다.
    expect((await pc.call<ChatDetailResponse>(`/api/v1/chats/${id}/space`, { spaceId: null })).thread.spaceId ?? null).toBeNull();
    expect(await pc.call(`/api/v1/chats/spaces/${space.id}/delete`, {})).toMatchObject({ deleted: true, moved: 0 });
    expect((await pc.call<ChatSpacesResponse>("/api/v1/chats/spaces")).items).toEqual([]);
  }, 90_000);

  test("장시간 채팅에서 앞서 보낸 글은 추가 입력과 최종 보고 뒤에도 같은 자리에 남는다", async () => {
    const { thread: { id } } = await start("#longprogress 검토");
    const live = await until(() => read(id), (detail) => last(detail).activity?.open === true && last(detail).activity?.tools === 1, "첫 진행 글");
    const { turnId, runId } = live.thread.pendingTurn!;
    const more = (text: string) => pc.call(`/api/v1/chats/${id}/messages`, { text, intent: "steer", turnId, runId, requestId: requestId() });
    await more("중간 보고");
    const working = await until(() => read(id), (detail) => last(detail).activity?.tools === 1670, "긴 작업 진행");
    const notes = last(working).activity?.earlierNotes;
    expect(notes?.map((item) => item.text)).toEqual(["살펴보겠습니다.", "중간 검토를 마쳤습니다."]);
    await more("마무리");
    const done = await idle(id);
    expect(last(done).state).toBe("done");
    expect(last(done).activity?.earlierNotes).toEqual(notes);
    expect(done.messages.slice(1, 3).map((row) => row.activity?.steer?.afterSteps)).toEqual([2, 1672]);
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

    // 에이전트의 질문: 허락의 꼴로는 닫지 못하고, 고른 선택지의 원문이 에이전트에 한 번 닿는다.
    const question = await start("#question #count 색을 골라 주세요");
    const opened = await until(() => read(question.thread.id), (detail) => Boolean(detail.messages.at(-1)?.activity?.asks?.length), "질문을 묻기");
    const card = opened.messages.at(-1)!.activity!.asks![0]!;
    expect(card).toMatchObject({ kind: "question", questions: [{ id: "q1", question: "어느 색으로 할까요?", allowOther: true, options: [{ id: "o1", label: "파랑" }, { id: "o2", label: "빨강" }] }] });
    expect(card.id).toMatch(/^ask_[0-9a-f]{32}$/);
    expect(opened.thread.asking).toBe(true);
    const answerTo = `/api/v1/chats/${question.thread.id}/answer`, pending = opened.thread.pendingTurn!;
    expect((await pc.raw(answerTo, { ask: card.id, answer: "allow" })).status).toBe(409);
    expect((await pc.raw(answerTo, { ask: card.id, kind: "question", answers: { q1: { optionIds: ["o9"] } } })).status).toBe(409);
    expect((await pc.raw(answerTo, { ask: card.id, kind: "question", answers: { q1: { optionIds: ["o2"] } }, turnId: pending.turnId, runId: "run_old" })).status).toBe(409);
    const answered = await pc.call<ChatDetailResponse>(answerTo, { ask: card.id, kind: "question", answers: { q1: { optionIds: ["o2"] } }, turnId: pending.turnId, runId: pending.runId });
    expect(last(answered).activity?.asks ?? []).toEqual([]);
    expect((await pc.raw(answerTo, { ask: card.id, kind: "question", cancelled: true })).status).toBe(409);
    const chosen = await idle(question.thread.id);
    expect(last(chosen).text).toContain("[답:빨강]");
    expect(last(chosen).text).toContain("[응답:req_q×1]");
    expect(last(chosen).activity?.denials).toBeUndefined();

    // 건너뛰면 답 없이 이어 가고, 거부된 것으로 세지 않는다.
    const skipped = await start("#question 색을 골라 주세요");
    const again = await until(() => read(skipped.thread.id), (detail) => Boolean(detail.messages.at(-1)?.activity?.asks?.length), "질문을 묻기");
    await pc.call(`/api/v1/chats/${skipped.thread.id}/answer`, { ask: again.messages.at(-1)!.activity!.asks![0]!.id, kind: "question", cancelled: true });
    const passed = await idle(skipped.thread.id);
    expect(last(passed).text).toContain("[답:없음]");
    expect(last(passed).activity?.denials).toBeUndefined();
    expect(passed.thread.asking).toBeUndefined();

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

test("다른 PC 봇의 구독 사용량은 실행 PC에서만 읽는다", async () => {
  const viewer = new HostedPc("central"), owner = new HostedPc("central", undefined, true);
  try {
    await viewer.open();
    await owner.open(viewer);
    const native = "/api/v1/bots/native";
    const { bot } = await owner.call(native, { name: "원격 조수", engine: "codex" });
    await until(() => viewer.call(native), data => data.items.some((b: NativeBotView) => b.id === bot.id && b.peer?.id === owner.service.deviceId), "원격 봇 연결");
    const local = native + "/usage?engine=codex";
    const remote = local + "&botId=" + bot.id + "&owner=" + owner.service.deviceId;
    expect((await viewer.call(local)).usage.windows).toEqual([]);
    expect((await viewer.call(remote)).usage.windows.map((w: { ratio: number }) => w.ratio)).toEqual([0.06, 0.02]);
    expect((await viewer.raw(remote.replace(owner.service.deviceId, viewer.service.deviceId))).status).toBeGreaterThanOrEqual(400);
    expect((await viewer.raw(remote + "&account=other")).status).toBe(400);
    expect((await viewer.call(local)).usage.windows).toEqual([]);
  } finally { await owner.close(); await viewer.close(); }
}, 60000);

test("다른 PC에 봇을 만들고, 그 PC의 모델을 읽고 에이전트를 바꾼다", async () => {
  // 보는 PC에는 쓸 수 있는 에이전트가 없다. 목록이 어느 PC의 것인지 드러난다.
  const viewer = new HostedPc("central", { enabled: false }), owner = new HostedPc("central");
  try {
    await viewer.open();
    await owner.open(viewer);
    const native = "/api/v1/bots/native", at = `owner=${owner.service.deviceId}`;
    const seen = await until(() => viewer.call(native), (data) => data.pcs?.length === 1, "다른 PC 연결");
    expect(seen.engines.some((item: { ok: boolean }) => item.ok)).toBe(false);
    expect(seen.pcs[0]).toMatchObject({ id: owner.service.deviceId, name: "두 번째 PC" });
    expect(seen.pcs[0].engines.find((item: { engine: string }) => item.engine === "codex").ok).toBe(true);

    // 만든 봇은 고른 PC에만 있다.
    const { bot } = await viewer.call(`${native}?${at}`, { name: "원격 개발", engine: "claude", level: "work", projectPaths: [owner.dir] });
    expect(bot.peer).toEqual({ id: owner.service.deviceId, name: "두 번째 PC", ready: true });
    expect((await owner.call(native)).items.map((item: NativeBotView) => [item.id, item.projectPaths, item.peer])).toEqual([[bot.id, [owner.dir], undefined]]);
    expect(existsSync(path.join(owner.dir, "bots", bot.id))).toBe(true);
    expect(existsSync(path.join(viewer.dir, "bots", bot.id))).toBe(false);
    expect((await viewer.call(native)).items.map((item: NativeBotView) => item.id)).toEqual([bot.id]);

    // 모델 목록은 봇이 도는 PC의 것이다.
    const [mine, theirs, direct] = await Promise.all([viewer.call(`${native}/engines?engine=claude`), viewer.call(`${native}/engines?engine=claude&${at}`), owner.call(`${native}/engines?engine=claude`)]);
    expect(mine.engines[0].error).toContain("꺼져 있습니다");
    expect(theirs).toEqual(direct);

    // 에이전트와 모델을 바꾼다. 바꾸기 전에 달라질 도구를 그 PC에서 확인한다.
    expect((await viewer.call(`${native}/inventory?${at}`, { action: "effective", botId: bot.id, engine: "codex" })).blocked).toEqual([]);
    const changed = (await viewer.call(`${native}/${bot.id}?${at}`, { switchEngine: "codex", model: "gpt-test", effort: "high" })).bot;
    expect(changed).toMatchObject({ engine: "codex", model: "gpt-test", effort: "high", peer: { id: owner.service.deviceId } });
    expect((await owner.call(`${native}/${bot.id}`)).bot).toMatchObject({ engine: "codex", model: "gpt-test", effort: "high" });

    // 도구 설치·배정은 넘기지 않고, 모르는 PC를 짚으면 어디에도 만들지 않는다.
    expect((await viewer.raw(`${native}/inventory?${at}`, { action: "list" })).status).toBe(403);
    expect((await viewer.raw(`${native}?owner=dev_unknown`, { name: "갈 곳 없음" })).status).toBe(404);
    await owner.stop();
    expect((await viewer.raw(`${native}?${at}`, { name: "꺼진 PC" })).status).toBe(404);
    expect((await viewer.call(native)).items).toEqual([]);
  } finally { await owner.close(); await viewer.close(); }
}, 60000);

test("기기 통합: 두 Relay에서 목록·설정·채팅과 Messenger 실행을 공유한다", async () => {
  const a = new HostedPc("central"), b = new HostedPc("central");
  try {
    await a.open();
    await b.open(a);
    const native = "/api/v1/bots/native", chats = "/api/v1/chats";
    const first = (await a.call(native, { name: "기획" })).bot as NativeBotView;
    const other = (await b.call(native, { name: "개발" })).bot as NativeBotView;
    const list = () => a.call<{ items: NativeBotView[] }>(native);
    const { items } = await until(list, (data) => data.items.length === 2, "다른 PC의 봇 등록");
    expect(items.find((item) => item.id === other.id)?.peer?.id).toBe(b.service.deviceId);
    const owner = `${native}/${other.id}?owner=${b.service.deviceId}`;
    expect((await a.raw(`${native}/${other.id}`, { name: "PC 미지정" })).status).toBe(404);
    await a.call(owner, { name: "개발 담당" });
    expect((await b.call(`${native}/${other.id}`)).bot.name).toBe("개발 담당");
    expect((await a.raw(`${native}/${first.id}?owner=${b.service.deviceId}`, { name: "잘못된 PC" })).status).toBe(409);
    const target = { adapterId: "native", targetId: `native:${other.id}` };
    const browser = await a.direct(`/api/v1/pcs/${a.service.deviceId}/chats/bots`);
    expect(browser.data.items.some((bot: { id: string }) => bot.id === target.targetId)).toBe(true);
    const data = readFileSync(path.resolve("src/web/public/icons/mobile/app-192.png"));
    const uploaded = await a.call(chats + "/uploads", { name: "image.png", type: "image/png", data: data.toString("base64") });
    const attachments = [{ kind: "image", name: uploaded.name, path: uploaded.path, type: uploaded.type, size: uploaded.size }];
    const { thread } = await a.call(chats, { target, text: "다른 PC에서 처리", attachments });
    const reply = await until(() => a.call<ChatDetailResponse>(`${chats}/${thread.id}`), (d) => d.thread.state !== "working", "원격 봇 응답");
    expect(reply.thread.deviceId).toBe(b.service.deviceId);
    const copied = path.join(b.dir, "chat-uploads", uploaded.id.slice(0, 2), uploaded.id + "-image.png");
    expect(reply.messages.at(-1)?.text).toContain(copied);
    expect(readFileSync(copied).equals(data)).toBe(true);
    expect(reply.messages.at(-1)?.deviceId).toBe(b.service.deviceId);
    const image = await fetch("http://127.0.0.1:" + a.port + "/api/v1/files/content?path=" + encodeURIComponent(copied) + "&device=" + b.service.deviceId);
    expect(image.status).toBe(200);
    expect(Buffer.from(await image.arrayBuffer()).equals(data)).toBe(true);
    const preview = await fetch("http://127.0.0.1:" + b.port + "/api/v1/chats/uploads/" + uploaded.id + "?device=" + a.service.deviceId);
    expect(preview.status).toBe(200);
    expect(Buffer.from(await preview.arrayBuffer()).equals(data)).toBe(true);
    await b.call("/api/v1/devices/rename", { name: "집 PC" });
    expect((await b.call("/api/v1/health")).remote.deviceName).toBe("집 PC");
    expect((await list()).items.find(item => item.id === other.id)?.peer?.name).toBe("집 PC");
    expect(reply.messages.at(-1)?.state).toBe("done");
    expect((await a.call(chats)).items[0].id).toBe(thread.id);

    const { room } = await a.call(`${chats}/rooms`, { name: "협업", spaceId: null, hostBotId: first.id, bots: [other.id] });
    const roomPath = `${chats}/rooms/${room.id}`;
    await b.call(`${roomPath}/messages`, { requestId: requestId(), text: "각자 답변", attachments: [], to: [first.id, other.id] });
    const replies = await until(async () => (await a.call<ChatRoomDetail>(roomPath)).messages.filter((m) => m.role === "bot"), (rows) => rows.length === 2 && rows.every((m) => m.state === "done"), "두 PC의 응답");
    expect(new Set(replies.map((m) => m.botId))).toEqual(new Set([first.id, other.id]));
    await b.stop();
    expect((await list()).items.map((item) => item.id)).toEqual([first.id]);
    expect((await a.call(`${chats}/${thread.id}`)).messages.at(-1)?.state).toBe("done");
  } finally {
    await b.close();
    await a.close();
  }
}, 90000);
