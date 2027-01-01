import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHAT_FIRST_NOTE, chatCommandName, chatCommandTokens, chatMentionText, chatMentionTokens, chatTrigger, composeChatMessage, pcChatRequest, type ChatCommand, type NativeBot } from "@relay/core";
import { antigravityCommands, applyChatCommands, BotCommands, claudeCommands, claudeMcp, codexCommands, enableClaudeMcp, grokCommands, hasGoal, skillHead, type BotCommand } from "../src/bots/native/commands";
import { fileScore, findBotFiles, forgetBotFiles } from "../src/bots/native/files";
import { absoluteQuery, commandSections, folderToken, insertToken, listingHits, matchRange, recentCommands, rememberCommand, withoutMention } from "../src/web/lib/chat-complete";
import { cleanup as remove, temporary as fresh } from "./helpers";
import { chatBuiltin, chatBuiltins, chatGoalCommand } from "@relay/core";
import { commandTune } from "../src/web/lib/chat-tune";

const made: string[] = [];
const temporary = () => { const dir = fresh(); made.push(dir); return dir; };
const cleanup = () => { for (const dir of made.splice(0)) remove(dir); };

const put = (file: string, text: string) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text, "utf8"); };
const botOf = (patch: Partial<NativeBot> = {}): NativeBot => ({ id: "bot_0123456789ab", name: "조수", description: "", engine: "claude", model: null, effort: null, level: "full", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true, createdAt: 1, updatedAt: 1, ...patch });

