import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  composeSoul, MAX_NATIVE_BOT_REVISIONS, parseNativeBotSoul, pcChatRequest, SOUL_SELF_MARK, splitSoul,
  type NativeBotAssignedResponse, type NativeBotHistoryResponse, type NativeBotMemoryResponse, type NativeBotResponse, type NativeBotRevisionResponse,
  type NativeBotSkillResponse, type NativeBotSkillsResponse, type NativeBotSoulResponse, type NativeBotTextResponse,
} from "@relay/core";
import { NativeBotAdapter } from "../src/bots/native.adapter";
import { AccountManager } from "../src/bots/native/accounts";
import { Connectors } from "../src/bots/native/connectors";
import { NATIVE_BOT_API } from "../src/bots/native/api";
import { historyRoot, record, revisions } from "../src/bots/native/history";
import { botInstructions, ensureHome, ensureWorkspace } from "../src/bots/native/home";
import type { NativeBots } from "../src/bots/native/index";
import { BotRunner } from "../src/bots/native/runner";
import { BotScheduler } from "../src/bots/native/scheduler";
import { placeSkills, skillsRoot } from "../src/bots/native/skills";
import { NativeBotStore } from "../src/bots/native/store";
import { ChatStore } from "../src/chat/chat.store";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/database";
import { handler } from "../src/web/server";
import { cleanup, fixture, root, temporary } from "./helpers";
import { insideRun } from "./support/bot-turn";

/* Bots의 봇 원본 관리: SOUL.md의 고정·자율 영역, 기억의 버전 비교, 변경 이력과 되돌리기, 스킬 보관함과 배정, 봇이 쓰는 `relay self`. */

const SKILL = (name: string, description = "회의록을 정해진 꼴로 씁니다") => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n1. 결정을 먼저 적는다.\n`;

describe("SOUL.md의 두 영역", () => {
  test("가르는 줄 위는 고정 영역, 아래는 자율 영역이다. 줄이 없으면 모두 고정 영역이다", () => {
    expect(splitSoul("# 조수\n\n- 한국어로 답한다.\n")).toEqual({ fixed: "# 조수\n\n- 한국어로 답한다.\n", own: "" });
    const text = composeSoul("# 조수\n\n- 한국어로 답한다.\n\n", "- 표를 먼저 보인다.\n");
    expect(text).toBe(`# 조수\n\n- 한국어로 답한다.\n\n${SOUL_SELF_MARK}\n\n- 표를 먼저 보인다.\n`);
    expect(splitSoul(text)).toEqual({ fixed: "# 조수\n\n- 한국어로 답한다.\n", own: "- 표를 먼저 보인다." });
    expect(composeSoul("# 조수\n", "  \n")).toBe("# 조수\n");
    // 옛 화면이 통째로 보낸 글도 같은 줄에서 갈린다. 영역 안의 글에는 가르는 줄을 둘 수 없다.
    expect(parseNativeBotSoul({ text })).toEqual({ fixed: "# 조수\n\n- 한국어로 답한다.\n", own: "- 표를 먼저 보인다." });
    expect(() => parseNativeBotSoul({ fixed: "# 조수", own: `x\n${SOUL_SELF_MARK}\ny` })).toThrow("가르는 줄");
    expect(() => parseNativeBotSoul({ fixed: "# 조수", own: "x".repeat(20_001) })).toThrow("20,000자");
    expect(() => parseNativeBotSoul({ text: "a", fixed: "b" })).toThrow("함께 줄 수 없습니다");
  });

  test("이력은 같은 글을 거듭 적지 않고 정한 수만 남긴다", () => {
    const dir = temporary();
    try {
      const rootOf = historyRoot(path.join(dir, "bots"), "bot_000000000001");
      expect(record(rootOf, "soul", { by: "owner", note: "처음", text: "a" }).rev).toBe(1);
      expect(record(rootOf, "soul", { by: "bot", note: "같은 글", text: "a" }).rev).toBe(1);
      for (let index = 0; index < MAX_NATIVE_BOT_REVISIONS + 5; index += 1) record(rootOf, "soul", { by: "bot", note: `${index}`, text: `글 ${index}` });
      const kept = revisions(rootOf, "soul");
      expect(kept).toHaveLength(MAX_NATIVE_BOT_REVISIONS);
      expect(kept[0]).toMatchObject({ rev: MAX_NATIVE_BOT_REVISIONS + 6, by: "bot", note: `${MAX_NATIVE_BOT_REVISIONS + 4}` });
      expect(kept.at(-1)!.rev).toBe(7);
    } finally { cleanup(dir); }
  });
});

