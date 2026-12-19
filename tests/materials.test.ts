import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { hiddenNoteIds, mergeMaterials, openMaterials, parseMaterialRulePatch, patchMaterials, type ChatDetailResponse, type ChatRoomDetail, type MaterialAccessResponse, type NativeBotView, type NoteItem } from "@relay/core";
import { botMaterials, setMaterials } from "../src/bots/native/materials";
import { cleanup, temporary } from "./helpers";
import { HostedPc, until } from "./support/hosted";

describe("자료 접근의 정함", () => {
  test("모든 봇의 정함과 봇마다의 정함은 겹쳐서, 어느 한쪽에서 막은 것은 막힌다", () => {
    const all = patchMaterials(openMaterials(), { add: [{ kind: "note", id: "n1" }], remove: false });
    const bot = patchMaterials(openMaterials(), { add: [{ kind: "note", id: "n1" }, { kind: "task", id: "t1" }], edit: false });
    expect(mergeMaterials(all, bot)).toEqual({ excluded: [{ kind: "note", id: "n1" }, { kind: "task", id: "t1" }], edit: false, remove: false });
    expect(patchMaterials(bot, { drop: [{ kind: "note", id: "n1" }] })).toEqual({ excluded: [{ kind: "task", id: "t1" }], edit: false, remove: true });
  });

  test("제외한 폴더 아래는 깊이와 순서에 상관없이 모두 숨는다", () => {
    const note = (id: string, parentId: string | null) => ({ id, parentId }) as NoteItem;
    const items = [note("deep", "child"), note("child", "top"), note("top", null), note("open", null), note("loop-a", "loop-b"), note("loop-b", "loop-a")];
    expect([...hiddenNoteIds(items, [{ kind: "folder", id: "top" }])].sort()).toEqual(["child", "deep", "top"]);
    expect([...hiddenNoteIds(items, [{ kind: "note", id: "open" }])]).toEqual(["open"]);
  });

  test("모르는 항목과 빈 요청은 받지 않고, 읽지 못하는 정함은 열어 두지 않는다", () => {
    for (const body of [{}, { edit: "off" }, { add: [{ kind: "file", id: "x" }] }, { add: [{ kind: "note", id: "../x" }] }, { excluded: [] }]) expect(() => parseMaterialRulePatch(body)).toThrow();
    const dir = temporary();
    try {
      setMaterials(dir, "bot_0123456789ab", { edit: false });
      expect(botMaterials(dir, "bot_0123456789ab").edit).toBe(false);
      writeFileSync(path.join(dir, "local", "materials.json"), "{ 깨진 글");
      expect(() => botMaterials(dir, "bot_0123456789ab")).toThrow("자료 접근 설정");
    } finally { cleanup(dir); }
  });
});

