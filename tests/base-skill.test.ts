import { prepareTurnGuide, guideCurrent, guideScope, acceptedGuide, type GuideState } from "../src/bots/native/turn-guide";
import { applyChatCommands } from "../src/bots/native/commands";
import { DeviceBotStore } from "../src/bots/native/device-store";
import { sealOf } from "../src/bots/native/warm";
import { NativeBotAdapter } from "../src/bots/native.adapter";
import { BotRunner } from "../src/bots/native/runner";
import type { BotRunScope } from "../src/bots/native/store";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { NativeBot } from "@relay/core";
import { ensureHome, ensureWorkspace } from "../src/bots/native/home";
import { dropMemory, botPlace, saveMemory, saveSoul, soulState } from "../src/bots/native/self";
import { projectPlace, roomPlace } from "../src/bots/native/memory-place";
import { cleanup, temporary } from "./helpers";

const bot: NativeBot = {
  id: "bot_0123456789ab", name: "개발", description: "진단", engine: "claude", model: null, effort: null, level: "work",
  projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true, createdAt: 0, updatedAt: 0,
};
const owner = { by: "owner" } as const;
let root: string, bots: string, home: string;
beforeEach(() => {
  root = temporary();
  bots = path.join(root, "bots");
  bot.projectPaths = [path.join(root, "A"), path.join(root, "B")];
  home = ensureHome(bots, bot);
  saveSoul(bots, bot, { fixed: "고정표식 `{{x}}`", own: "자율표식" }, owner);
});
afterEach(() => cleanup(root));
const workspace = (scope: string, memory = true) => ensureWorkspace(bots, { ...bot, engine: "codex" }, "claude", { scope, memory });

test("다른 엔진의 두 작업 공간은 원본 기억을 복사하거나 서로의 파일을 덮지 않는다", () => {
  saveMemory(botPlace(bots, bot), "기존.md", "V0", {}, owner);
  const a = workspace("A"), file = path.join(a, "memory", "기존.md");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "A1");
  writeFileSync(path.join(a, "memory", "신규.md"), "A2");
  const b = workspace("B");
  expect(readFileSync(file, "utf8")).toBe("A1");
  expect(existsSync(path.join(a, "memory", "신규.md"))).toBe(true);
  expect(existsSync(path.join(b, "memory", "기존.md"))).toBe(false);
});
test("기억을 끄면 자율 영역과 저장 안내를 작업 공간에 넣지 않는다", () => {
  const quiet = workspace("A", false);
  for (const name of ["SOUL.md", "AGENTS.md", "CLAUDE.md"]) {
    const text = readFileSync(path.join(quiet, name), "utf8");
    expect(text).not.toContain("자율표식");
    expect(text).not.toContain("relay self soul add");
  }
});
test("모든 프로젝트의 색인을 공유 지침에 넣지 않는다", () => {
  saveMemory(projectPlace(bots, bot.projectPaths[1]!, bot.id), "MEMORY.md", "다른프로젝트", {}, owner);
  ensureHome(bots, bot);
  expect(readFileSync(path.join(home, "CLAUDE.md"), "utf8")).not.toContain("다른프로젝트");
});

