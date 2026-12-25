import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { BotScheduleView, ChatDetailResponse, ChatRoomDetail, NativeBotView } from "@relay/core";
import { HostedPc, until } from "./support/hosted";

const pad = (value: number) => String(value).padStart(2, "0");
/** 시험 프로그램은 UTC로 돌지만 띄운 서버와 명령은 이 PC의 시간대로 돈다. 일정은 그 시간대로 적는다. */
const offset = Number(Bun.spawnSync([process.execPath, "-e", "console.log(new Date().getTimezoneOffset())"]).stdout.toString());
const local = (at: number) => { const d = new Date(at - offset * 60_000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
/** 예약기가 스스로 한 번 도는 간격(15초)보다 넉넉한 시간. */
const TURN = 45_000;

type Run = { id: string; botId: string; threadId: string; kind: string; state: string };
/** 서버가 예약마다 적어 두는 장부의 한 칸(schedule-watch.ts). */
type Watched = { edited: number; through: number | null; pending: unknown[]; start: unknown };

/* 진짜 서버가 스스로 살펴 봇을 시작한다: Task의 칸, 대화방의 안건, 캘린더의 일정. 저장소는 진짜 데이터 서비스이고 에이전트 CLI만 가짜다. */
describe("이벤트 예약 (서버 저장소)", () => {
  const pc = new HostedPc("local");
  let bot: NativeBotView, other: NativeBotView, room = "";
  const runs = (): Run[] => { const at = path.join(pc.dir, "local", "runs"); return !existsSync(at) ? [] : readdirSync(at).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(path.join(at, name), "utf8")) as Run); };
  const schedules = async (): Promise<BotScheduleView[]> => (await pc.call(`/api/v1/bots/native/${bot.id}/schedules`)).items;
  const one = async (id: string) => (await schedules()).find((item) => item.id === id)!;
  const book = (): Record<string, Watched> => { try { return JSON.parse(readFileSync(path.join(pc.dir, "local", "schedule-events.json"), "utf8")).items; } catch { return {}; } };
  /** 서버가 이 예약의 첫 모습을 보아 둘 때까지 기다린다(명령으로 만든 예약은 다음에 살필 때 본다). */
  const watched = (id: string) => until(() => book()[id]?.through ?? null, (through) => through !== null, "처음 살피기", TURN);
  /**
   * 서버가 지금의 자료로 한 바퀴를 새로 살피고 찾은 일을 다 처리할 때까지 기다린다. 「더 시작하지 않는다」는 이 뒤에 본다.
   * 화면에서 예약을 저장하면 서버는 곧바로 살핀다. 그 저장을 본 바퀴는 장부에 저장한 때(edited)를 적고, 건넬 일이 있으면 pending과 start에 두었다가 시작하고 비운다.
   */
  const scan = async () => {
    const { schedule } = await pc.call(`/api/v1/bots/native/${bot.id}/schedules/${onTask.id}`, { title: onTask.title });
    await until(book, (items) => items[onTask.id]?.edited === schedule.updatedAt && Object.values(items).every((item) => !item.pending.length && !item.start), "한 바퀴 살피기", TURN);
  };
  const add = async (args: string[]) => (await pc.cli(["bot", "schedule", "add", bot.name, ...args])).data.schedule as BotScheduleView;
  const task = async (title: string, status?: string) => { const made = (await pc.cli(["task", "add", title, "--project", "relay", "--board"])).data.item.id as string; if (status) await pc.cli(["board", "place", made, "--status", status]); return made; };
  /** 예약의 채팅에 쌓인, 봇이 받은 말(사용자 쪽 글). */
  const said = async (id: string) => { const threadId = (await one(id)).threadId; return threadId ? (await pc.call<ChatDetailResponse>(`/api/v1/chats/${threadId}`)).messages.filter((item) => item.role === "user").map((item) => item.text) : []; };
  const rested = (id: string) => until(() => one(id), (item) => !item.running, "답이 끝나기", TURN);

  beforeAll(async () => {
    await pc.open();
    const make = async (name: string): Promise<NativeBotView> => (await pc.call("/api/v1/bots/native", { name, level: "work" })).bot;
    bot = await make("검토 봇"); other = await make("개발 봇");
    room = (await until(() => pc.raw<ChatRoomDetail>("/api/v1/chats/rooms", { name: "기획방", spaceId: null, hostBotId: bot.id, bots: [bot.id, other.id] }), (result) => result.status < 400, "대화방 만들기")).data.room.id;
  }, 90_000);
  afterAll(() => pc.close(), 30_000);

  test("명령의 옵션을 검사하고, 틀리면 만들지 않는다", async () => {
    for (const args of [["--on-task", "모름"], ["--on-task", "review", "--daily", "09:00"], ["--daily", "09:00", "--project", "relay"], ["--on-agenda", "done", "--agenda-room", "없는 방"], ["--before-event", "곧"], ["--on-task", "done", "--agenda-room", "기획방"]]) {
      const result = await pc.run(["bot", "schedule", "add", bot.name, ...args, "--text", "해 줘"]);
      expect([args.join(" "), result.code === 0]).toEqual([args.join(" "), false]);
    }
    expect(await schedules()).toEqual([]);
  }, 60_000);

  let onTask: BotScheduleView, onAgenda: BotScheduleView, onEvent: BotScheduleView;
  test("Task가 검토 칸으로 오거나, 방의 주제가 끝나거나, 일정이 다가오면 그 내용과 함께 봇을 시작한다", async () => {
    const before = await task("먼저 와 있던 일", "review");
    onTask = await add(["--on-task", "검토", "--project", "relay", "--text", "검토해 줘"]);
    onAgenda = await add(["--on-agenda", "done", "--agenda-room", "기획방", "--text", "회의록을 써 줘"]);
    onEvent = await add(["--before-event", "10m", "--text", "준비해 줘"]);
    expect([onTask.rule, onAgenda.rule, onEvent.rule]).toEqual([
      { kind: "event", on: { type: "task", statuses: ["review"], project: "relay" } }, { kind: "event", on: { type: "agenda", states: ["done"], room: { id: room, name: "기획방" } } }, { kind: "event", on: { type: "calendar", before: 10 } },
    ]);
    for (const item of [onTask, onAgenda, onEvent]) await watched(item.id);
    expect(runs()).toEqual([]);

    const moved = await task("로그인 고치기", "review"), elsewhere = (await pc.cli(["task", "add", "다른 프로젝트의 일", "--project", "etc", "--board"])).data.item.id as string;
    await pc.cli(["board", "place", elsewhere, "--status", "review"]);
    const agenda = (await pc.call<ChatRoomDetail>(`/api/v1/chats/rooms/${room}/agendas`, { title: "출시 범위" })).agendas.at(-1)!;
    await pc.call(`/api/v1/chats/rooms/${room}/agendas/${agenda.id}/close`, { result: "로그인만 낸다" });
    await pc.cli(["event", "add", "출시 회의", "--start", local(Date.now() + 6 * 60_000)]);

    for (const item of [onTask, onAgenda, onEvent]) { await until(() => one(item.id), (value) => value.threadId !== null, "봇이 시작하기", TURN); await rested(item.id); }
    const [first] = await said(onTask.id);
    expect(first).toContain("검토해 줘"); expect(first).toContain(`Task 「로그인 고치기」: 검토 칸으로 옮겨졌습니다 · 프로젝트 relay · ID ${moved}`);
    expect(first).not.toContain(before); expect(first).not.toContain(elsewhere);
    expect((await said(onAgenda.id))[0]).toContain(`주제 #${agenda.number} 「출시 범위」: 끝났습니다 · 대화방 「기획방」 · 결과: 로그인만 낸다`);
    expect((await said(onEvent.id))[0]).toMatch(/일정 「출시 회의」: .* · 시작 \d분 전입니다/);
    // 다시 살펴도 이미 건넨 일로는 시작하지 않는다.
    await scan();
    expect(runs().map((run) => [run.kind, run.state])).toEqual([["schedule", "done"], ["schedule", "done"], ["schedule", "done"]]);
    expect(await one(onTask.id)).toMatchObject({ enabled: true, nextAt: null, lastError: null, waiting: { count: 0 } });
  }, 180_000);

  test("Relay가 꺼져 있던 동안의 일은 다시 켜지면 한 번만 건넨다", async () => {
    await pc.stop();
    const moved = (await pc.cli(["task", "add", "꺼진 동안 끝낸 일", "--project", "relay", "--board"])).data.item.id as string;
    await pc.cli(["board", "place", moved, "--status", "review"]);
    await pc.start();
    await until(() => said(onTask.id), (list) => list.some((text) => text.includes(moved)), "다시 켜진 뒤 시작하기", TURN);
    await rested(onTask.id);
    await pc.stop(); await pc.start();
    await scan();
    expect((await said(onTask.id)).filter((text) => text.includes(moved))).toHaveLength(1);
    expect(runs()).toHaveLength(4);
  }, 180_000);

  test("그 예약의 차례가 스스로 옮긴 Task로는 다시 시작하지 않고, 사람이 옮긴 것으로는 시작한다", async () => {
    await pc.cli(["bot", "schedule", "edit", onTask.id, "--text", "#slow 검토하고 다음 일을 올려 줘"]);
    const first = await task("사람이 올린 일", "review"), mine = await task("봇이 올릴 일", "doing");
    await scan();
    const run = (await until(() => runs().find((item) => item.state === "running"), (item) => Boolean(item), "봇이 시작하기", TURN))!, inside = { RELAY_BOT_ID: bot.id, RELAY_RUN_ID: run.id, RELAY_CHAT_ID: run.threadId };
    await pc.cli(["board", "place", mine, "--status", "review"], inside);
    await pc.raw(`/api/v1/chats/${run.threadId}/stop`, {}); await rested(onTask.id);
    await scan();
    expect(runs()).toHaveLength(5); expect((await said(onTask.id)).at(-1)).toContain(first);

    await pc.cli(["bot", "schedule", "edit", onTask.id, "--text", "검토해 줘"]);
    const next = await task("사람이 또 올린 일", "review");
    await scan();
    await until(() => said(onTask.id), (list) => list.some((text) => text.includes(next)), "봇이 시작하기", TURN); await rested(onTask.id);
    expect((await said(onTask.id)).join("\n")).not.toContain(mine);
    await pc.cli(["bot", "schedule", "edit", onTask.id, "--disable"]);
  }, 180_000);

  test("대화방에서 도는 예약은 답을 방에 쌓고, 자기가 연 주제로는 다시 시작하지 않는다", async () => {
    const opened = await add(["--on-agenda", "open", "--room", "기획방", "--text", "자료를 모아 줘"]);
    await scan(); await watched(opened.id);
    const count = runs().length;
    const { agendas } = await pc.call<ChatRoomDetail>(`/api/v1/chats/rooms/${room}/agendas`, { title: "요금제" }), agenda = agendas.at(-1)!;
    await scan();
    const read = () => pc.call<ChatRoomDetail>(`/api/v1/chats/rooms/${room}`);
    const detail = await until(read, (value) => value.messages.some((item) => item.role === "bot" && item.state === "done"), "방의 답", TURN);
    expect(JSON.stringify(detail.messages)).toContain(`주제 #${agenda.number} 「요금제」: 열렸습니다`);
    await scan(); await scan();
    expect(runs()).toHaveLength(count + 1);
    expect((await read()).agendas.length).toBeLessThanOrEqual(agendas.length + 1);
  }, 180_000);

  test("제외한 Task의 일은 그 봇에게 건네지 않는다", async () => {
    await pc.cli(["bot", "schedule", "edit", onTask.id, "--enable"]); await scan();
    const secret = (await pc.cli(["task", "add", "가린 일", "--project", "relay", "--board"])).data.item.id as string;
    await pc.call(`/api/v1/bots/native/${bot.id}/access`, { add: [{ kind: "task", id: secret }] });
    const count = runs().length;
    await pc.cli(["board", "place", secret, "--status", "review"]);
    await scan();
    expect(runs()).toHaveLength(count);
    // 같은 예약이 가리지 않은 일은 건네고, 거기에 가린 일이 섞이지 않는다.
    const open = await task("보이는 일", "review");
    await scan(); await rested(onTask.id);
    const last = (await said(onTask.id)).at(-1);
    expect(runs()).toHaveLength(count + 1);
    expect(last).toContain(open); expect(last).not.toContain(secret);
  }, 120_000);
});