/* 봇의 차례 안에서 부른 relay는 RELAY_BOT_ID를 물려받는다. 제외한 자료는 어느 명령에도 나오지 않아야 한다. */
describe("봇에게서 제외한 자료", () => {
  const pc = new HostedPc("local");
  let asked: NativeBotView, other: NativeBotView;
  let secretFolder = "", secretNote = "", openNote = "", secretTask = "", openTask = "", secretEvent = "", openEvent = "", secretPrint = "", mixedPrint = "", openPrint = "";
  const SECRET = /연봉|제타비밀|숨긴/;
  const inside = (bot: NativeBotView) => ({ RELAY_BOT_ID: bot.id });
  const as = (bot: NativeBotView, ...args: string[]) => pc.run(args, inside(bot));
  const access = (...args: string[]) => pc.cli(["bot", "access", ...args]);

  beforeAll(async () => {
    await pc.open();
    const make = async (name: string): Promise<NativeBotView> => (await pc.call("/api/v1/bots/native", { name, level: "full" })).bot;
    asked = await make("외부 조수"); other = await make("내부 조수");
    const wrote = async (folder: string, title: string, body: string) => (await pc.cli(["memo", "write", "--path", folder, "--title", title, "--body", body])).data.noteId as string;
    secretNote = await wrote("인사/숨긴 자료", "연봉 협상", "제타비밀 협상 전략과 회의 기록");
    openNote = await wrote("업무", "회의 기록", "모두가 보는 회의 기록 [[연봉 협상]]");
    const notes = (await pc.direct("/api/v1/notes")).data.items as NoteItem[];
    secretFolder = notes.find((item) => item.kind === "folder" && item.name === "인사")!.id;
    const task = async (title: string, note: string) => (await pc.cli(["task", "add", title, "--memo", `${title}의 내용`, "--note", note, "--board"])).data.item.id as string;
    secretTask = await task("연봉표 정리", openNote); openTask = await task("회의록 정리", secretNote);
    const event = async (title: string) => (await pc.cli(["event", "add", title, "--start", "2026-12-20T10:00"])).data.item.id as string;
    secretEvent = await event("연봉 면담"); openEvent = await event("주간 회의");
    const print = async (title: string, ...args: string[]) => (await pc.cli(["blueprint", "create", "--title", title, "--goal", `${title}을 한다`, ...args])).data.item.id as string;
    secretPrint = await print("연봉 설계"); mixedPrint = await print("섞인 설계", "--must", secretNote); openPrint = await print("열린 설계", "--must", openNote);
    const result = await access(asked.name, "--exclude", `folder:${secretFolder.slice(0, 8)}`, "--exclude", `task:${secretTask}`, "--exclude", `event:${secretEvent}`, "--exclude", `blueprint:${secretPrint}`);
    expect(result.data.rule.excluded.map((item: { id: string }) => item.id)).toEqual([secretFolder, secretTask, secretEvent, secretPrint]);
  }, 90_000);
  afterAll(() => pc.close(), 30_000);

  test("봇의 메모 첨부가 데이터 서비스를 거쳐 본문과 파일에 같은 그림을 저장한다", async () => {
    const png = path.join(pc.dir, "preview.png");
    writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
    const note = (await as(asked, "memo", "write", "--title", "그림", "--body", "시안", "--path", "첨부")).data;
    const image = (await as(asked, "memo", "attach", "--note", note.noteId, "--image", png)).data;
    expect(image.action).toBe("appended");
    const file = (await as(asked, "memo", "attach", "--folder", image.folderId, "--file", png)).data;
    expect(file).toMatchObject({ action: "created", sha256: image.sha256 });
    expect((await as(asked, "memo", "--find", note.noteId)).data.item.body).toContain("/api/v1/notes/images/" + image.sha256);
    expect((await as(asked, "memo", "--find", file.noteId)).data.item.file.blob).toBe(image.sha256);
  }, 60_000);

  test("메모 첨부 시 숨긴 대상과 수정 권한을 파일 읽기 전에 검사한다", async () => {
    const attach = (...args: string[]) => as(asked, "memo", "attach", ...args);
    for (const args of [["--note", secretNote, "--image", "missing.png"], ["--folder", secretFolder, "--file", "missing.pdf"], ["--note", openNote, "--link", secretNote]]) {
      expect((await attach(...args)).data.error.code).toBe("NOTE_NOT_FOUND");
    }
    const folder = (await as(asked, "memo", "--find", openNote)).data.item.parentId;
    await access(asked.name, "--edit", "off");
    try {
      expect((await attach("--folder", folder, "--file", "missing.pdf")).data.error.code).toBe("FORBIDDEN");
      expect((await attach("--note", openNote, "--image", "missing.png")).data.error.code).toBe("FORBIDDEN");
    } finally { await access(asked.name, "--edit", "on"); }
  }, 60_000);

  test("메모·검색·그래프에 나오지 않고, 정한 봇이 아니면 그대로 보인다", async () => {
    for (const args of [["memo", "--list"], ["memo", "--search", "회의 기록"], ["memo", "--search", "제타비밀"], ["graph", "context", "회의 기록 협상"], ["graph", "map"], ["graph", "export"], ["embed", "cards", "--limit", "100"]]) {
      const result = await as(asked, ...args);
      expect(result.code, `${args.join(" ")}: ${result.stderr}`).toBe(0);
      expect(result.stdout, args.join(" ")).not.toContain(secretNote);
      // 검색은 물은 말을 그대로 되돌려 주므로 빼고 본다.
      expect(JSON.stringify({ ...result.data, query: "" }), args.join(" ")).not.toMatch(/제타비밀|숨긴 자료/);
    }
    expect((await as(asked, "memo", "--list")).stdout).toContain(openNote);
    expect((await as(asked, "memo", "--find", secretNote)).code).toBe(3);
    expect((await as(asked, "graph", "neighbors", secretNote)).code).toBe(3);
    expect((await as(asked, "graph", "path", openNote, secretNote)).code).toBe(3);
    expect((await as(asked, "notes", "export", path.join(pc.dir, "out.json"))).data.error.code).toBe("FORBIDDEN");
    for (const result of [await as(other, "memo", "--find", secretNote), await pc.run(["memo", "--find", secretNote])]) expect(result.stdout).toContain(secretNote);
  }, 120_000);

  test("Task·보드·일정·블루프린트에 나오지 않는다", async () => {
    for (const args of [["task", "list", "--all"], ["board"], ["task", "next"], ["event", "list", "--from", "2026-12-01", "--to", "2026-12-31"], ["blueprint", "list"], ["loop"]]) {
      const result = await as(asked, ...args);
      expect(result.code, `${args.join(" ")}: ${result.stderr}`).toBe(0);
      expect(JSON.stringify(result.data), args.join(" ")).not.toMatch(SECRET);
    }
    expect((await as(asked, "task", "list", "--all")).stdout).toContain(openTask);
    expect((await as(asked, "event", "list", "--from", "2026-12-01", "--to", "2026-12-31")).stdout).toContain(openEvent);
    for (const args of [["task", "show", secretTask], ["task", "start", secretTask], ["task", "note", secretTask, "기록"], ["board", "place", secretTask, "--status", "done"], ["event", "show", secretEvent], ["event", "delete", secretEvent],
      ["blueprint", secretPrint], ["blueprint", "inspect", secretPrint], ["blueprint", "send", secretPrint, "--bot", other.name]]) expect((await as(asked, ...args)).code, args.join(" ")).toBe(3);
    // 열린 Task가 제외한 메모를 첨부했어도 그 제목은 보이지 않고, 섞인 설계를 읽으면 그 메모의 글이 빠진다.
    expect((await as(asked, "task", "show", openTask)).stdout).not.toMatch(/연봉/);
    expect((await as(asked, "blueprint", mixedPrint, "--full")).stdout).not.toMatch(/제타비밀|연봉/);
    expect((await as(asked, "blueprint", "send", mixedPrint, "--bot", other.name)).data.error.code).toBe("FORBIDDEN");
    expect((await as(other, "task", "list", "--all")).stdout).toContain(secretTask);
  }, 120_000);

  test("보이지 않는 것이 사이에 있어도 보드의 자리는 보이는 순서대로 놓인다", async () => {
    const made = (await as(asked, "task", "add", "맨 위로 갈 일", "--board")).data.item.id as string;
    expect((await as(asked, "board", "place", made, "--status", "todo", "--index", "1")).code).toBe(0);
    const order = (await pc.cli(["board"])).data.columns.find((column: { status: string }) => column.status === "todo").items.map((item: { id: string }) => item.id);
    expect(order.filter((id: string) => id !== secretTask)).toEqual([openTask, made]);
    expect(order).toContain(secretTask);
  }, 60_000);

  test("사용자가 붙인 것과 전달한 것도 건네지 않고, 무엇이 빠졌는지는 수로만 알린다", async () => {
    const sent = await pc.call<ChatDetailResponse>("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${asked.id}` }, text: "읽어 주세요",
      attachments: [{ kind: "note", id: secretNote, name: "연봉 협상" }, { kind: "note", id: openNote, name: "회의 기록" }] });
    const detail = await until(() => pc.call<ChatDetailResponse>(`/api/v1/chats/${sent.thread.id}`), (value) => value.thread.state !== "working", "답이 끝나기");
    const said = detail.messages.findLast((message) => message.role === "assistant")!.text;
    expect(said).toContain(openNote);
    expect(said).toContain("제외한 자료 1개");
    expect(said).not.toContain(secretNote);
    expect(said).not.toMatch(/연봉/);

    await until(() => pc.direct("/api/v1/bots"), ({ data }) => data.items.some((item: { id: string }) => item.id.includes(asked.id)), "서버가 새 봇을 알기");
    for (const print of [secretPrint, mixedPrint]) {
      const result = await pc.run(["blueprint", "send", print, "--bot", asked.name]);
      expect(result.data.delivery).toMatchObject({ state: "failed" });
      expect(result.data.delivery.error).toContain("제외한");
      expect(result.data.delivery.error).not.toMatch(/연봉/);
    }
    expect((await pc.cli(["blueprint", "send", openPrint, "--bot", asked.name])).data.delivery.error).toBeNull();
    expect(JSON.stringify((await as(asked, "blueprint", "deliveries")).data.items.map((item: { blueprintId: string }) => item.blueprintId))).not.toContain(secretPrint);
  }, 90_000);

  test("대화방의 안건에 이은 자료에서도 빠진다", async () => {
    const { room } = await pc.call<ChatRoomDetail>("/api/v1/chats/rooms", { name: "인사 방", spaceId: null, hostBotId: other.id, bots: [asked.id, other.id] });
    await pc.call(`/api/v1/chats/rooms/${room.id}/messages`, { requestId: "req-materials-1", text: "안건을 엽니다", attachments: [], to: [asked.id, other.id] });
    const detail = await until(() => pc.call<ChatRoomDetail>(`/api/v1/chats/rooms/${room.id}`), (value) => value.room.state !== "working", "답이 끝나기");
    expect(detail.room.name).toBe("인사 방");
    const at = path.join(pc.dir, "local", "runs"), runs = readdirSync(at).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(path.join(at, name), "utf8")).run ?? JSON.parse(readFileSync(path.join(at, name), "utf8"))) as { botId: string; threadId: string; scope?: { room?: { id: string } | null } }[];
    const inRoom = (bot: NativeBotView) => ({ ...inside(bot), RELAY_CHAT_ID: runs.find((run) => run.botId === bot.id && run.scope?.room?.id === room.id)!.threadId });
    for (const [kind, id] of [["task", secretTask], ["note", secretNote], ["event", openEvent]] as const) {
      const linked = await pc.run(["room", "link", kind, id, "--agenda", "1"], inRoom(other));
      expect(linked.code, linked.stderr).toBe(0);
    }
    const links = async (bot: NativeBotView) => (await pc.run(["room"], inRoom(bot))).data.agendas[0].links.map((link: { id: string }) => link.id);
    expect(await links(other)).toEqual([secretTask, secretNote, openEvent]);
    expect(await links(asked)).toEqual([openEvent]);
    expect((await pc.run(["room", "link", "task", secretTask, "--agenda", "1"], inRoom(asked))).code).toBe(3);
  }, 90_000);

  test("고치기와 지우기는 따로 끄고, 꺼도 새로 만들 수 있다. 봇은 정함을 보지도 바꾸지도 못한다", async () => {
    await access(other.name, "--edit", "off");
    const refused = async (...args: string[]) => { const result = await as(other, ...args); expect(result.data?.error?.code, `${args.join(" ")}: ${result.stdout}`).toBe("FORBIDDEN"); };
    await refused("memo", "write", "--note", openNote, "--body", "바뀐 글"); await refused("memo", "meta", openNote, "--status", "draft");
    await refused("task", "note", openTask, "기록"); await refused("task", "done", openTask, "--result", "끝"); await refused("task", "update", openTask, "--title", "바뀐 제목");
    await refused("board", "place", openTask, "--status", "doing"); await refused("event", "update", openEvent, "--title", "바뀐 일정");
    expect((await as(other, "memo", "write", "--path", "업무", "--title", "새 메모", "--body", "새 글")).code).toBe(0);
    const made = (await as(other, "task", "add", "새 Task", "--board")).data.item.id as string, fresh = (await as(other, "event", "add", "새 일정", "--start", "2026-12-21")).data.item.id as string;
    expect((await as(other, "event", "delete", fresh)).code).toBe(0);

    await access(other.name, "--edit", "on", "--remove", "off");
    expect((await as(other, "task", "note", openTask, "기록")).code).toBe(0);
    await refused("task", "delete", made); await refused("event", "delete", openEvent);

    // 모든 봇의 정함은 봇마다의 정함 위에 겹친다.
    const all = (await access("--exclude", `event:${openEvent}`)).data;
    expect(all.bot).toBeNull();
    expect((await as(other, "event", "show", openEvent)).code).toBe(3);
    expect((await access(other.name)).data.effective).toEqual({ excluded: [{ kind: "event", id: openEvent }], edit: true, remove: false });
    await access("--include", `event:${openEvent}`);
    expect((await as(other, "event", "show", openEvent)).code).toBe(0);

    for (const args of [["bot", "access"], ["bot", "access", other.name, "--remove", "on"]]) expect((await as(other, ...args)).data.error.code).toBe("FORBIDDEN");
    const view = await pc.call<MaterialAccessResponse>(`/api/v1/bots/native/${other.id}/access`);
    expect(view).toEqual({ schemaVersion: 1, all: openMaterials(), bot: { excluded: [], edit: true, remove: false } });
    expect((await pc.call<MaterialAccessResponse>(`/api/v1/bots/native/${other.id}/access`, { remove: true })).bot).toEqual(openMaterials());
    expect((await pc.raw("/api/v1/bots/native/access", { nope: 1 })).status).toBe(400);
  }, 120_000);

  test("봇을 지우면 그 봇의 정함도 없어진다", async () => {
    await pc.call(`/api/v1/bots/native/${asked.id}/delete`, {});
    expect(botMaterials(pc.dir, asked.id)).toEqual(openMaterials());
  }, 30_000);
});