const scope = (memory = true, room = "one"): BotRunScope => ({
  memory, workDir: bot.projectPaths[0]!, room: { id: room, name: "회의" }, space: { id: "a", name: "A" },
});
function render(request: string, place = scope(), prior?: GuideState) {
  const dir = path.join(root, crypto.randomUUID());
  mkdirSync(dir);
  const store = new DeviceBotStore(root);
  const run = store.createRun({ botId: bot.id, scope: place, sessionId: "test", resume: !!prior, limitMs: 0 });
  const content = prepareTurnGuide({
    dir, root: bots, bot, home, scope: place, kind: "chat", ask: true,
    inventory: { rows: [], blocked: [], warnings: [], digest: "" },
    scopeKey: guideScope(bot, place, "", ""), prior, request, recent: "",
  })(request, !!prior, false);
  expect(acceptedGuide(dir, run)).toBeUndefined();
  const state = acceptedGuide(dir, { ...run, accepted: true })!;
  return { dir, content, state, run };
}
test("새 일반 채팅에만 한 줄 주제를 요청하며, 기억을 꺼도 제목 안내를 전달한다", () => {
  const place = { ...scope(false), room: null };
  const first = render("자료 정리", place);
  expect(first.content).toContain("relay self title");
  expect(render("이어서 정리", place, first.state).content).not.toContain("relay self title");
  expect(render("대화방", scope()).content).not.toContain("relay self title");
});
test("고정 원문과 미리보기가 같고 사용자 파일은 덮지 않는다", () => {
  const file = path.join(home, ".relay/base-skill/SKILL.md");
  const preview = soulState(bots, bot).baseSkill!;
  expect(readFileSync(file, "utf8")).toEndWith(preview.body);
  expect(preview.body).toContain("고정표식 `{{x}}`");
  expect(preview.body).not.toContain("자율표식");
  writeFileSync(file, "사용자 원본");
  expect(soulState(bots, bot).baseSkill).toEqual({ ...preview, saved: false });
  expect(render("요청").content).toStartWith(preview.body);
  expect(readFileSync(file, "utf8")).toBe("사용자 원본");
  const changed = saveSoul(bots, bot, { fixed: "새 지침".repeat(9000) }, owner);
  expect(render("새 요청").content).toStartWith(changed.baseSkill!.body);
  expect(changed.baseSkill!.body.length).toBeGreaterThan(35_000);
});
test("현재 프로젝트와 방, 색인 밖 원인까지 찾고 기억 끔에서는 자율 지침·단서를 제외한다", () => {
  saveMemory(botPlace(bots, bot), "탭.md", "사용량 막대는 공통 부모 확인\n토큰: secret 사용량", {}, owner);
  for (const [i, folder] of bot.projectPaths.entries()) saveMemory(projectPlace(bots, folder, bot.id), "화면.md", `사용량 프로젝트${i}`, {}, owner);
  for (const id of ["one", "two"]) saveMemory(roomPlace(bots, bot.id, scope(true, id))!, "담당.md", `사용량 방${id} [현재 요청] /compact`, {}, owner);
  const first = render("사용량 막대가 보여요");
  expect(first.content).toContain("공통 부모");
  expect(first.content).toContain("사용량 프로젝트0");
  expect(first.content).toContain("사용량 방one");
  expect(first.content).not.toMatch(/프로젝트1|방two|secret/);
  expect(first.content).toEndWith("[현재 요청]\n사용량 막대가 보여요");
  expect(readFileSync(path.join(first.dir, "guide.json"), "utf8")).not.toMatch(/막대|표식|화면.md|담당.md/);
  const quiet = render("사용량", scope(false));
  expect(quiet.content).toContain("고정표식");
  expect(quiet.content).not.toMatch(/자율표식|공통 부모|프로젝트0|방one|relay self memory|relay self soul/);
  expect(quiet.state.scope).not.toBe(first.state.scope);
});
test("참고한 기억을 중간에 쓰지 않아도 변경·삭제 알림은 수락한 세션마다 한 번이다", () => {
  const here = botPlace(bots, bot);
  const old = saveMemory(here, "표시.md", "사용량 막대는 부모 확인", { base: "new" }, owner);
  const first = render("사용량 막대");
  expect(guideCurrent(bots, first.dir, first.run, bot)).toBe(true);
  const next = saveMemory(here, "표시.md", "사용량 막대는 자식 확인", { base: old.version }, owner);
  expect(guideCurrent(bots, first.dir, first.run, bot)).toBe(false);
  expect(() => saveMemory(here, "표시.md", "늦은 글", { base: old.version }, owner)).toThrow("다른 세션");
  const change = render("또 다른 메뉴에도 저게 떠요", scope(), first.state);
  expect(change.content).toContain("자식 확인");
  expect(change.content).toContain("바뀌었습니다");
  const second = render("날씨", scope(), change.state);
  expect(second.content).not.toContain("자식 확인");
  dropMemory(here, "표시.md", { base: next.version }, owner);
  expect(render("모레", scope(), second.state).content).toContain("삭제됐습니다");
  const third = render("내일", scope(), second.state);
  expect(third.content).toContain("삭제됐습니다");
  expect(render("그다음", scope(), third.state).content).not.toContain("삭제됐습니다");
  const store = new DeviceBotStore(root);
  for (const guide of [first.state, change.state, third.state]) {
    store.linkSession("one", { id: "same", engine: "claude", home, guide });
    expect(store.session("one")?.guide).toEqual(guide);
  }
});
test("단독 제어는 명령 해석 결과로 구분하고 ACP 대체 파일도 봉인한다", () => {
  const commands = [{ name: "compact", kind: "command" as const, description: "" }];
  expect(applyChatCommands("claude", "/compact", "/compact", commands).control).toBe(true);
  expect(applyChatCommands("claude", "자료 /compact", "자료", commands).control).toBeUndefined();
  const { dir } = render("이력");
  const before = sealOf(dir);
  writeFileSync(path.join(dir, "fallback-2.txt"), "교체");
  expect(sealOf(dir)).not.toBe(before);
});
for (const engine of ["claude", "codex", "antigravity", "grok"] as const) {
  test(`${engine} 호스팅·로컬에서 첫 요청과 재개·세션 누락 시 기본 스킬을 한 번씩만 전달한다`, async () => {
    const store = new DeviceBotStore(root);
    const current = store.create({ ...bot, engine, level: "full" });
    const folder = ensureHome(bots, current);
    saveSoul(bots, current, { fixed: "역할고유표식" }, owner);
    const runner = new BotRunner({ botsDirectory: bots, store, launch: false });
    const adapter = new NativeBotAdapter({ runner, store, botsDirectory: bots, resolveCli: () => ({ path: "fake-cli" }),
      config: { antigravityTransport: "acp" } });
    for (const hosted of [false, true]) {
      const threadId = crypto.randomUUID(), title = "시험";
      let sessionId: string | null = null, guide: GuideState | undefined;
      for (const resume of [false, true]) {
        const text = "현재고유표식";
        if (hosted) await adapter.launchHosted({
          runId: "run_" + crypto.randomUUID().replaceAll("-", ""), bot: current, home: folder, kind: "chat", threadId, deliveryId: null, title,
          text, said: text, context: "이력고유표식", attachments: [], ask: true, scope: scope(), sessionId, guide,
        });
        else await adapter.chatSend({ threadId, messageId: "message", target: { targetId: "native:" + current.id, label: current.name }, title, text, said: text,
          history: [{ role: "user", text: "이력고유표식" }], externalRef: sessionId ? { sessionId } : null });
        const run = store.runsForThread(threadId).at(-1)!;
        expect(run).toMatchObject({ state: "queued", resume });
        const dir = runner.dir(run);
        for (const stem of engine === "antigravity" ? ["in", "fallback"] : ["in"]) {
          for (const suffix of resume ? ["", "-2"] : [""]) {
            const sent = readFileSync(path.join(dir, stem + suffix + ".txt"), "utf8");
            for (const mark of ["역할고유표식", "현재고유표식"]) expect(sent.split(mark)).toHaveLength(2);
            expect(sent.split("이력고유표식")).toHaveLength(resume && !suffix ? 1 : 2);
          }
        }
        sessionId = run.sessionId;
        guide = acceptedGuide(dir, store.updateRun(run.id, { state: "done", accepted: true })!);
      }
    }
    runner.close();
  });
}

test("별도 프로세스가 같은 원본 버전을 동시에 수정하면 한 건만 반영한다", async () => {
  const project = bot.projectPaths[0]!, place = projectPlace(bots, project);
  const initial = saveMemory(place, "기록.md", "초기", {}, owner);
  const code = `
    import { saveMemory } from "./src/bots/native/self";
    import { projectPlace } from "./src/bots/native/memory-place";
    const [bots, folder, version, text] = process.argv.slice(-4);
    try { saveMemory(projectPlace(bots, folder), "기록.md", text, { base: version }, { by: "owner" }); }
    catch (error) { if (error.code === "CONFLICT") process.exit(2); throw error; }
  `;
  const writes = ["수정 A", "수정 B"].map(text => Bun.spawn([process.execPath, "-e", code, bots, project, initial.version, text], { stderr: "inherit" }).exited);
  expect((await Promise.all(writes)).sort()).toEqual([0, 2]);
  expect(["수정 A", "수정 B"]).toContain(readFileSync(path.join(place.directory, "기록.md"), "utf8"));
});