describe("글 속의 `/`와 `@`", () => {
  test("`/이름`은 글 맨 앞이나 공백 뒤의 것만 찾고 경로는 건드리지 않는다", () => {
    expect(chatCommandTokens("/pdf 이 파일을 /omd:apply 로").map(({ value, start, end }) => [value, start, end])).toEqual([["pdf", 0, 4], ["omd:apply", 11, 21]]);
    expect(chatCommandTokens("/src/web 폴더와 http://a.b/c 그리고 a/b")).toEqual([]);
  });

  test("이름 뒤에 조사나 문장 부호가 붙어도 아는 이름을 찾고, 앞부분만 같은 이름은 고르지 않는다", () => {
    const known = (name: string) => ["pdf", "relay-memo", "회의록"].includes(name);
    expect(chatCommandName("pdf", known)).toBe("pdf");
    expect(chatCommandName("pdf로", known)).toBe("pdf");
    expect(chatCommandName("relay-memo,", known)).toBe("relay-memo");
    expect(chatCommandName("회의록", known)).toBe("회의록");
    expect(chatCommandName("pdfx", known)).toBeNull();
    expect(chatCommandName("pdf-2", known)).toBeNull();
  });

  test("`@경로`는 공백이 있으면 따옴표로 감싸고, 전자 우편 주소는 건드리지 않는다", () => {
    expect(chatMentionText("src/web/app.tsx")).toBe("@src/web/app.tsx");
    expect(chatMentionText("내 문서/보고서.md")).toBe("@\"내 문서/보고서.md\"");
    expect(chatMentionTokens("@src/a.ts 와 @\"내 문서/b.md\" 를 me@example.com 에게").map((item) => item.value)).toEqual(["src/a.ts", "내 문서/b.md"]);
  });

  test("캐럿 자리에서 치는 중인 것을 알아본다", () => {
    expect(chatTrigger("/", 1)).toEqual({ kind: "command", start: 0, end: 1, query: "" });
    expect(chatTrigger("이거 /co", 6)).toEqual({ kind: "command", start: 3, end: 6, query: "co" });
    // 낱말 가운데에 캐럿을 두면 낱말 전체를 바꾼다.
    expect(chatTrigger("/compact 해줘", 3)).toEqual({ kind: "command", start: 0, end: 8, query: "co" });
    expect(chatTrigger("/src/", 5)).toBeNull();
    expect(chatTrigger("a/b", 3)).toBeNull();
    expect(chatTrigger("/pdf ", 5)).toBeNull();
    expect(chatTrigger("보고 @src/we", 10)).toEqual({ kind: "file", start: 3, end: 10, query: "src/we" });
    expect(chatTrigger("@C:/Users/", 10)).toEqual({ kind: "file", start: 0, end: 10, query: "C:/Users/" });
    expect(chatTrigger("@\"내 문서/", 7)).toEqual({ kind: "file", start: 0, end: 7, query: "내 문서/" });
    expect(chatTrigger("me@example", 10)).toBeNull();
    expect(chatTrigger("그냥 글", 4)).toBeNull();
  });

  test("`/스킬`로 시작하는 첫 말은 안내를 뒤에 붙인다", () => {
    expect(composeChatMessage({ text: "/pdf 요약", attachments: [] }, { first: true })).toBe(`/pdf 요약\n\n${CHAT_FIRST_NOTE}`);
    expect(composeChatMessage({ text: "/src/web 정리", attachments: [] }, { first: true })).toBe(`${CHAT_FIRST_NOTE}\n\n/src/web 정리`);
  });

  test("원격 화면은 봇 설정 경로의 허용된 메서드만 통과시키고 잘못된 메서드·외부 앱 열기는 막는다", () => {
    const bot = "/api/v1/bots/native/bot_0123456789ab";
    const sch = `${bot}/schedules/sch_0123456789ab`;
    for (const pathname of ["/api/v1/bots/native/engines", "/api/v1/bots/native/usage", `${bot}/commands`, `${bot}/files`]) {
      expect(pcChatRequest("GET", pathname)).toBe(true);
      expect(pcChatRequest("POST", pathname)).toBe(false);
    }
    for (const pathname of ["/api/v1/bots/native", bot, `${bot}/soul`, `${bot}/memory`, `${bot}/schedules`, sch]) {
      expect(pcChatRequest("GET", pathname)).toBe(true);
      expect(pcChatRequest("POST", pathname)).toBe(true);
      expect(pcChatRequest("DELETE", pathname)).toBe(false);
    }
    for (const pathname of [`${bot}/delete`, `${bot}/mcp`, `${bot}/memory/delete`, `${sch}/delete`, `${sch}/run`]) {
      expect(pcChatRequest("POST", pathname)).toBe(true);
      expect(pcChatRequest("GET", pathname)).toBe(false);
    }
    expect(pcChatRequest("GET", `${bot}/soul/sch_0123456789ab`)).toBe(false);
    expect(pcChatRequest("POST", "/api/v1/chats/cht_1/open")).toBe(false);
  });
});