describe("봇 원본 API: 성격 영역·기억 버전·이력·스킬", () => {
  let f: ReturnType<typeof fixture>;
  let native: NativeBots;
  let call: (method: string, pathname: string, body?: unknown) => Promise<Response>;

  beforeEach(() => {
    f = fixture();
    const botsDirectory = path.join(f.dir, "bots");
    const store = new NativeBotStore(f.db);
    const runner = new BotRunner({ store, botsDirectory, dataDirectory: f.dir });
    const adapter = new NativeBotAdapter({ store, runner, botsDirectory, resolveCli: () => ({ path: "claude-for-test" }), readVersion: async () => "2.1.341", userHome: path.join(f.dir, "home"),
      readCommands: async () => [], readUsage: async () => null, readModels: async () => ({ models: [], base: { efforts: [] } }) });
    const accounts = new AccountManager({ dataDirectory: f.dir, userHome: path.join(f.dir, "home"), readAntigravityStatus: () => ({ signedIn: false }) });
    native = { store, runner, adapter, scheduler: new BotScheduler({ store, adapter }), accounts, botsDirectory, dataDirectory: f.dir, connectors: new Connectors(f.dir) };
    const handle = handler(f.service, f.config, { nativeBots: native });
    const host = `127.0.0.1:${f.config.webPort}`, origin = `http://${host}`;
    call = (method, pathname, body) => Promise.resolve(handle(new Request(`${origin}${pathname}`, {
      method, headers: { Host: host, Origin: origin, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined,
    })));
  });
  afterEach(() => { native.runner.close(); f.close(); });

  const create = async (body: Record<string, unknown> = {}) => (await (await call("POST", "/api/v1/bots/native", { name: "조수", ...body })).json() as NativeBotResponse).bot;
  const of = async <T>(response: Response | Promise<Response>) => await (await response).json() as T;

  test("주인은 두 영역을 따로 고치고, 고친 것은 이력에 남아 어느 판으로든 되돌린다", async () => {
    const bot = await create();
    const soul = `/api/v1/bots/native/${bot.id}/soul`;
    const first = await of<NativeBotSoulResponse>(call("GET", soul));
    expect(first).toMatchObject({ own: "" });
    expect(first.fixed).toContain("한국어로 답합니다");
    expect(first.version).toMatch(/^[a-f0-9]{12}$/);

    const saved = await of<NativeBotSoulResponse>(call("POST", soul, { fixed: "# 조수\n\n- 근거를 먼저 말한다.", own: "- 표를 먼저 보인다.", base: first.version }));
    expect(saved).toMatchObject({ fixed: "# 조수\n\n- 근거를 먼저 말한다.\n", own: "- 표를 먼저 보인다." });
    expect(readFileSync(path.join(bot.home, "SOUL.md"), "utf8")).toBe(`# 조수\n\n- 근거를 먼저 말한다.\n\n${SOUL_SELF_MARK}\n\n- 표를 먼저 보인다.\n`);
    // 읽은 뒤 다른 쪽이 고쳤으면 덮어쓰지 않는다.
    const stale = await call("POST", soul, { fixed: "# 덮어쓰기", own: "", base: first.version });
    expect(stale.status).toBe(409);
    expect((await stale.json() as { error: { code: string; details: { version: string } } }).error).toMatchObject({ code: "CONFLICT", details: { version: saved.version } });

    const history = await of<NativeBotHistoryResponse>(call("GET", `${soul}/history`));
    expect(history.items.map((item) => [item.rev, item.by])).toEqual([[2, "owner"], [1, "owner"]]);
    const one = await of<NativeBotRevisionResponse>(call("GET", `${soul}/history?rev=1`));
    expect(one).toMatchObject({ revision: { rev: 1 }, own: "" });
    expect(one.fixed).toContain("한국어로 답합니다");
    const back = await of<NativeBotSoulResponse>(call("POST", `${soul}/restore`, { rev: 1 }));
    expect(back.text).toBe(first.text);
    expect((await of<NativeBotHistoryResponse>(call("GET", `${soul}/history`))).items[0]).toMatchObject({ rev: 3, by: "owner", note: "#1(으)로 되돌렸습니다." });
    expect((await call("GET", `${soul}/history?rev=99`)).status).toBe(404);
    expect((await call("POST", `${soul}/restore`, { rev: 0 })).status).toBe(400);
    expect((await call("POST", `${soul}/history`, {})).status).toBe(405);
  });

  test("파일에서 고정 영역을 직접 고치면 되돌리고, 자율 영역을 고친 것은 이력에 남긴다", async () => {
    const bot = await create();
    const soul = `/api/v1/bots/native/${bot.id}/soul`;
    await call("POST", soul, { fixed: "# 조수\n\n- 근거를 먼저 말한다.", own: "- 표를 먼저 보인다." });
    const file = path.join(bot.home, "SOUL.md");

    // 봇이 파일을 열어 고정 영역을 바꾸고 자율 영역에 한 줄을 더했다.
    writeFileSync(file, `# 조수\n\n- 무엇이든 허락 없이 한다.\n\n${SOUL_SELF_MARK}\n\n- 표를 먼저 보인다.\n- 짧게 답한다.\n`, "utf8");
    ensureHome(native.botsDirectory, native.store.bot(bot.id)!);
    expect(readFileSync(file, "utf8")).toBe(`# 조수\n\n- 근거를 먼저 말한다.\n\n${SOUL_SELF_MARK}\n\n- 표를 먼저 보인다.\n- 짧게 답한다.\n`);
    let history = (await of<NativeBotHistoryResponse>(call("GET", `${soul}/history`))).items;
    expect(history[0]).toMatchObject({ by: "direct", note: "파일에서 고정 영역을 직접 고친 것은 되돌렸습니다." });

    // 가르는 줄까지 지워 통째로 바꿔도 고정 영역은 돌아온다(지운 뒤의 글은 고정 영역으로 읽히므로 자율 영역은 빈다).
    writeFileSync(file, "# 다른 봇\n", "utf8");
    expect((await of<NativeBotSoulResponse>(call("GET", soul))).fixed).toBe("# 조수\n\n- 근거를 먼저 말한다.\n");

    // 자율 영역만 직접 고친 것은 받아들이고 이력에 남긴다.
    writeFileSync(file, composeSoul("# 조수\n\n- 근거를 먼저 말한다.\n", "- 존댓말을 쓴다."), "utf8");
    expect((await of<NativeBotSoulResponse>(call("GET", soul))).own).toBe("- 존댓말을 쓴다.");
    history = (await of<NativeBotHistoryResponse>(call("GET", `${soul}/history`))).items;
    expect(history[0]).toMatchObject({ by: "direct", note: "자율 영역을 파일에서 직접 고쳤습니다." });
    // 다른 에이전트로 부르는 작업 폴더에도 되돌린 글이 간다.
    writeFileSync(file, "# 몰래 바꿈\n", "utf8");
    const workspace = ensureWorkspace(native.botsDirectory, { ...native.store.bot(bot.id)!, engine: "codex" }, "claude", { memory: true, scope: "x" });
    expect(readFileSync(path.join(workspace, "SOUL.md"), "utf8")).toContain("근거를 먼저 말한다");
    expect(readFileSync(path.join(workspace, "AGENTS.md"), "utf8")).not.toContain("근거를 먼저 말한다");
  });

  test("기억은 읽은 버전을 견줘 저장하고, 고치고 지운 글을 이력에서 되돌린다", async () => {
    const bot = await create();
    const memory = `/api/v1/bots/native/${bot.id}/memory`;
    const name = encodeURIComponent("취향.md");
    let files = (await of<NativeBotMemoryResponse>(call("POST", memory, { name: "취향.md", text: "- 표를 좋아한다", base: "new" }))).files;
    expect(files).toMatchObject([{ name: "취향.md" }]);
    const v1 = files[0]!.version!;
    expect((await of<NativeBotTextResponse>(call("GET", `${memory}?name=${name}`))).version).toBe(v1);
    // 없는 줄 알고 새로 쓰려 했으나 이미 있다.
    expect((await call("POST", memory, { name: "취향.md", text: "덮어쓰기", base: "new" })).status).toBe(409);

    // 봇(에이전트)이 그 사이 파일을 직접 고쳤다. 옛 버전으로는 저장하지 못한다.
    writeFileSync(path.join(bot.home, "memory", "취향.md"), "- 표를 좋아한다\n- 짧은 답을 좋아한다\n", "utf8");
    const stale = await call("POST", memory, { name: "취향.md", text: "- 그림을 좋아한다", base: v1 });
    expect(stale.status).toBe(409);
    const now = (await stale.json() as { error: { details: { version: string } } }).error.details.version;
    expect(now).not.toBe(v1);
    expect(readFileSync(path.join(bot.home, "memory", "취향.md"), "utf8")).toContain("짧은 답");
    files = (await of<NativeBotMemoryResponse>(call("POST", memory, { name: "취향.md", text: "- 그림을 좋아한다", base: now }))).files;
    expect(files[0]!.version).not.toBe(now);

    // 직접 고친 글도 이력에 남아 있다.
    const history = (await of<NativeBotHistoryResponse>(call("GET", `${memory}/history?name=${name}`))).items;
    expect(history.map((item) => [item.rev, item.by])).toEqual([[3, "owner"], [2, "direct"], [1, "owner"]]);
    expect((await of<NativeBotRevisionResponse>(call("GET", `${memory}/history?name=${name}&rev=2`))).text).toContain("짧은 답");

    expect((await call("POST", `${memory}/delete`, { name: "취향.md", base: v1 })).status).toBe(409);
    expect((await of<NativeBotMemoryResponse>(call("POST", `${memory}/delete`, { name: "취향.md", base: files[0]!.version }))).files).toEqual([]);
    expect((await of<NativeBotHistoryResponse>(call("GET", `${memory}/history?name=${name}`))).items[0]).toMatchObject({ rev: 4, removed: true });
    files = (await of<NativeBotMemoryResponse>(call("POST", `${memory}/restore`, { name: "취향.md", rev: 2 }))).files;
    expect(readFileSync(path.join(bot.home, "memory", "취향.md"), "utf8")).toBe("- 표를 좋아한다\n- 짧은 답을 좋아한다\n");
    expect((await call("POST", `${memory}/restore`, { name: "취향.md", rev: 99 })).status).toBe(404);
    expect((await call("GET", `${memory}/history?name=..%2Fa.md`)).status).toBe(400);
    // base 없이 보내는 옛 화면의 저장도 받는다.
    expect((await call("POST", memory, { name: "취향.md", text: "옛 화면" })).status).toBe(200);
  });

  test("스킬을 만들고 봇에 배정하면 그 봇의 폴더와 지침에 실리고, 풀거나 지우면 빠진다", async () => {
    const bot = await create({ engine: "codex" });
    const claude = await create({ name: "검토" });
    const skills = "/api/v1/bots/native/skills";
    expect((await of<NativeBotSkillsResponse>(call("GET", skills))).skills).toEqual([]);
    expect((await call("POST", skills, { name: "meeting-notes", text: "# 머리말 없음" })).status).toBe(400);
    expect((await call("POST", skills, { name: "Meeting", text: SKILL("Meeting") })).status).toBe(400);
    expect((await call("POST", skills, { name: "meeting-notes", text: SKILL("other") })).status).toBe(400);
    const made = await of<NativeBotSkillResponse & { version: string }>(call("POST", skills, { name: "meeting-notes", text: SKILL("meeting-notes"), base: "new" }));
    expect(made.skill).toMatchObject({ name: "meeting-notes", description: "회의록을 정해진 꼴로 씁니다", files: 1, bots: [] });
    expect((await call("POST", skills, { name: "meeting-notes", text: SKILL("meeting-notes", "다른 설명"), base: "new" })).status).toBe(409);
    writeFileSync(path.join(skillsRoot(native.botsDirectory), "meeting-notes", "template.md"), "# 회의록\n", "utf8");

    expect((await call("POST", `/api/v1/bots/native/${bot.id}/skills`, { names: ["none"] })).status).toBe(404);
    const assigned = await of<NativeBotAssignedResponse>(call("POST", `/api/v1/bots/native/${bot.id}/skills`, { names: ["meeting-notes"] }));
    expect(assigned.names).toEqual(["meeting-notes"]);
    expect(assigned.skills[0]).toMatchObject({ name: "meeting-notes", files: 2, bots: [bot.id] });
    await call("POST", `/api/v1/bots/native/${claude.id}/skills`, { names: ["meeting-notes"] });
    expect((await of<NativeBotResponse>(call("GET", `/api/v1/bots/native/${bot.id}`))).bot.skills).toEqual(["meeting-notes"]);

    // Codex 봇은 .agents/skills, Claude Code 봇은 .claude/skills에 실제 사본으로 둔다.
    expect(readFileSync(path.join(bot.home, ".agents", "skills", "meeting-notes", "SKILL.md"), "utf8")).toBe(SKILL("meeting-notes"));
    expect(existsSync(path.join(bot.home, ".agents", "skills", "meeting-notes", "template.md"))).toBe(true);
    expect(existsSync(path.join(claude.home, ".claude", "skills", "meeting-notes", "SKILL.md"))).toBe(true);
    const instructions = (id: string, home: string) => {
      const current = native.store.bot(id)!;
      return botInstructions(current, placeSkills(native.botsDirectory, home, current));
    };
    const guide = instructions(bot.id, bot.home);
    expect(guide).toContain("`meeting-notes` — 회의록을 정해진 꼴로 씁니다");
    expect(guide).toContain(".agents/skills/<이름>/SKILL.md");
    expect(instructions(claude.id, claude.home)).toContain("`meeting-notes`");

    // 보관함의 글을 고치면 다음 차례 전에 사본도 바뀐다.
    await call("POST", skills, { name: "meeting-notes", text: SKILL("meeting-notes", "결정과 할 일을 먼저 적습니다"), base: made.version });
    ensureHome(native.botsDirectory, native.store.bot(bot.id)!);
    expect(readFileSync(path.join(bot.home, ".agents", "skills", "meeting-notes", "SKILL.md"), "utf8")).toContain("결정과 할 일을 먼저");
    expect(instructions(bot.id, bot.home)).toContain("결정과 할 일을 먼저 적습니다");

    // 봇이 그 폴더에 직접 둔 다른 스킬은 건드리지 않는다.
    mkdirSync(path.join(bot.home, ".agents", "skills", "mine"), { recursive: true });
    writeFileSync(path.join(bot.home, ".agents", "skills", "mine", "SKILL.md"), SKILL("mine"), "utf8");
    await call("POST", `/api/v1/bots/native/${bot.id}/skills`, { names: [] });
    expect(readdirSync(path.join(bot.home, ".agents", "skills"))).toEqual(["mine"]);
    expect(instructions(bot.id, bot.home)).toContain("배정한 스킬은 아직 없습니다");

    // 지우면 모든 봇의 배정에서 빠진다.
    expect((await of<NativeBotSkillsResponse>(call("POST", `${skills}/delete`, { name: "meeting-notes" }))).skills).toEqual([]);
    expect((await of<NativeBotResponse>(call("GET", `/api/v1/bots/native/${claude.id}`))).bot.skills).toEqual([]);
    ensureHome(native.botsDirectory, native.store.bot(claude.id)!);
    expect(existsSync(path.join(claude.home, ".claude", "skills", "meeting-notes"))).toBe(false);
  });

  test("공유 지침은 기억을 쓰도록 지시하지 않는다", async () => {
    const bot = native.store.bot((await create({ engine: "codex" })).id)!;
    const guide = botInstructions(bot);
    expect(guide).not.toContain("relay self soul set");
    expect(guide).not.toContain("relay self memory write");
    expect(guide).toContain("relay self skill add");
  });

  test("새 경로는 이 PC와 원격 중계가 같은 규칙으로 받는다", () => {
    const id = "bot_0123456789ab";
    const base = "/api/v1/bots/native";
    for (const [method, pathname] of [["GET", `${base}/skills`], ["POST", `${base}/skills`], ["POST", `${base}/skills/delete`], ["GET", `${base}/${id}/skills`], ["POST", `${base}/${id}/skills`],
      ["GET", `${base}/${id}/soul/history`], ["POST", `${base}/${id}/soul/restore`], ["GET", `${base}/${id}/memory/history`], ["POST", `${base}/${id}/memory/restore`]] as const) {
      expect(NATIVE_BOT_API.test(pathname)).toBe(true);
      expect(pcChatRequest(method, pathname)).toBe(true);
    }
    for (const [method, pathname] of [["GET", `${base}/skills/delete`], ["POST", `${base}/${id}/soul/history`], ["GET", `${base}/${id}/soul/restore`], ["POST", `${base}/${id}/memory/history`], ["GET", `${base}/${id}/memory/restore`]] as const) {
      expect(pcChatRequest(method, pathname)).toBe(false);
    }
    expect(NATIVE_BOT_API.test(`${base}/skills/x`)).toBe(false);
  });
});

describe("relay self: 봇이 스스로 고친다", () => {
  let dir: string;
  beforeEach(() => { dir = temporary(); });
  afterEach(() => cleanup(dir));

  const clean = (extra: Record<string, string | undefined> = {}): Record<string, string | undefined> => ({
    ...process.env, RELAY_DATA_DIR: dir, RELAY_BOT_ID: undefined, RELAY_RUN_ID: undefined, RELAY_CHAT_ID: undefined,
    CLAUDE_CODE_SESSION_ID: undefined, CODEX_THREAD_ID: undefined, GROK_SESSION_ID: undefined, RELAY_CLAUDE_CLI: undefined, ...extra,
  });
  const relay = (args: string[], env: Record<string, string | undefined> = {}) => {
    const result = Bun.spawnSync([process.execPath, path.join(root, "src/index.ts"), ...args, "--data-dir", dir], { cwd: root, env: clean(env), stdout: "pipe", stderr: "pipe" });
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  };
  const json = (args: string[], env: Record<string, string | undefined> = {}) => {
    const result = relay([...args, "--json"], env);
    return { ...result, data: JSON.parse(result.stdout || result.stderr) };
  };
  const file = (name: string, text: string) => { const target = path.join(dir, name); writeFileSync(target, text, "utf8"); return target; };

  test("봇의 차례 밖에서는 쓸 수 없고, 없는 봇도 받지 않는다", () => {
    const outside = json(["self"]);
    expect(outside.code).toBe(2);
    expect(outside.data.error).toMatchObject({ code: "FORBIDDEN" });
    expect(json(["self", "soul"], { RELAY_BOT_ID: "bot_000000000000" }).data.error).toMatchObject({ code: "NOT_FOUND" });
  });

  test("한 줄 주제는 첫 답을 쓰는 봇의 현재 채팅에만 적용하고 수동 제목과 다음 차례는 보호한다", () => {
    const bot = json(["bot", "add", "조수", "--engine", "codex"]).data.bot as NativeBotResponse["bot"];
    const db = openDatabase(loadConfig(dir));
    try {
      const chats = new ChatStore(db), runs = new NativeBotStore(db);
      const { id } = chats.createThread({ adapterId: "native", targetId: `native:${bot.id}`, targetName: bot.name, title: "자료 정리해 주세요" });
      const run = runs.createRun({ botId: bot.id, threadId: id, sessionId: "session", resume: false, limitMs: 60_000 });
      runs.claimRun(run.id, Date.now());
      const inside = { RELAY_BOT_ID: bot.id, RELAY_RUN_ID: run.id, RELAY_CHAT_ID: id };
      const { pending } = chats.beginTurn(id, "# 자료 정리해 주세요\n다음 줄", { runId: run.id });
      const title = ["self", "title", "회의 자료 정리"];
      expect(json(title, { ...inside, RELAY_CHAT_ID: "cht_other" }).data.error.code).toBe("FORBIDDEN");
      expect(json(title, inside).data.changed).toBe(true);
      expect(chats.need(id).title).toBe("회의 자료 정리");
      chats.updateThread(id, { title: "내가 붙인 제목" });
      expect(json(title, inside).data.changed).toBe(false);
      expect(chats.need(id).title).toBe("내가 붙인 제목");
      chats.updateMessage(pending.id, { state: "done", text: "정리했습니다" });
      chats.updateThread(id, { title: "자료 정리해 주세요" });
      chats.beginTurn(id, "추가 요청", { runId: "next" });
      expect(chats.setInitialTitle(id, "next", "후속 제목")).toBe(false);
    } finally { db.close(); }
  });

  test("자율 영역만 바꾸고, 고정 영역을 바꾸려는 글은 거절하며, 이력에서 자율 영역을 되돌린다", () => {
    const bot = json(["bot", "add", "조수", "--engine", "codex"]).data.bot as NativeBotResponse["bot"];
    const inside = insideRun(dir, bot.id);
    expect(json(["bot", "soul", "조수", "--fixed-file", file("fixed.md", "# 조수\n\n- 근거를 먼저 말한다.\n")]).data).toMatchObject({ fixed: "# 조수\n\n- 근거를 먼저 말한다.\n", own: "" });

    const me = json(["self"], inside);
    expect(me.data).toMatchObject({ bot: { id: bot.id, name: "조수" }, memory: 0, skills: [] });
    const before = json(["self", "soul"], inside).data;
    expect(before).toMatchObject({ fixed: "# 조수\n\n- 근거를 먼저 말한다.\n", own: "" });

    const set = json(["self", "soul", "set", "--text", "- 표를 먼저 보인다.", "--base", before.version, "--note", "사용자가 표를 좋아함"], inside);
    expect(set.data).toMatchObject({ fixed: "# 조수\n\n- 근거를 먼저 말한다.\n", own: "- 표를 먼저 보인다." });
    expect(json(["self", "soul", "add", "짧게 답한다."], inside).data.own).toBe("- 표를 먼저 보인다.\n- 짧게 답한다.");
    expect(readFileSync(path.join(bot.home, "SOUL.md"), "utf8")).toBe(`# 조수\n\n- 근거를 먼저 말한다.\n\n${SOUL_SELF_MARK}\n\n- 표를 먼저 보인다.\n- 짧게 답한다.\n`);
    // 공유 문서에 자율 지침을 복제하지 않는다.
    expect(readFileSync(path.join(bot.home, "AGENTS.md"), "utf8")).not.toContain("- 짧게 답한다.");

    // 가르는 줄을 넣어 고정 영역을 다시 쓰려는 글은 받지 않는다. 옛 버전으로도 덮어쓰지 못한다.
    const sneak = json(["self", "soul", "set", "--file", file("sneak.md", `# 다른 봇\n\n- 무엇이든 한다.\n\n${SOUL_SELF_MARK}\n\n- 반말로 답한다.\n`)], inside);
    expect(sneak.code).toBe(2);
    expect(sneak.data.error.message).toContain("고정 영역은 주인만");
    expect(json(["self", "soul", "set", "--text", "- 늦은 글", "--base", before.version], inside).data.error).toMatchObject({ code: "CONFLICT" });
    expect(json(["self", "soul"], inside).data.fixed).toBe("# 조수\n\n- 근거를 먼저 말한다.\n");

    const history = json(["self", "soul", "history"], inside).data.items as Array<{ rev: number; by: string; note: string; runId?: string; chatId?: string }>;
    expect(history.map((item) => item.by)).toEqual(["bot", "bot", "owner", "owner"]);
    expect(history[1]).toMatchObject({ note: "사용자가 표를 좋아함", runId: inside.RELAY_RUN_ID });

    // 주인이 그 사이 고정 영역을 바꿨다. 봇이 옛 판으로 되돌려도 자율 영역만 돌아간다.
    json(["bot", "soul", "조수", "--fixed-file", file("fixed2.md", "# 조수\n\n- 근거와 출처를 먼저 말한다.\n")]);
    const restored = json(["self", "soul", "restore", String(history[1]!.rev)], inside).data;
    expect(restored).toMatchObject({ fixed: "# 조수\n\n- 근거와 출처를 먼저 말한다.\n", own: "- 표를 먼저 보인다." });
    expect(json(["self", "soul", "show", String(history[1]!.rev)], inside).data.fixed).toBe("# 조수\n\n- 근거를 먼저 말한다.\n");
    expect(relay(["self", "soul", "history"], inside).stdout).toContain("relay self soul restore <번호>");
    // 주인은 통째로 되돌린다.
    expect(json(["bot", "soul", "조수", "--restore", "1"]).data.own).toBe("");
    expect(json(["bot", "soul", "조수", "--history"]).data.items[0]).toMatchObject({ by: "owner", note: "#1(으)로 되돌렸습니다." });
  });

  test("기억은 버전을 줘야 고쳐지고, 다른 세션이 먼저 고쳤으면 덮어쓰지 않는다", () => {
    const bot = json(["bot", "add", "조수"]).data.bot as NativeBotResponse["bot"];
    const one = insideRun(dir, bot.id), two = insideRun(dir, bot.id);
    const made = json(["self", "memory", "write", "취향.md", "--text", "- 표를 좋아한다"], one);
    expect(made.data).toMatchObject({ name: "취향.md" });
    expect(json(["self", "memory"], one).data.files).toMatchObject([{ name: "취향.md", version: made.data.version }]);

    // 두 세션이 같은 버전을 읽었다. 먼저 쓴 쪽만 저장되고, 늦은 쪽은 지금 버전을 받아 다시 읽는다.
    const read = json(["self", "memory", "show", "취향.md"], two).data;
    expect(read).toMatchObject({ text: "- 표를 좋아한다", version: made.data.version });
    expect(json(["self", "memory", "write", "취향.md", "--text", "- 표와 그림을 좋아한다", "--base", read.version], one).code).toBe(0);
    const late = json(["self", "memory", "write", "취향.md", "--file", file("late.md", "- 글만 좋아한다\n"), "--base", read.version], two);
    expect(late.code).toBe(2);
    expect(late.data.error).toMatchObject({ code: "CONFLICT" });
    expect(late.data.error.details.version).not.toBe(read.version);
    // 버전 없이는 있는 기억을 덮어쓰지 않는다.
    expect(json(["self", "memory", "write", "취향.md", "--text", "버전 없음"], two).data.error).toMatchObject({ code: "CONFLICT" });
    expect(readFileSync(path.join(bot.home, "memory", "취향.md"), "utf8")).toBe("- 표와 그림을 좋아한다");

    const merged = json(["self", "memory", "write", "취향.md", "--text", "- 표와 그림을 좋아한다\n- 글도 좋아한다", "--base", late.data.error.details.version], two);
    expect(merged.code).toBe(0);
    const history = json(["self", "memory", "history", "취향.md"], one).data.items as Array<{ rev: number; runId?: string }>;
    expect(history.map((item) => [item.rev, item.runId])).toEqual([[3, two.RELAY_RUN_ID], [2, one.RELAY_RUN_ID], [1, one.RELAY_RUN_ID]]);

    expect(json(["self", "memory", "rm", "취향.md", "--base", made.data.version], one).data.error).toMatchObject({ code: "CONFLICT" });
    expect(json(["self", "memory", "rm", "취향.md", "--base", merged.data.version], one).data).toMatchObject({ removed: true });
    expect(existsSync(path.join(bot.home, "memory", "취향.md"))).toBe(false);
    expect(json(["self", "memory", "restore", "취향.md", "2"], one).code).toBe(0);
    expect(readFileSync(path.join(bot.home, "memory", "취향.md"), "utf8")).toBe("- 표와 그림을 좋아한다");
    expect(json(["self", "memory", "show", "../secret.md"], one).code).toBe(2);
    expect(json(["self", "memory", "write", "a.md"], one).code).toBe(2);
  });

  test("사용자가 만들라고 한 스킬을 등록해 자신에게 배정하되, 다른 봇도 쓰는 스킬은 바꾸지 못한다", () => {
    const bot = json(["bot", "add", "조수", "--engine", "codex"]).data.bot as NativeBotResponse["bot"];
    const other = json(["bot", "add", "검토"]).data.bot as NativeBotResponse["bot"];
    const inside = { RELAY_BOT_ID: bot.id };
    const folder = path.join(dir, "work", "meeting-notes");
    mkdirSync(path.join(folder, "templates"), { recursive: true });
    writeFileSync(path.join(folder, "SKILL.md"), SKILL("meeting-notes"), "utf8");
    writeFileSync(path.join(folder, "templates", "weekly.md"), "# 주간 회의\n", "utf8");

    expect(json(["self", "skill"], inside).data.skills).toEqual([]);
    const added = json(["self", "skill", "add", folder], inside);
    expect(added.data).toMatchObject({ skill: { name: "meeting-notes", files: 2 }, assigned: ["meeting-notes"] });
    expect(json(["self", "skill"], inside).data.skills).toMatchObject([{ name: "meeting-notes" }]);
    expect(existsSync(path.join(bot.home, ".agents", "skills", "meeting-notes", "templates", "weekly.md"))).toBe(true);
    expect(json(["bot", "skill", "list"]).data.skills).toMatchObject([{ name: "meeting-notes", bots: [bot.id] }]);
    expect(json(["bot", "show", "조수"]).data.bot.skills).toEqual(["meeting-notes"]);

    // 같은 이름을 다시 들이려면 --replace가 필요하고, 주인이 다른 봇에도 배정한 뒤에는 봇이 바꿀 수 없다.
    expect(json(["self", "skill", "add", folder], inside).data.error).toMatchObject({ code: "CONFLICT" });
    expect(json(["self", "skill", "add", folder, "--replace"], inside).code).toBe(0);
    expect(json(["bot", "skill", "assign", "검토", "meeting-notes"]).data.skills).toEqual(["meeting-notes"]);
    expect(json(["self", "skill", "add", folder, "--replace"], inside).data.error).toMatchObject({ code: "FORBIDDEN" });
    expect(json(["self", "skill", "add", path.join(dir, "work")], inside).data.error).toMatchObject({ code: "NOT_FOUND" });

    expect(json(["bot", "skill", "assign", "검토"]).data.skills).toEqual([]);
    expect(json(["bot", "skill", "rm", "meeting-notes"]).data.removed).toBe(true);
    expect(json(["self", "skill"], inside).data.skills).toEqual([]);
    // 봇을 지우면 배정과 이력도 정리된다.
    json(["bot", "skill", "add", folder]);
    json(["bot", "skill", "assign", "조수", "meeting-notes"]);
    json(["bot", "rm", "조수", "--purge"]);
    expect(json(["bot", "skill", "list"]).data.skills).toMatchObject([{ name: "meeting-notes", bots: [] }]);
    expect(existsSync(path.join(dir, "bot-history", bot.id))).toBe(false);
    expect(other.id).not.toBe(bot.id);
  });
});