describe("에이전트마다의 스킬 목록", () => {
  test("Claude Code: 고른 명령만 남기고 어디에서 온 스킬인지 적는다", () => {
    expect(claudeCommands({ type: "system" })).toBeNull();
    expect(claudeCommands({ type: "control_response", response: { response: { commands: [
      { name: "goal", description: "Set a goal", builtin: true, argumentHint: "<condition>" }, { name: "compact", description: "Compact", builtin: true }, { name: "config", description: "Open config", builtin: true, aliases: ["settings"] },
      { name: "relay-memo", description: "메모를 읽습니다 (user)", descriptionEnding: " (user)", argumentHint: "[ID]" },
      { name: "omd:apply", description: "디자인을\n적용", aliases: ["omd-apply"] }, { name: "a b", description: "" },
    ] } } })).toEqual([
      { kind: "command", name: "goal", description: "적은 조건이 이루어질 때까지 멈추지 않고 이어서 일합니다", hint: "[이룰 조건]" },
      { kind: "command", name: "compact", description: "지금까지 나눈 대화를 요약해 컨텍스트를 줄입니다", hint: "[남길 것]" },
      { kind: "skill", name: "relay-memo", description: "메모를 읽습니다", hint: "[ID]", origin: "내 스킬" },
      { kind: "skill", name: "omd:apply", description: "디자인을 적용", origin: "omd", aliases: ["omd-apply"] },
    ]);
  });

  test("Codex: 전체 액세스에서 켜진 플러그인 스킬을 포함한다", () => {
    const event = { id: 2, result: { data: [{ skills: [
      { name: "pdf", description: "긴 설명", shortDescription: "PDF를 다룹니다", path: "C:/s/pdf/SKILL.md", scope: "user", enabled: true, pluginId: null },
      { name: "off", description: "", scope: "user", enabled: false }, { name: "plug", description: "", scope: "user", enabled: true, pluginId: "p1" },
    ] }] } };
    expect(codexCommands(event, false)).toEqual([{ kind: "skill", name: "pdf", description: "PDF를 다룹니다", origin: "내 스킬", file: "C:/s/pdf/SKILL.md" }]);
    expect(codexCommands(event)?.map((item) => item.name)).toEqual(["pdf", "plug"]);
  });

  test("Grok: 지운 스킬은 빼고 CLI에 연결된 다른 도구의 MCP도 보인다", () => {
    const output = `${JSON.stringify({ skills: [
      { name: "one", description: "하나 {중괄호}", source: { type: "user", path: "C:/u/.grok/skills/one/SKILL.md" }, userInvocable: true },
      { name: "gone", description: "", source: { type: "user", path: "C:/u/.grok/skills/.trash/gone/SKILL.md" }, userInvocable: true },
      { name: "hid", description: "", source: { type: "bundled", path: "" }, userInvocable: false },
    ], mcpServers: [{ name: "own", source: { type: "configToml" } }, { name: "other", source: { type: "claudeJson" } }] })}\n업데이트가 있습니다\n`;
    expect(grokCommands(output, true)?.map((item) => [item.kind, item.name, item.origin])).toEqual([["skill", "one", "내 스킬"], ["mcp", "mcp:own", "내 설정"], ["mcp", "mcp:other", "내 설정"]]);
    expect(grokCommands(output, false)?.map((item) => item.name)).toEqual(["one"]);
    expect(grokCommands("command not found", true)).toBeNull();
  });

  describe("폴더와 설정 파일", () => {
    afterEach(cleanup);

    test("Antigravity: 스킬 폴더를 읽고, 「전부」가 아니면 플러그인과 MCP 서버를 뺀다", () => {
      const home = temporary(); const project = temporary();
      put(path.join(home, ".gemini", "config", "skills", "group", "pdf", "SKILL.md"), "---\nname: pdf\ndescription: >-\n  PDF를\n  다룹니다\n---\n본문");
      put(path.join(home, ".gemini", "config", "plugins", "dev", "skills", "trace", "SKILL.md"), "---\r\nname: trace\r\ndescription: \"추적\"\r\n---\r\n");
      put(path.join(home, ".gemini", "config", "mcp_config.json"), JSON.stringify({ mcpServers: { stitch: { command: "x", env: { KEY: "비밀" } }, off: { command: "y", disabled: true } } }));
      put(path.join(project, ".agents", "skills", "deploy", "SKILL.md"), "배포하는 법");
      const full = antigravityCommands({ level: "full", projectPaths: [project] }, home);
      expect(full.map((item) => [item.name, item.description, item.origin])).toEqual([["deploy", "", "프로젝트"], ["pdf", "PDF를 다룹니다", "내 스킬"], ["trace", "추적", "dev"], ["mcp:stitch", "이 서버의 도구를 쓰게 합니다", "내 설정"]]);
      expect(JSON.stringify(full)).not.toContain("비밀");
      expect(antigravityCommands({ level: "work", projectPaths: [] }, home).map((item) => item.name)).toEqual(["pdf"]);
    });

    test("Claude Code의 MCP 서버: 이 PC의 설정에 있는 것은 켜야 쓸 수 있고, 켜면 봇 설정에 옮겨 적는다", () => {
      const home = temporary(); const project = temporary();
      put(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { shadcn: { command: "npx", args: ["shadcn"] }, "bad name": { command: "x" }, broken: {} }, projects: { [project.replaceAll("\\", "/")]: { mcpServers: { local: { url: "https://mcp.example.com" } } } } }));
      put(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: { team: { type: "http", url: "https://team.example.com" } } }));
      const bot = botOf({ projectPaths: [project], mcp: JSON.stringify({ mcpServers: { own: { command: "own" } } }) });
      expect(claudeMcp(bot, home).map((item) => [item.name, item.origin, item.off ?? false])).toEqual([["mcp:own", "이 봇", false], ["mcp:shadcn", "내 설정", false], ["mcp:local", "프로젝트", true], ["mcp:team", "프로젝트", true]]);
      expect(claudeMcp({ ...bot, level: "work" }, home).find((item) => item.name === "mcp:shadcn")?.off).toBe(true);
      expect(claudeMcp({ ...bot, level: "read" }, home)).toEqual([]);
      expect(JSON.parse(enableClaudeMcp(bot, "local", home))).toEqual({ mcpServers: { own: { command: "own" }, local: { type: "http", url: "https://mcp.example.com" } } });
      expect(() => enableClaudeMcp(bot, "없음", home)).toThrow("찾을 수 없습니다");
      expect(() => enableClaudeMcp({ ...bot, engine: "codex" }, "shadcn", home)).toThrow();
    });

    test("Codex 전체 액세스는 사용자 MCP의 이름만 표시하며 모드를 바꾸면 곧바로 갱신한다", async () => {
      const home = temporary();
      const cli = { path: process.execPath, prefix: [path.join(import.meta.dir, "fixtures/native-bot/fake-engines.ts")] };
      const commands = new BotCommands({ userHome: home });
      const bot = botOf({ engine: "codex" });
      const view = await commands.view(bot, cli, home);
      expect(view.items.filter(item => item.kind !== "command").map(item => item.name)).toEqual(["doc", "inspect", "imagegen", "mcp:docs"]);
      expect(view.items.filter(item => item.kind === "command").map(item => item.name)).toEqual(expect.arrayContaining(["goal", "compact", "persistent", "plan", "review"]));
      expect(JSON.stringify(view)).not.toContain("private-value");
      expect((await commands.view({ ...bot, level: "work" }, cli, home)).items.filter(item => item.kind !== "command").map(item => item.name)).toEqual(["doc", "imagegen"]);
    });

    test("목록은 봇마다 잠깐 붙들고, 봇 설정이 바뀌거나 시간이 지나면 다시 읽는다", async () => {
      let reads = 0; let now = 1_000;
      const commands = new BotCommands({ userHome: temporary(), now: () => now, readCommands: async () => { reads += 1; return reads === 3 ? null : [
        { kind: "command", name: "compact", description: "" }, { kind: "skill", name: "b", description: "", file: "C:/secret/SKILL.md" }, { kind: "skill", name: "a", description: "", origin: "내 스킬" }, { kind: "skill", name: "B", description: "겹침" },
      ]; } });
      const cli = { path: "claude" };
      const first = await commands.view(botOf(), cli, "C:/home");
      expect(first.items.filter(item => item.kind === "skill").map(item => item.name)).toEqual(["a", "b"]);
      expect(first.items.filter(item => item.name === "compact")).toHaveLength(1);
      expect(JSON.stringify(first)).not.toContain("secret");
      await commands.view(botOf(), cli, "C:/home");
      expect(reads).toBe(1);
      await commands.view(botOf({ updatedAt: 2 }), cli, "C:/home");
      expect(reads).toBe(2);
      now += 10 * 60_000;
      expect((await commands.view(botOf({ updatedAt: 2 }), cli, "C:/home")).error).toContain("읽지 못했습니다");
      now += 30_000;
      expect((await commands.view(botOf({ updatedAt: 2 }), cli, "C:/home")).error).toBeUndefined();
      expect(reads).toBe(4);
    });
  });

  test("SKILL.md 머리말이 없거나 이상해도 탈이 나지 않는다", () => {
    expect(skillHead("그냥 글")).toEqual({});
    expect(skillHead("\uFEFF---\nname: 'it''s'\ndescription: |\n  첫 줄\n\n  둘째 줄\nother: x\n---\n")).toEqual({ name: "it's", description: "첫 줄 둘째 줄" });
  });
});

describe("봇에게 보낼 글", () => {
  const items: BotCommand[] = [
    { kind: "skill", name: "pdf", description: "", file: "C:/s/pdf/SKILL.md" }, { kind: "skill", name: "omd:apply", description: "", aliases: ["omd-apply"] },
    { kind: "command", name: "compact", description: "" }, { kind: "mcp", name: "mcp:stitch", description: "" }, { kind: "mcp", name: "mcp:shut", description: "", off: true },
  ];
  const note = `\n\n${CHAT_FIRST_NOTE}`;

  test("맨 앞의 스킬은 그대로 두고, 새 세션에 앞선 대화를 실을 때 쓸 글에는 안내를 적는다", () => {
    const said = "/pdf 요약해 줘";
    const { text, again } = applyChatCommands("claude", said + note, said, items);
    expect(text).toBe(said + note);
    expect(again).toBe(`${said}${note}\n\n[커맨드 — Relay Chat]\n- /pdf: Skill 도구로 「pdf」 스킬을 불러 그 지침대로 합니다.`);
  });

  test("가운데 적은 스킬과 MCP 서버는 글 끝에 무엇을 하라는 뜻인지 적는다", () => {
    const said = "보고서를 /omd-apply 로 꾸미고 /mcp:stitch 로 그려 줘. /mcp:shut 은 말고";
    expect(applyChatCommands("claude", said, said, items).text).toBe(`${said}\n\n[커맨드 — Relay Chat]\n- /omd:apply: Skill 도구로 「omd:apply」 스킬을 불러 그 지침대로 합니다.\n- /mcp:stitch: 「stitch」 MCP 서버의 도구를 써서 합니다.`);
    expect(applyChatCommands("grok", "이걸 /pdf로", "이걸 /pdf로", items).text).toContain("- /pdf: 「pdf」 스킬의 지침(C:/s/pdf/SKILL.md)을 읽고 그대로 합니다.");
    // 조사가 붙은 이름은 CLI가 알아보지 못하므로 맨 앞이라도 안내한다.
    expect(applyChatCommands("antigravity", "/pdf로 요약", "/pdf로 요약", items).text).toContain("[커맨드 — Relay Chat]");
  });

  test("CLI가 바로 처리하는 명령은 다른 글을 붙이지 않고 보낸다", () => {
    expect(applyChatCommands("claude", `/compact${note}`, "/compact", items).text).toBe("/compact");
  });

  test("/goal은 첫 단어만 명령으로 읽고, 조건과 제어 명령을 구분한다", () => {
    const list: BotCommand[] = [...items, { kind: "command", name: "goal", description: "" }];
    const said = "/goal 테스트가 모두 통과할 때까지 고쳐 줘";
    expect(chatGoalCommand("  /goal 한 줄\n두 줄  ")).toEqual({ action: "set", objective: "한 줄\n두 줄" });
    for (const [command, action] of [["", "get"], ["status", "get"], ["pause", "pause"], ["resume", "resume"], ["stop", "clear"], ["cancel", "clear"]] as const)
      expect(chatGoalCommand("/goal " + command)).toEqual({ action });
    for (const engine of ["codex", "claude", "antigravity"] as const) {
      for (const bare of ["/goal", "/goal clear"]) expect(applyChatCommands(engine, bare + note, bare, [])).toEqual({ text: bare, again: bare, control: true });
      const example = "이 일을 /goal 로 해 줘";
      expect(applyChatCommands(engine, example, example, list).text).toBe(example);
    }
    expect(applyChatCommands("claude", said + note, said, list).again).toBe(note.trim());
    expect(hasGoal(said)).toBe(true);
    for (const other of [undefined, "goal", "src/goal 파일", "/goals", "/goal clear", "예시 /goal 작업", "/goal", "/goal.md"]) expect(hasGoal(other)).toBe(false);
  });

  test("/goal의 스킬은 유지하고 네이티브 목표를 안내문으로 대체하지 않는다", () => {
    const list: BotCommand[] = [...items, { kind: "command", name: "goal", description: "" }], said = "/goal /pdf 로 보고서를 끝내 줘";
    const codex = applyChatCommands("codex", said + note, said, list).text;
    expect(codex).toBe(`$pdf 로 보고서를 끝내 줘${note}`);
    for (const engine of ["claude", "antigravity"] as const) {
      const { text } = applyChatCommands(engine, said + note, said, list);
      expect(text).toContain("- /pdf:");
      expect(text).not.toContain("- /goal:");
    }
    expect(applyChatCommands("grok", said, said, list).text).toContain("- /goal:");
  });

  test("Codex에는 `$이름`으로 바꿔 보낸다", () => {
    expect(applyChatCommands("codex", `/pdf 요약하고 /pdf 다시${note}`, "/pdf 요약하고 /pdf 다시", items).text).toBe(`$pdf 요약하고 $pdf 다시${note}`);
  });

  test("모르는 이름이나 그냥 글은 바꾸지 않는다", () => {
    for (const said of ["/모름 해줘", "src/pdf 파일", "그냥 글"]) expect(applyChatCommands("claude", said, said, items)).toEqual({ text: said, again: said });
  });
});

describe("에이전트 내장 명령", () => {
  test("명령은 문장 맨 앞에서만, 별칭은 해당 에이전트에서만 쓴다", () => {
    expect(chatBuiltin("codex", "/persistant 할 일")).toEqual({ name: "persistent", argument: "할 일" });
    for (const value of ["예시 /persistent", "/persistent로", "/persistent/file", "/persistent.txt", "`/persistent`"]) expect(chatBuiltin("codex", value)).toBeNull();
    for (const engine of ["claude", "antigravity"] as const) {
      expect(chatBuiltin(engine, "/persistent")).toBeNull();
      expect(chatBuiltin(engine, "/model")).toMatchObject({ name: "model" });
      expect(applyChatCommands(engine, "/plan 정리", "/plan 정리", chatBuiltins(engine)).again).toBe("/plan 정리");
    }
    const cli = [{ kind: "command" as const, name: "code-review", aliases: ["review"], description: "" }];
    expect(applyChatCommands("claude", "안내\n/review", "/review", cli).promptCommand).toBe("code-review");
    expect(applyChatCommands("claude", "예시 /review", "예시 /review", cli).promptCommand).toBeUndefined();
    expect(applyChatCommands("antigravity", "/grill-me 검토", "/grill-me 검토", chatBuiltins("antigravity")).promptCommand).toBe("grill-me");
    expect(applyChatCommands("codex", "/diff", "/diff", chatBuiltins("codex")).again).toContain("스테이징");
  });
  test("지속 모드는 지원 모델을 확인하고 이전 강도를 복원한다", () => {
    const bot = botOf({ engine: "codex", model: "basic" });
    const listed = { engine: "codex" as const, models: [{ id: "pro", label: "Pro", efforts: ["high" as const, "persistent" as const] }, { id: "basic", label: "Basic", efforts: ["high" as const] }], base: { efforts: ["high" as const] } };
    const current = { model: "pro", effort: "high" as const };
    const on = { ...current, effort: "persistent" as const };
    expect(commandTune("persistent", "", bot, current, listed)).toMatchObject({ tune: on });
    expect(commandTune("persistent", "할 일", bot, on, listed)).toEqual({ tune: on, task: "할 일" });
    expect(commandTune("persistent", "", bot, on, listed, "high")).toEqual({ tune: current });
    expect(commandTune("persistent", "", bot, { model: null, effort: null }, listed)).toMatchObject({ pick: "persistent" });
    expect(commandTune("persistent", "on", bot, current, undefined)).toHaveProperty("error");
    expect(commandTune("model", "basic --reasoning=persistent", bot, current, listed)).toHaveProperty("error");
    expect(commandTune("model", "pro --reasoning=persistent", bot, current, listed)).toEqual({ tune: on });
  });
});

describe("작업 폴더에서 파일 찾기", () => {
  afterEach(() => { forgetBotFiles(); cleanup(); });

  test("이름이 잘 맞는 것부터 보이고, Git이 무시하는 파일과 지운 파일은 뺀다", async () => {
    const root = temporary();
    for (const name of ["src/web/chat-window.tsx", "src/web/window.ts", "docs/windows.md", "build/window.js", "gone-window.ts"]) put(path.join(root, name), "x");
    put(path.join(root, ".gitignore"), "build/\n");
    const git = (...args: string[]) => spawnSync("git", ["-C", root, ...args], { windowsHide: true });
    git("init", "-q"); git("add", "gone-window.ts");
    rmSync(path.join(root, "gone-window.ts"));
    const found = await findBotFiles([root], "window");
    expect(found.items.map((item) => item.at)).toEqual(["src/web/window.ts", "docs/windows.md", "src/web/chat-window.tsx"]);
    expect(found.items[0]).toMatchObject({ kind: "file", name: "window.ts", path: path.join(root, "src", "web", "window.ts") });
    expect((await findBotFiles([root], "web")).items[0]).toMatchObject({ kind: "directory", at: "src/web" });
    expect((await findBotFiles([root], "cwt")).items.map((item) => item.at)).toContain("src/web/chat-window.tsx");
  });

  test("비어 있으면 첫 층을, 폴더 이름 뒤에 `/`를 치면 그 안을 보인다", async () => {
    const root = temporary();
    for (const name of ["src/a.ts", "src/web/b.ts", "README.md", ".secret", "node_modules/x/index.js"]) put(path.join(root, name), "x");
    expect((await findBotFiles([root], "")).items.map((item) => [item.kind, item.at])).toEqual([["directory", "src"], ["file", "README.md"]]);
    const inside = await findBotFiles([root], "src/");
    expect(inside.inside).toEqual({ kind: "directory", name: "src", path: path.join(root, "src"), at: "src" });
    expect(inside.items.map((item) => item.at)).toEqual(["src/web", "src/a.ts"]);
    expect((await findBotFiles([root], "src\\w")).items.map((item) => item.at)).toEqual(["src/web"]);
    // 작업 폴더 밖으로는 나가지 않는다.
    expect((await findBotFiles([root], "../")).inside).toBeUndefined();
    await expect(findBotFiles([root], "x".repeat(500))).rejects.toThrow();
  });

  test("작업 폴더가 여럿이면 폴더 이름을 앞에 적는다", async () => {
    const base = temporary();
    put(path.join(base, "one", "same.ts"), "x"); put(path.join(base, "two", "same.ts"), "x");
    const roots = [path.join(base, "one"), path.join(base, "two"), path.join(base, "없는 폴더")];
    expect((await findBotFiles(roots, "")).items.map((item) => item.at)).toEqual(["one", "two"]);
    expect((await findBotFiles(roots, "same")).items.map((item) => item.at)).toEqual(["one/same.ts", "two/same.ts"]);
    expect((await findBotFiles(roots, "two/")).items.map((item) => item.at)).toEqual(["two/same.ts"]);
  });

  test("점수: 이름이 같은 것, 앞이 같은 것, 낱말 첫머리, 가운데 순이다", () => {
    const score = (rel: string) => fileScore("window", { rel, low: rel, lowName: rel.slice(rel.lastIndexOf("/") + 1) })!;
    const order = ["window", "src/window.ts", "window-a.ts", "chat-window.ts", "xwindow.ts", "window/a.ts"].map(score);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(fileScore("zzz", { rel: "a.ts", low: "a.ts", lowName: "a.ts" })).toBeNull();
  });
});

describe("팝오버의 목록", () => {
  const items: ChatCommand[] = [
    { kind: "skill", name: "relay-memo", description: "메모를 읽습니다" }, { kind: "skill", name: "omd:apply", description: "디자인 적용", aliases: ["omd-apply"] },
    { kind: "skill", name: "code-review", description: "코드 검토" }, { kind: "mcp", name: "mcp:stitch", description: "" }, { kind: "command", name: "compact", description: "대화 요약" },
  ];
  const names = (query: string, filter: ChatCommand["kind"] | null = null, recent: string[] = []) => commandSections(items, query, filter, recent).map((section) => [section.title, section.items.map((item) => item.name)]);

  test("처음에는 최근에 쓴 것과 종류별로, 치면 잘 맞는 순서로 보인다", () => {
    expect(names("", null, ["compact", "지워진 것"])).toEqual([["최근에 쓴 것", ["compact"]], ["스킬", ["relay-memo", "omd:apply", "code-review"]], ["MCP 서버", ["mcp:stitch"]]]);
    expect(names("co")).toEqual([["", ["compact", "code-review"]]]);
    expect(names("apply")).toEqual([["", ["omd:apply"]]]);
    expect(names("omd-a")).toEqual([["", ["omd:apply"]]]);
    expect(names("메모")).toEqual([["", ["relay-memo"]]]);
    expect(names("stitch")).toEqual([["", ["mcp:stitch"]]]);
    expect(names("없는말")).toEqual([]);
    expect(names("", "mcp", ["compact"])).toEqual([["MCP 서버", ["mcp:stitch"]]]);
    expect(matchRange("omd:apply", "App")).toEqual([4, 7]);
  });

  test("고르면 치던 글자를 바꾸고 공백 하나를 두며, 첨부를 빼면 글에서도 지운다", () => {
    expect(insertToken("이거 /co 해줘", { start: 3, end: 6 }, "/compact")).toEqual({ text: "이거 /compact 해줘", caret: 12 });
    expect(insertToken("/co", { start: 0, end: 3 }, "/compact")).toEqual({ text: "/compact ", caret: 9 });
    expect(insertToken("@sr", { start: 0, end: 3 }, "@src/", false)).toEqual({ text: "@src/", caret: 5 });
    expect(folderToken({ at: "내 문서" })).toBe("@\"내 문서/");
    expect(folderToken({ at: "C:" })).toBe("@C:/");
    expect(withoutMention("보고 @src/a.ts 고쳐", "src/a.ts")).toBe("보고 고쳐");
    expect(withoutMention("@\"내 문서/a.md\"", "내 문서/a.md")).toBe("");
  });

  test("절대 경로를 치면 그 폴더를 본다", () => {
    expect(absoluteQuery("C:\\Users\\na", null)).toEqual({ folder: "C:/Users/", filter: "na" });
    expect(absoluteQuery("D:", null)).toEqual({ folder: "D:/", filter: "" });
    expect(absoluteQuery("~/doc", "C:\\Users\\me")).toEqual({ folder: "C:/Users/me/", filter: "doc" });
    expect(absoluteQuery("src/web", null)).toBeNull();
    const entry = (name: string, kind: "file" | "directory", hidden = false) => ({ name, kind, hidden, path: `C:\\w\\${name}`, size: null, modified: null, link: false });
    expect(listingHits({ entries: [entry("b.ts", "file"), entry(".git", "directory", true), entry("src", "directory")] }, "").map((item) => item.at)).toEqual(["C:/w/src", "C:/w/b.ts"]);
  });

  test("최근에 쓴 것을 에이전트마다 기억한다", () => {
    const saved = new Map<string, string>();
    const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
    for (const name of ["a", "b", "a"]) rememberCommand("claude", name, storage);
    rememberCommand("codex", "z", storage);
    expect(recentCommands("claude", storage)).toEqual(["a", "b"]);
    expect(recentCommands("codex", storage)).toEqual(["z"]);
    expect(recentCommands("grok", { getItem: () => "깨진 글" })).toEqual([]);
  });
});
