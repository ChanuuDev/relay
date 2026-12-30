#!/usr/bin/env bun
import { Command, CommanderError } from "commander";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { summaryAdvice, testRemoteConnection } from "@relay/core";
import { hostname } from "node:os";
import { loadConfig, modeOf, remoteUrl, type Config } from "./config";
import { environment, isStaging } from "./environment";
import { enterStaging } from "./staging";
import { runTrialAgent } from "./staging-agent";
import { noLocalAutostart, RemoteClient } from "./remote/client";
import { RemoteSessions, type SessionAccess } from "./remote/sessions";
import { migrate } from "./remote/migrate";
import { openDatabase } from "./db/database";
import { errorBody, invalid, RelayError, storageError } from "./errors";
import { gitClue } from "./git";
import { SESSION_COMPACT_PROMPT, SESSION_START_PROMPT } from "./hooks/context";
import { autoInstallHostHooks, installHostHooks } from "./hooks/install";
import { transcriptModels } from "./hooks/transcript";
import { EXPORT_FORMAT, NoteStore, parseExport, parseExportImages, type NoteItem } from "./notes/notes.store";
import { findText, listText, MemoIndex, searchText } from "./notes/memo";
import { readNotes } from "./notes/source";
import { embedCommands, memoDocCommands, rankedSearch, repoName, searchNotes, semanticLinks, toHits, withIndex } from "./notes/embed-cli";
import { blueprintCommands, inboxCommands } from "./blueprint/blueprint-cli";
import { memoWriteCommands } from "./notes/memo-write";
import { turnGuard } from "./bots/native/materials";
import { taskCommands } from "./planner/task-cli";
import { eventCommands } from "./planner/event-cli";
import { loopCommands } from "./planner/loop-cli";
import { registerRelease } from "./release/cli";
import { registerStage } from "./stage/cli";
import { storageCommands } from "./storage/cli";
import { ensureLocal } from "./storage/local-runtime";
import { graphml, GraphTool, linkedText, mapText, mermaid, neighborsText, pathResultText, suggestText, type GraphSource, type SessionScope } from "./notes/graph";
import { DEFAULT_BUDGET, MAX_BUDGET, MIN_BUDGET } from "./web/lib/graph-context";
import { parseSearch, type NoteList, type NoteMeta } from "@relay/core";
import { copyToClipboard } from "./output/clipboard";
import { render } from "./output/human";
import { browse, copyNotice, interactiveTerminal, terminalContext } from "./output/interactive";
import { terminalWidth } from "./output/terminal";
import { SessionRepository } from "./session/session.repository";
import { ALIASES, HOOK_SUMMARY, PROVIDERS, SessionService, type ProviderAlias } from "./session/session.service";
import type { NewSession, Session } from "./session/session.types";
import { installSkills } from "./skills/install";
import { directory } from "./validation";
import { handoffMarkdown } from "./web/lib/handoff";
import { sessionCommand } from "./web/lib/session-context";
import { checkSameEnvironment, freePort, parseLaunchUrl, probe, reservedPortRange, runningDataDirectory, startDetached, stopServer } from "./web/control";
import { steeringSteps } from "./bots/native/antigravity-live";
import { runShim } from "./bots/native/shim";
import { inventoryCommands } from "./bots/native/inventory-cli";
import { botCommands } from "./bots/native/bot-cli";
import { selfCommands } from "./bots/native/self-cli";
import { roomCommands } from "./chat/room-cli";
import { accountCommands } from "./bots/native/account-cli";
import { connectorCommands } from "./bots/native/connector-cli";
import { version } from "../package.json";

const program = new Command().name("relay").description("로컬 AI Agent 세션 기록과 브라우저 조회")
  .version(version).option("--data-dir <path>", "저장소 절대경로 (RELAY_DATA_DIR보다 우선)")
  .option("--json", "데이터 명령의 JSON 출력")
  .option("--codex", "최근 Codex 세션 조회 (latest codex)")
  .option("--claude", "최근 Claude 세션 조회 (latest claude)")
  .option("--grok", "최근 Grok 세션 조회 (latest grok)")
  .option("--cursor", "최근 Cursor 세션 조회 (latest cursor)")
  .option("--gemini", "최근 Antigravity(Gemini) 세션 조회 (latest gemini)")
  .showSuggestionAfterError(false).exitOverride()
  .configureOutput({ writeErr: () => {} });

const shortcuts = ALIASES;
program.hook("preAction", (_command, actionCommand) => {
  const selected = shortcuts.filter(alias => program.opts()[alias]);
  if (selected.length > 1) invalid(`${shortcuts.map(alias => `--${alias}`).join(", ")} 중 하나만 지정하세요.`);
  if (selected.length && actionCommand !== program) invalid("최근 세션 조회 옵션은 다른 명령과 함께 사용할 수 없습니다.");
});
program.action((options, command: Command) => {
  const alias = shortcuts.find(alias => options[alias]);
  if (alias) return run(command, false, s => s.latest(alias));
  program.outputHelp();
});

/** 사람에게 알리는 저장소 자리. PostgreSQL을 쓰면 relay.db가 아니라 폴더를 알린다. */
const storePath = (config: Config) => config.storage ? config.dataDirectory : config.databasePath;
const STATUS_HELP = "작업 상태: working | blocked | handoff | done";
const shell = () => process.platform === "win32" ? "powershell" : "bash";

async function run(command: Command, write: boolean, action: (service: SessionAccess, config: ReturnType<typeof loadConfig>) => unknown, notes: string[] = []) {
  const options = command.optsWithGlobals();
  const config = loadConfig(options.dataDir);
  const db = config.mode === "remote" ? null : openDatabase(config, !write);
  // A record written from the CLI carries the working tree as it stands; reads never touch git.
  const service = db ? new SessionService(new SessionRepository(db), config.retentionDays, write ? gitClue : undefined) : new RemoteSessions(new RemoteClient(config), write ? gitClue : undefined);
  if (service instanceof RemoteSessions && !write) await service.client.flush();
  let picked: Session | undefined;
  try {
    let result: unknown;
    try { result = await action(service, config); }
    catch (error) {
      if (error instanceof RelayError && error.code === "SESSION_NOT_FOUND" && error.details?.relayId &&
        typeof error.details.providerSessionId === "string" && typeof error.details.provider === "string") {
        const command = sessionCommand({ providerSessionId: error.details.providerSessionId, provider: error.details.provider }, config.dataDirectory, shell());
        error.message += ` 다음 명령으로 조회하세요:\n${command}`;
        error.details = { ...error.details, command, shell: shell() };
      }
      throw error;
    }
    // Notes on the shape of a summary ride with the result: a field in JSON, a line on stderr otherwise.
    if (options.json) return void process.stdout.write(JSON.stringify(notes.length ? { ...result as object, advice: notes } : result) + "\n");
    process.stderr.write(notes.map(note => `참고: ${note}\n`).join(""));
    if ((result as { queued?: boolean }).queued) return void process.stdout.write("원격 전송 대기 중\n");
    const space = terminalWidth();
    const lines = render(result, space);
    // The reader browses the same rows in the terminal, then keeps the plain table in the scrollback.
    // A list keeps the store open meanwhile, so the picked row can show its history and connections.
    const listed = Array.isArray((result as { items?: unknown }).items);
    picked = interactiveTerminal() && lines.some(line => line.owner)
      ? await browse(lines, space, listed && service instanceof SessionService ? { detail: session => render(inspect(service, session), space) } : {}) : undefined;
    process.stdout.write(lines.map(line => line.text).join("\n") + "\n");
  } finally { db?.close(); }
  // The clipboard runs after the view is gone, so a slow tool never delays closing it.
  // stdout stays the table alone; what the reader picked is status, so it goes to stderr.
  if (picked) process.stderr.write(copyNotice(picked, await copyToClipboard(terminalContext(picked, config))) + "\n");
}

/** A picked row shows what the browser's detail panel shows; a row the store has since dropped still shows itself. */
function inspect(service: SessionService, session: Session): unknown {
  try { return service.inspect(session.id); } catch { return { session }; }
}

const SUMMARY_HELP = "한두 문장 뒤 빈 줄, 그 뒤 '- 항목: 내용' 개조식 (1~4000자)";
const SUMMARY_FILE_HELP = "요약을 UTF-8 파일에서 읽음 (-는 표준 입력). 여러 줄 요약을 셸 인용 없이 넘길 때";

/** The summary a write command was given: the option itself, or a UTF-8 file (`-` reads standard input). */
function givenSummary(o: { summary?: string; summaryFile?: string }): string {
  if ((o.summary === undefined) === (o.summaryFile === undefined)) invalid("--summary <text> 와 --summary-file <파일> 중 하나만 지정하세요.");
  if (o.summary !== undefined) return o.summary;
  let bytes: Uint8Array;
  try { bytes = readFileSync(o.summaryFile === "-" ? 0 : o.summaryFile!); }
  catch { return invalid(`--summary-file: 읽을 수 없습니다: ${o.summaryFile}`); }
  // A shell that pipes in its own code page would store broken text, so anything but UTF-8 is refused.
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return invalid("--summary-file: UTF-8 텍스트가 아닙니다. UTF-8로 저장하거나 --summary 인자로 넘기세요."); }
}

function creation(command: Command) {
  return command.requiredOption("--provider <provider>", "제공자 회사 식별자: openai/anthropic/xai/cursor/google 등")
    .requiredOption("--agent <agent>", "도구 식별자: codex/claude-code/grok/cursor-agent/antigravity 등")
    .requiredOption("--session-id <id>", "새 세션의 실제 Agent Session ID")
    .option("--summary <text>", `첫 기록 요약. ${SUMMARY_HELP}`)
    .option("--summary-file <path>", SUMMARY_FILE_HELP)
    .option("--session-name <name>", "세션 이름 (최대 200자)")
    .option("--model <model>", "모델 (미지정 시 null)")
    .option("--status <status>", STATUS_HELP)
    .option("--cwd <path>", "존재하는 작업 디렉터리 절대경로");
}

creation(program.command("record").description("세션 정보 첫 기록"))
  .action((options: NewSession & { summaryFile?: string }, command: Command) => {
    const summary = givenSummary(options);
    return run(command, true, s => s.record({ ...options, summary }), summaryAdvice(summary));
  });
creation(program.command("continue <session-id>").description("이전 세션 기록에 새 세션 연결"))
  .option("--parent-provider <provider>", "부모 세션의 제공자")
  .action((id: string, options: NewSession & { parentProvider?: string; summaryFile?: string }, command: Command) => {
    const summary = givenSummary(options);
    return run(command, true, s => s.record({ ...options, summary }, id, options.parentProvider), summaryAdvice(summary));
  });

program.command("update").description("진행 요약과 이력 추가. 이름과 작업 상태는 준 것만 바뀐다")
  .requiredOption("--session-id <id>", "Agent Session ID")
  .option("--summary <text>", `진행 요약. ${SUMMARY_HELP}`)
  .option("--summary-file <path>", SUMMARY_FILE_HELP)
  .option("--provider <provider>", "제공자 (ID 충돌 시 필수)")
  .option("--session-name <name>", "세션 이름 변경 (최대 200자)")
  .option("--status <status>", STATUS_HELP)
  .action((o, c: Command) => {
    const summary = givenSummary(o);
    return run(c, true, s => s.update(o.sessionId, summary, o.provider, { sessionName: o.sessionName, status: o.status }), summaryAdvice(summary));
  });
program.command("show <session-id>").description("Agent Session ID로 세션 상세 조회 (Relay 내부 ID 아님)")
  .option("--provider <provider>", "제공자 (ID 충돌 시 필수)").option("--history", "진행 이력 포함")
  .option("--limit <number>", "이력 페이지 크기 (1~100, 기본 50)").option("--offset <number>", "이력 offset (기본 0)")
  .action((id: string, o, c: Command) => run(c, false, s => s.show(id, o.provider, o.history, o)));
program.command("chain <session-id>").description("처음 세션부터 이어받은 세션까지 작업 흐름 전체 조회")
  .option("--provider <provider>", "제공자 (ID 충돌 시 필수)")
  .action((id: string, o, c: Command) => run(c, false, s => s.chain(id, o.provider)));
program.command("handoff <session-id>").description("요약·이력·흐름·재개 명령을 담은 인계 문서(Markdown) 출력")
  .option("--provider <provider>", "제공자 (ID 충돌 시 필수)")
  .option("--limit <number>", "담을 이력 건수 (1~100, 기본 50)")
  .option("--shell <shell>", "명령 인용 셸: powershell | bash (기본은 현재 OS)")
  .action((id: string, o, c: Command) => run(c, false, async (s, config) => {
    if (o.shell !== undefined && o.shell !== "powershell" && o.shell !== "bash") invalid("shell: powershell 또는 bash를 입력하세요.");
    const packet = await s.packet(id, o.provider, { limit: o.limit });
    return { schemaVersion: 1, sessionId: packet.session.id,
      markdown: handoffMarkdown({ ...packet, childrenTotal: packet.childrenPage.total, updatesTotal: packet.updatesPage.total },
        { shell: o.shell ?? shell(), storeDirectory: config.dataDirectory }) };
  }));
program.command("list").description("세션 테이블 조회")
  .option("--provider <provider>", "제공자").option("--agent <agent>", "도구")
  .option("--cwd <path>", "작업 경로 정확히 일치").option("--query <text>", "이름·ID·요약·경로 부분 검색")
  .option("--status <status>", STATUS_HELP).option("--pinned", "고정한 세션만")
  .option("--limit <number>", "페이지 크기 (1~100, 기본 50)").option("--offset <number>", "offset (기본 0)")
  .action((o, c: Command) => run(c, false, s => s.list({ ...o, q: o.query })));
program.command("latest <provider>").description(`${ALIASES.join(" / ")} 중 명시한 출처의 최근 Relay 기록`)
  .option("--cwd <path>", "명시한 작업 경로 내에서만 조회")
  .action((alias: string, o, c: Command) => run(c, false, s => s.latest(alias, o.cwd)));
program.command("pin <session-id>").description("보관 기간과 종료 정리에서 제외하도록 세션 고정")
  .option("--provider <provider>", "제공자 (ID 충돌 시 필수)")
  .action((id: string, o, c: Command) => run(c, true, s => s.pin(id, true, o.provider)));
program.command("unpin <session-id>").description("세션 고정 해제")
  .option("--provider <provider>", "제공자 (ID 충돌 시 필수)")
  .action((id: string, o, c: Command) => run(c, true, s => s.pin(id, false, o.provider)));
program.command("delete <session-id>").description("세션 기록과 이력 삭제. 이어받은 세션이 있으면 --force로 연결을 끊고 삭제")
  .option("--provider <provider>", "제공자 (ID 충돌 시 필수)")
  .option("--force", "이어받은 세션의 연결을 끊고 삭제")
  .action((id: string, o, c: Command) => run(c, true, s => s.delete(id, o.provider, Boolean(o.force))));

const notes = program.command("notes").description("메모 내보내기·가져오기 (다른 PC나 저장소로 옮길 때)");
notes.command("export <file>").description("모든 메모와 폴더를 JSON 파일로 내보냄 (같은 이름의 파일은 덮어씀)")
  .action((file: string, _o, c: Command) => withNotes(c, false, async store => {
    const data = await store.exportAll();
    const target = path.resolve(file);
    try { writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`); }
    catch { throw new RelayError("FILE_WRITE_FAILED", `파일을 쓸 수 없습니다: ${target}`, 5, 500); }
    const count = (kind: string) => data.items.filter(item => item.kind === kind).length;
    const result = { schemaVersion: 1, path: target, notes: count("note"), folders: count("folder") };
    return [result, `메모 ${result.notes}개 · 폴더 ${result.folders}개를 내보냈습니다: ${target}`];
  }));
notes.command("import <file>").description("내보낸 JSON 파일의 메모를 합침. 없는 항목은 넣고, 같은 항목은 더 최근에 고친 쪽을 남기며 아무것도 지우지 않음")
  .action((file: string, _o, c: Command) => {
    const raw = readExport(path.resolve(file));
    const items = parseExport(raw);
    const images = parseExportImages(raw);
    return withNotes(c, true, async store => {
      const result = await store.merge(items, images);
      return [result, `메모를 가져왔습니다: 추가 ${result.added} · 갱신 ${result.updated} · 그대로 ${result.kept}`];
    });
  });

// AI 에이전트가 메모를 컨텍스트로 읽는다. 쓰기와 고치기는 메모 API(POST /api/v1/notes)로 하며, 방법은 relay-memo 스킬에 있다.
const memo = program.command("memo").description("AI 에이전트용 메모: 목록·찾기·검색, 쓰기·고치기(write·mkdir), 그림·파일·링크 첨부(attach) (relay-memo 스킬 참고)")
  .option("--list", "폴더 트리와 메모 ID 목록 (본문 없음)")
  .option("--folder <id>", "--list를 이 폴더 아래로 좁힘")
  .option("--find <id>", "메모 ID로 제목·위치·본문 읽기. 폴더 ID면 그 아래 모든 메모를 함께 보임 (ID 앞 6자 이상도 받음)")
  .option("--search <text>", "메모 검색: 낱말과 뜻으로 찾아 관련 있는 순서대로 맞은 절과 함께 보임 (의미 색인이 없으면 낱말로만)")
  .option("--mode <mode>", "--search 방식: hybrid(낱말+의미, 기본) | keyword(낱말) | semantic(의미) | exact(띄어 쓴 낱말이 글자 그대로 모두 든 메모·폴더)")
  .option("--type <types>", "--search를 문서 유형으로 좁힘: memo,knowledge,design,decision (쉼표로 여럿)")
  .option("--status <statuses>", "--search를 문서 상태로 좁힘: draft,adopted,superseded")
  .option("--project <name>", "--search를 프로젝트로 좁힘")
  .option("--history", "--search에서 대체된 문서도 감점 없이 봄")
  .option("--limit <number>", "--search로 보일 메모 수 (1~50, 기본 10)")
  .option("--all", "--search에서 작업 중인 저장소의 프로젝트 문서를 앞에 두지 않고 전체에서 고르게 찾음")
  .action(async (o: { list?: boolean; folder?: string; find?: string; search?: string; mode?: string; type?: string; status?: string; project?: string; history?: boolean; limit?: string; all?: boolean }, c: Command) => {
    const picked = [o.list === true, o.find !== undefined, o.search !== undefined].filter(Boolean).length;
    if (picked > 1) invalid("--list, --find, --search 중 하나만 지정하세요.");
    if (o.folder !== undefined && !o.list) invalid("--folder는 --list와 함께 씁니다.");
    if (o.search === undefined && [o.mode, o.type, o.status, o.project, o.history, o.limit, o.all].some((value) => value !== undefined)) invalid("--mode, --type, --status, --project, --history, --limit, --all은 --search와 함께 씁니다.");
    if (!picked) return void process.stdout.write(c.helpInformation());
    const config = loadConfig(c.optsWithGlobals().dataDir);
    if (o.search !== undefined && o.mode !== "exact") {
      if (!o.search.trim()) invalid("검색어를 입력하세요.");
      // 관련 있는 순서로 찾는다. 원격 서버가 아직 검색 API를 모르는 옛 판이면 아래의 글자 그대로 찾기로 답한다.
      const ranked = await rankedSearch(config, o.search, o);
      if (ranked) return void process.stdout.write(c.optsWithGlobals().json ? `${asciiJson(ranked.data)}\n` : ranked.text.replace(/\n*$/, "\n"));
    }
    const index = await memoIndex(config);
    if (o.find !== undefined) {
      // 읽는 자리에서 문서 정보(설계서·채택 등)를 함께 보인다. 문서 정보를 읽지 못해도(옛 서버) 메모는 보인다.
      const found = index.find(o.find);
      let metas: Map<string, NoteMeta> | null = null;
      try { metas = new Map((await withIndex(config, (api) => api.metaList())).items.map((meta) => [meta.noteId, meta])); } catch { /* 옛 서버는 문서 정보 API가 없거나 다른 모양으로 답한다. */ }
      const data = found.item.kind === "note" && metas ? { ...found, meta: metas.get(found.item.id) ?? null } : found;
      return void process.stdout.write(c.optsWithGlobals().json ? `${asciiJson(data)}\n` : findText(data, metas ?? undefined).replace(/\n*$/, "\n"));
    }
    const [data, text] = o.list ? withText(index.list(o.folder), listText) : withText(index.search(o.search!), searchText);
    process.stdout.write(c.optsWithGlobals().json ? `${asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));
  });
const withText = <T,>(data: T, text: (value: T) => string): [T, string] => [data, text(data)];
/** 한글 등 ASCII 밖 글자를 \uXXXX로 적은 JSON. Windows PowerShell 5.1은 다른 프로그램의 출력을 시스템 코드 페이지(CP949 등)로 읽어
 *  UTF-8 한글을 깨뜨리는데, 에이전트가 그 값을 고쳐 메모 API로 돌려보내면 메모가 망가진다. 이렇게 적으면 어느 셸에서 읽어도 같은 값이다. */
const asciiJson = (value: unknown) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** 메모 목록 하나로 찾기·검색을 한다. 원격 모드면 원격 서버의 메모를 읽는다. api는 쓰기에 쓸 이 PC의 Relay 웹 서버 주소다. */
async function memoIndex(config: ReturnType<typeof loadConfig>): Promise<MemoIndex> {
  const data = await readNotes(config), guard = turnGuard(config);
  return new MemoIndex(guard ? await guard.noteItems(data.items) : data.items, data.revision, `http://${config.webHost}:${config.webPort}`);
}

memoDocCommands(memo, { asciiJson, memoIndex });
// 에이전트가 메모를 쓰고 고친다(설계 메모 등). 쓰는 법은 relay-memo·relay-task 스킬에 있다.
memoWriteCommands(memo, { asciiJson, memoIndex });
// 메모 의미 검색의 색인과 임베딩 서버. 쓰는 법은 relay-embedding 스킬에 있다.
embedCommands(program, { asciiJson, memoIndex });
// 노드로 조립한 메모 설계도와 봇 전달. 쓰는 법은 relay-blueprint 스킬에 있다.
blueprintCommands(program, { asciiJson, memoIndex });
inboxCommands(program, { asciiJson });
// 설계를 Task로 쪼개 등록하고 업무 보드에서 하나씩 진행한다. 쓰는 법은 relay-task 스킬에 있다.
taskCommands(program, { asciiJson, memoIndex });
loopCommands(program, { asciiJson, memoIndex });
eventCommands(program, { asciiJson, memoIndex });
// Relay 내장 봇(Relay가 에이전트 CLI를 직접 띄우는 봇)을 만들고 권한을 바꾼다. 봇 자신은 쓸 수 없다.
botCommands(program, { asciiJson });
inventoryCommands(program, asciiJson);
// 봇이 자신의 성격(SOUL.md 자율 영역)·기억·스킬을 스스로 다듬는다. 봇의 차례 안에서만 쓴다.
selfCommands(program, { asciiJson });
// 대화방(Messenger)에서 도는 봇이 그 방과 안건을 보고, 자료를 잇고, 안건을 닫는다. 봇의 차례 안에서만 쓴다.
roomCommands(program, { asciiJson, memoIndex });
accountCommands(program, { asciiJson });
connectorCommands(program, { asciiJson });

// 메모 지식 그래프를 AI 에이전트의 작업 맥락으로 읽는다. 메모 앱의 그래프 보기와 같은 계산을 쓰며, 쓰는 법은 relay-graph 스킬에 있다.
const graph = program.command("graph").description("AI 에이전트용 메모 지식 그래프: 지도·맥락 묶음·이웃·경로·제안 연결 (relay-graph 스킬 참고)");
const collect = (value: string, list: string[]) => [...list, value];
const withSessions = (command: Command) => command.option("--sessions <scope>", "함께 볼 작업 세션: linked(메모와 이어진 세션, 기본) | all | none");
/** 정해진 범위의 정수 옵션. */
function whole(value: string | undefined, name: string, min: number, max: number, fallback: number) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) invalid(`${name}: ${min}~${max} 사이의 정수를 입력하세요.`);
  return number;
}
withSessions(graph.command("map").description("그래프 전체 지도: 주제 묶음·중심 메모·다리 메모·주제 사이의 틈·제안 연결·연결 없는 메모"))
  .option("--limit <number>", "항목마다 보일 수 (1~30, 기본 8)")
  .action((o: { sessions?: string; limit?: string }, c: Command) => graphRead(c, o.sessions, (tool) => withText(tool.map(whole(o.limit, "--limit", 1, 30, 8)), mapText)));
withSessions(graph.command("context [query...]").description("질의나 중심 메모에서 그래프를 따라 고른 맥락 묶음: 핵심 메모 본문·주변 메모·관계·이어진 작업 세션을 토큰 한도 안에"))
  .option("--from <id>", "중심으로 삼을 메모·폴더·세션 ID, #태그, 하나뿐인 제목 (여러 번 줄 수 있음)", collect, [])
  .option("--project [path]", "작업 폴더에서 돈 세션과 이어진 메모를 중심으로 삼음 (경로를 생략하면 지금 폴더)")
  .option("--budget <tokens>", `토큰 한도 어림 (${MIN_BUDGET}~${MAX_BUDGET}, 기본 ${DEFAULT_BUDGET})`)
  .option("--brief", "본문 없이 제목·한 줄·이유만 (먼저 훑어볼 때)")
  .option("--raw", "비밀번호·토큰처럼 보이는 값을 가리지 않음")
  .option("--lexical", "질의를 낱말로만 찾음(의미 검색을 쓰지 않음)")
  .action(async (words: string[], o: { sessions?: string; from: string[]; project?: string | boolean; budget?: string; brief?: boolean; raw?: boolean; lexical?: boolean }, c: Command) => {
    const query = words.join(" ").trim();
    if (!query && !o.from.length && o.project === undefined) invalid("질의나 --from <ID>, --project를 주세요. 예: relay graph context \"배포 순서\" 또는 relay graph context --from <메모 ID>");
    const project = o.project === undefined ? undefined : directory(typeof o.project === "string" ? o.project : process.cwd(), false);
    // 질의가 있으면 서버의 검색(낱말 + 의미)으로 씨앗을 고른다. 검색하지 못하면 그래프 안의 낱말 검색만으로 고른다.
    let hits: ReturnType<typeof toHits> | undefined;
    // 저장소 안에서 부르면 그 저장소에서 등록한 문서의 프로젝트를 앞에 둔다(다른 프로젝트의 같은 종류 문서가 씨앗이 되지 않게).
    const repo = repoName(process.cwd());
    if (query && !o.lexical) try { hits = toHits(await searchNotes(loadConfig(c.optsWithGlobals().dataDir), parseSearch({ query: query.slice(0, 500), limit: 12, ...(repo ? { filters: { sourceRepo: repo } } : {}) }))); } catch { /* 낱말로만 찾는다. */ }
    return graphRead(c, o.sessions, (tool) => {
      const result = tool.context({ query, seeds: o.from, project, budget: whole(o.budget, "--budget", MIN_BUDGET, MAX_BUDGET, DEFAULT_BUDGET), brief: o.brief === true, redact: o.raw !== true, ...(hits?.length ? { hits } : {}) });
      return [result, result.text];
    });
  });
withSessions(graph.command("neighbors <id>").description("어떤 점에 이어진 점들 (가까운 단계부터, 강한 관계부터)"))
  .option("--depth <number>", "몇 단계까지 (1~3, 기본 1)")
  .action((id: string, o: { sessions?: string; depth?: string }, c: Command) => graphRead(c, o.sessions, (tool) => withText(tool.neighbors(id, whole(o.depth, "--depth", 1, 3, 1)), neighborsText)));
withSessions(graph.command("path <from> <to>").description("두 점을 잇는 가장 가까운 길 (어떤 메모를 거쳐 이어지는지)"))
  .action((from: string, to: string, o: { sessions?: string }, c: Command) => graphRead(c, o.sessions, (tool) => withText(tool.path(from, to), pathResultText)));
withSessions(graph.command("suggest").description("제안 연결: 아직 링크로 잇지 않았지만 이으면 좋을 메모 쌍과 그 이유"))
  .option("--limit <number>", "보일 수 (1~100, 기본 12)").option("--for <id>", "이 메모와 이을 것만").option("--semantic", "뜻이 가까워서 나온 제안만(의미 색인이 있을 때)")
  .action((o: { sessions?: string; limit?: string; for?: string; semantic?: boolean }, c: Command) => graphRead(c, o.sessions, (tool) => withText(tool.suggest(whole(o.limit, "--limit", 1, 100, 12), o.for, o.semantic === true), suggestText)));
withSessions(graph.command("link <from> <to>").description("<from> 메모 본문 끝에 <to>(메모·폴더·작업 세션)로 가는 링크 한 줄을 적음 (이미 이어져 있으면 그대로 둠)"))
  .option("--why <text>", "링크 옆에 적을 이유 한 줄")
  .action(async (from: string, to: string, o: { sessions?: string; why?: string }, c: Command) => {
    const config = loadConfig(c.optsWithGlobals().dataDir);
    const tool = new GraphTool(await graphSource(config, true), sessionScope(o.sessions));
    const { result, item } = tool.link(from, to, o.why ?? "");
    if (item) {
      const batch = { upserts: [item], deletes: [] };
      if (config.mode === "remote") result.revision = (await new RemoteClient(config).json<{ revision: number }>("/api/v1/notes", batch)).revision;
      else { const db = openDatabase(config); try { result.revision = new NoteStore(db).apply(batch).revision; } finally { db.close(); } }
    }
    process.stdout.write(c.optsWithGlobals().json ? `${asciiJson(result)}\n` : linkedText(result));
  });
withSessions(graph.command("export").description("그래프를 다른 도구로 내보냄: 점마다 주제 묶음·연결 수·중요도·매개 중심성을 붙인 JSON, Gephi용 GraphML, 메모에 붙일 Mermaid"))
  .option("--format <format>", "json(기본) | graphml | mermaid")
  .action((o: { sessions?: string; format?: string }, c: Command) => {
    const format = o.format ?? "json";
    if (format !== "json" && format !== "graphml" && format !== "mermaid") invalid("--format: json | graphml | mermaid 중 하나를 입력하세요.");
    return graphRead(c, o.sessions, (tool) => { const data = tool.export(); return [data, format === "graphml" ? graphml(data) : format === "mermaid" ? mermaid(data) : `${asciiJson(data)}\n`]; });
  });

function sessionScope(value: string | undefined): SessionScope {
  if (value === undefined) return "linked";
  if (value !== "linked" && value !== "all" && value !== "none") invalid("--sessions: linked | all | none 중 하나를 입력하세요.");
  return value;
}
/** 그래프에 놓을 최근 세션 수. 그 앞의 기록은 메모와 이어져 있어도 보지 않는다. */
const GRAPH_SESSIONS = 400;
/** 메모와 세션 기록을 한 번에 읽는다. 원격 모드면 원격 서버에서 받는다. */
async function graphSource(config: ReturnType<typeof loadConfig>, sessions: boolean): Promise<GraphSource> {
  const api = `http://${config.webHost}:${config.webPort}`, guard = turnGuard(config);
  if (config.mode === "remote") {
    const client = new RemoteClient(config);
    const notes = await client.json<NoteList>("/api/v1/notes");
    if (guard) notes.items = await guard.noteItems(notes.items);
    const list: Session[] = [];
    for (let offset = 0; sessions && offset < GRAPH_SESSIONS; offset += 100) {
      const page = await new RemoteSessions(client).list({ limit: 100, offset });
      list.push(...page.items);
      if (list.length >= page.page.total || !page.items.length) break;
    }
    return { items: notes.items, revision: notes.revision, api, sessions: list, links: await semanticLinks(config) };
  }
  const db = openDatabase(config, true);
  try {
    const notes = new NoteStore(db).list();
    if (guard) notes.items = await guard.noteItems(notes.items);
    const source = { items: notes.items, revision: notes.revision, api, sessions: sessions ? new SessionRepository(db).rows("", [], GRAPH_SESSIONS, 0) : [] };
    db.close();
    return { ...source, links: await semanticLinks(config) };
  } finally { db.close(); }
}
/** 그래프를 읽어 한 가지를 보인다. --json이면 결과 객체를, 아니면 에이전트가 읽을 글을 쓴다. */
async function graphRead(command: Command, scope: string | undefined, action: (tool: GraphTool) => [unknown, string]) {
  const wanted = sessionScope(scope);
  const tool = new GraphTool(await graphSource(loadConfig(command.optsWithGlobals().dataDir), wanted !== "none"), wanted);
  const [data, text] = action(tool);
  process.stdout.write(command.optsWithGlobals().json ? `${asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));
}

/** 메모 저장소를 열어 한 가지 일을 하고 닫는다. --json이면 결과 객체를, 아니면 한 줄 안내를 stdout에 쓴다. */
type ExportedImages = ReturnType<typeof parseExportImages>;
async function withNotes(command: Command, write: boolean, action: (store: Pick<NoteStore, "exportAll" | "merge"> | { exportAll: () => Promise<ReturnType<NoteStore["exportAll"]>>; merge: (items: NoteItem[], images?: ExportedImages) => Promise<ReturnType<NoteStore["merge"]>> }) => Promise<[unknown, string]>) {
  const config = loadConfig(command.optsWithGlobals().dataDir), guard = turnGuard(config);
  // 통째로 옮기는 일은 거를 수 없다. 제외한 자료가 있거나 고치기를 끈 봇에게는 열지 않는다.
  if (guard?.hides) throw new RelayError("FORBIDDEN", "주인이 이 봇에게서 제외한 자료가 있어 메모를 통째로 내보내거나 가져올 수 없습니다. relay memo로 하나씩 다뤄 주세요.", 2, 403);
  if (write) guard?.mayEdit("메모 가져오기");
  const db = config.mode === "remote" ? null : openDatabase(config, !write);
  const client = new RemoteClient(config);
  let output: [unknown, string];
  try { output = await action(db ? new NoteStore(db) : { exportAll: () => client.json<ReturnType<NoteStore["exportAll"]>>("/api/v1/notes/export"), merge: (items: NoteItem[], images: ExportedImages = []) => client.json<ReturnType<NoteStore["merge"]>>("/api/v1/notes/import", { format: EXPORT_FORMAT, schemaVersion: 1, items, ...(images.length ? { images } : {}) }) }); } finally { db?.close(); }
  process.stdout.write(`${command.optsWithGlobals().json ? JSON.stringify(output[0]) : output[1]}\n`);
}

/** 내보낸 파일을 읽는다. Windows PowerShell이 만든 UTF-16 파일과 BOM이 붙은 UTF-8도 받는다. */
function readExport(file: string): unknown {
  let bytes: Buffer;
  try { bytes = readFileSync(file); } catch { throw new RelayError("FILE_NOT_FOUND", `파일을 읽을 수 없습니다: ${file}`, 3, 404); }
  const text = bytes[0] === 0xff && bytes[1] === 0xfe ? new TextDecoder("utf-16le").decode(bytes) : new TextDecoder("utf-8").decode(bytes);
  try { return JSON.parse(text); } catch { invalid(`JSON 파일이 아닙니다: ${file}`); }
}

/** Which hook event fired; none of them means the session started. */
type HookOptions = { end?: boolean; compact?: boolean; modelSwitch?: boolean };

program.command("hook <agent>").description(`Agent 세션 훅의 JSON을 stdin으로 받아 첫 기록·종료·압축 처리 (${ALIASES.join("/")})`)
  .option("--end", "SessionEnd: 종료 시각·사유를 기록하고, 훅 자동 기록만 남은 세션은 삭제")
  .option("--compact", "PreCompact: 컨텍스트 압축 횟수와 시각을 기록")
  .option("--model-switch", "PostModelSwitch: 세션이 바꾼 모델을 모델 목록에 추가")
  .action(async (alias: string, options: HookOptions, command: Command) => {
    // Answer once before opening the store; recording must never block or fail the host session.
    let answered = false;
    try {
      const raw = process.stdin.isTTY ? "" : await Bun.stdin.text();
      const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      const payload = parsed as Record<string, unknown>;
      // 모델·사용량·스킬 목록을 묻는 내부 조회에는 세션이 없다.
      if (process.env.RELAY_HOOK_IGNORE === "1") return;
      // A subagent shares the host session; only the session itself is recorded or closed.
      if (payload.agent_id || payload.subagentType || payload.subagent_type || !Object.hasOwn(PROVIDERS, alias)) return;
      const host = alias as ProviderAlias;
      const environmentId = { claude: process.env.CLAUDE_CODE_SESSION_ID, codex: process.env.CODEX_THREAD_ID,
        grok: process.env.GROK_SESSION_ID, cursor: undefined, gemini: process.env.ANTIGRAVITY_CONVERSATION_ID }[host];
      // Cursor names the chat by conversation_id; its session_id usually repeats it and its CLI resumes by that id.
      const sessionId = [...(host === "cursor" ? [payload.conversation_id] : []), payload.session_id, payload.sessionId, payload.thread_id, environmentId]
        .find((value): value is string => typeof value === "string" && value.trim().length > 0);
      if (!sessionId) return;
      const { provider, agent } = PROVIDERS[host];
      process.stdout.write(JSON.stringify(hookOutput(host, options, payload, { provider, agent, sessionId })) + "\n");
      answered = true;
      const roots = Array.isArray(payload.workspace_roots) ? payload.workspace_roots : [];
      const cwd = [payload.cwd, roots[0]].find((value): value is string => typeof value === "string" && existsSync(value)) ?? process.cwd();
      const config = loadConfig(command.optsWithGlobals().dataDir);
      noLocalAutostart();
      const db = config.mode === "remote" ? null : openDatabase(config);
      try {
        // The hook has a few seconds at most, so it records without reading the working tree.
        const service = db ? new SessionService(new SessionRepository(db), config.retentionDays) : new RemoteSessions(new RemoteClient(config, 1500));
        // The host knows the model, the agent does not need to say it: the list takes the models the
        // transcript shows answering, then the one the payload names (Codex·Cursor on every event, Claude Code on a switch).
        const noteModels = async () => {
          const models = [...transcriptModels(payload.transcript_path), payload.model, payload.to_model];
          if (models.some(model => typeof model === "string")) await service.models(sessionId, provider, models);
        };
        const steps = options.modelSwitch ? [noteModels]
          : options.end ? [() => service.end(sessionId, provider, endReason(payload)), noteModels]
          : options.compact ? [() => service.compact(sessionId, provider, typeof payload.trigger === "string" ? payload.trigger : undefined), noteModels]
          : [() => service.record({ provider, agent, sessionId, sessionName: path.basename(cwd), cwd, summary: HOOK_SUMMARY }), noteModels];
        // Each step stands alone, so a record that cannot be written still gets its models, and the other way round.
        for (const step of steps) { try { await step(); } catch { /* 기록 실패가 세션을 막지 않는다 */ } }
      } finally { db?.close(); }
    } catch { /* 기록 실패가 세션을 막지 않는다 */ }
    finally { if (!answered) process.stdout.write("{}\n"); }
  });

/**
 * What the host gets back. Only a session start carries guidance: the first-record steps, or, when the
 * host starts the session again after compacting its context, the steps to read the record back.
 * Grok ignores SessionStart output and reads the same guidance from its rules file instead.
 */
function hookOutput(host: ProviderAlias, options: HookOptions, payload: Record<string, unknown>,
  info: { provider: string; agent: string; sessionId: string }): unknown {
  if (options.end || options.compact || options.modelSwitch || host === "grok") return {};
  const compacted = [payload.source, payload.session_source].includes("compact");
  const text = `${compacted ? SESSION_COMPACT_PROMPT : SESSION_START_PROMPT}\n\n현재 호스트가 제공한 세션 정보: ${JSON.stringify(info)}`;
  if (host === "cursor") return { additional_context: text };
  return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } };
}

/** The host's end reason in the form the record accepts; absent when the host sent none. */
function endReason(payload: Record<string, unknown>): string | undefined {
  const given = [payload.reason, payload.end_reason, payload.endReason].find((value): value is string => typeof value === "string");
  const reason = given?.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 200);
  return reason || undefined;
}

const remote = program.command("remote").description("원격 서버 연결 확인·상태");
remote.command("test").option("--url <url>", "서버 주소").option("--token <token>", "API 토큰")
  .option("--stdin", "저장된 설정 대신 표준 입력 JSON의 url, token, deviceName으로 확인하고 기기 등록")
  .action(async (options, command: Command) => {
    let connection: { url: string; token: string; deviceName: string; existingDeviceId?: string };
    if (options.stdin) {
      if (options.url !== undefined || options.token !== undefined || process.stdin.isTTY) invalid("--stdin에는 연결 정보 JSON만 입력하세요.");
      let input;
      try { input = JSON.parse(await Bun.stdin.text()); } catch { invalid("연결 정보 JSON을 확인하세요."); }
      if (typeof input?.url !== "string" || typeof input.token !== "string" || typeof input.deviceName !== "string" ||
        !input.deviceName.trim() || input.deviceName.trim().length > 100 || /[\r\n]/.test(input.token)) invalid("서버 주소, 토큰, 기기 이름을 확인하세요.");
      if (input.existingDeviceId !== undefined && (typeof input.existingDeviceId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(input.existingDeviceId))) invalid("기기 식별자를 확인하세요.");
      connection = { url: input.url, token: input.token, deviceName: input.deviceName, existingDeviceId: input.existingDeviceId };
    } else {
      const config = loadConfig(command.optsWithGlobals().dataDir);
      if (options.url || options.token) config.remote = { url: remoteUrl(options.url ?? config.remote?.url), token: options.token ?? config.remote?.token ?? "" };
      if (!config.remote) invalid("원격 서버 주소와 토큰을 먼저 설정하세요.");
      connection = { ...config.remote, deviceName: config.remote.deviceName ?? hostname() };
    }
    const result = await testRemoteConnection(connection, { allowHttp: process.env.RELAY_ALLOW_HTTP === "1", platform: process.platform, environment: environment().kind });
    process.stdout.write(JSON.stringify(result) + "\n");
    if (!result.ok) process.exitCode = 7;
  });
remote.command("status").action(async (_options, command: Command) => {
  const config = loadConfig(command.optsWithGlobals().dataDir);
  const client = new RemoteClient(config);
  process.stdout.write(JSON.stringify({ schemaVersion: 1, mode: modeOf(config), outbox: client.list(),
    ...(config.mode === "remote" ? { health: await client.json("/api/v1/health") } : {}) }) + "\n");
});
storageCommands(program);
const outbox = program.command("outbox").description("원격 전송 대기열");
outbox.command("list").action((_options, command: Command) => {
  process.stdout.write(JSON.stringify(new RemoteClient(loadConfig(command.optsWithGlobals().dataDir)).list()) + "\n");
});
outbox.command("flush").action(async (_options, command: Command) => {
  const client = new RemoteClient(loadConfig(command.optsWithGlobals().dataDir));
  const result = await client.flush();
  process.stdout.write(JSON.stringify({ ...client.list(), sent: result.sent }) + "\n");
});
program.command("migrate").requiredOption("--to-remote", "로컬 데이터를 원격 서버로 이전")
  .option("--dry-run", "건수만 미리 보기")
  .action(async (options, command: Command) => {
    const result = await migrate(loadConfig(command.optsWithGlobals().dataDir), Boolean(options.dryRun));
    process.stdout.write(JSON.stringify(result) + "\n");
  });

registerRelease(program);
registerStage(program);

program.command("version").description("실행 파일의 버전·커밋·빌드 시각. 설치형 앱은 이 값으로 동봉한 relay.exe가 더 새것일 때만 설치를 바꾼다")
  .option("--capabilities", "JSON에 데스크톱 앱이 사용할 수 있는 서버·연결 기능 포함")
  .action(async (options, c: Command) => {
    const { buildId } = await import("./web/assets");
    const info = { schemaVersion: 1, version, build: buildId, revision: process.env.RELAY_BUILD_REVISION || null, builtAt: process.env.RELAY_BUILT_AT || null,
      ...(options.capabilities ? { capabilities: { health: 1, previewBridge: 1, remoteTestStdin: 1, staging: 1 } } : {}) };
    process.stdout.write(c.optsWithGlobals().json ? `${JSON.stringify(info)}\n`
      : `Relay ${version}${info.revision ? ` · 커밋 ${info.revision.slice(0, 7)}` : ""}${info.builtAt ? ` · 빌드 ${info.builtAt}` : " · 소스 실행"}\n`);
  });

program.command("bot-steer", { hidden: true }).action(async () => {
  try { process.stdout.write(JSON.stringify(steeringSteps(JSON.parse(await Bun.stdin.text())))); }
  catch { process.stdout.write("{}"); }
});

// 내장 봇의 한 차례를 지키는 프로세스. 서버(BotRunner)가 분리해 띄운다. 사람이 직접 부르는 명령이 아니다.
program.command("bot-run <dir>", { hidden: true }).description("(내부) 내장 봇의 한 차례를 지키는 프로세스")
  .option("--warm <dir>", "(내부) 답이 끝난 뒤 잠깐 쉬며 다음 차례를 받을 자리")
  .action(async (dir: string, o: { warm?: string }) => {
    process.exitCode = await runShim(path.resolve(dir), o.warm ? path.resolve(o.warm) : undefined);
  });

program.command("install-hooks").description("Claude/Grok/Codex 세션 훅·시작 안내 등록 및 스킬 설치")
  .option("--bin-dir <path>", "relay.exe와 훅 래퍼를 둘 절대경로")
  .action((o, c: Command) => {
    const hooks = installHostHooks({ binDirectory: o.binDir === undefined ? undefined : directory(o.binDir, false) });
    const skills = installSkills();
    const result = { ...hooks, skills: skills.targets, stale: skills.stale };
    if (c.optsWithGlobals().json) return void process.stdout.write(JSON.stringify(result) + "\n");
    process.stdout.write(render(result).map(line => line.text).join("\n") + "\n");
  });

program.command("install-skills").description("relay-session 스킬을 Claude/Grok/Codex/Gemini(Antigravity) 사용자 스킬 폴더에 실제 사본으로 설치 (링크는 사본으로 교체)")
  .option("--force", "내용이 다른 기존 사본을 덮어씀")
  .action((o: { force?: boolean }, c: Command) => {
    const result = installSkills({ force: o.force });
    if (c.optsWithGlobals().json) return void process.stdout.write(JSON.stringify(result) + "\n");
    process.stdout.write(render(result).map(line => line.text).join("\n") + "\n");
  });

program.command("web").description("127.0.0.1 조회 서버 실행 (Ctrl+C 또는 --close로 종료)")
  .option("--port <number>", "HTTP 포트 (기본 7474)").option("--open", "기본 브라우저 열기")
  .option("--headless", "터미널과 분리해 백그라운드로 실행 (터미널을 닫아도 유지)")
  .option("--close", "실행 중인 서버 종료")
  .option("--reload", "실행 중인 서버를 닫고 이 relay로 백그라운드에서 다시 띄움 (포트·저장소 유지, 열린 화면은 새 버전으로 새로 고침)")
  .option("--free-port", "Windows(Hyper-V·WSL)가 동적으로 예약한 포트를 관리자 권한(UAC)으로 풀고 Relay용으로 고정")
  .action(async (o, c: Command) => {
    if (c.optsWithGlobals().json) invalid("web은 --json을 지원하지 않습니다.");
    if (o.close && (o.headless || o.open || o.reload)) invalid("--close는 --headless, --open, --reload와 함께 쓸 수 없습니다.");
    if (o.freePort && (o.close || o.headless || o.open || o.reload)) invalid("--free-port는 다른 옵션과 함께 쓸 수 없습니다.");
    const config = loadConfig(c.optsWithGlobals().dataDir, o.port);
    const url = `http://${config.webHost}:${config.webPort}`;
    // 이 PC의 PostgreSQL을 쓰면 화면 서버보다 데이터 서비스가 먼저다. 다른 빌드로 떠 있으면 이 실행 파일로 바꿔 켠다.
    const prepare = async (target: Config) => { if (target.remote?.local || target.chat?.local) await ensureLocal(target.dataDirectory, { upgrade: true }); };
    if (o.freePort) {
      const before = reservedPortRange(config.webPort);
      process.stderr.write(before ? `포트 ${config.webPort}는 Windows 예약 범위(${before.start}–${before.end})에 들어 있습니다. 관리자 권한 요청 창에서 예를 누르세요.\n`
        : `포트 ${config.webPort}는 지금 예약 범위에 없습니다. 다시 예약되지 않도록 고정합니다. 관리자 권한 요청 창에서 예를 누르세요.\n`);
      const { range } = freePort(config.webPort);
      process.stderr.write(range ? `아직 예약 범위(${range.start}–${range.end})에 들어 있습니다. 재부팅 뒤 다시 시도하세요.\n`
        : `포트 ${config.webPort}를 Relay용으로 고정했습니다. 이제 relay web --headless로 서버를 켜세요.\n`);
      return;
    }
    if (o.reload) {
      // 저장소를 따로 주지 않았으면 실행 중인 서버의 저장소를 이어받는다. 다시 띄우는 실행 파일은 지금 부른 relay다.
      checkSameEnvironment(await probe(url), config.webPort);
      const running = c.optsWithGlobals().dataDir === undefined ? await runningDataDirectory(url) : null;
      const target = running && running !== config.dataDirectory ? loadConfig(running, String(config.webPort)) : config;
      // 설치기가 업데이트하며 부르면 봇이 돌고 있어도 바꾼다. 새 서버와 그 봇이 이 값을 물려받지 않게 지운다.
      const updating = process.env.RELAY_RELOAD_UPDATING === "1";
      delete process.env.RELAY_RELOAD_UPDATING;
      const stopped = await stopServer(url, config.webPort, 5000, updating ? "safe" : "idle");
      await prepare(target);
      const started = await startDetached(url, ["web", "--port", String(config.webPort), "--data-dir", target.dataDirectory]);
      process.stderr.write(stopped ? `Relay 웹 서버를 다시 시작했습니다: ${url} (PID ${stopped.pid} → ${started.pid})\n` :
        started.already ? `Relay 웹 서버가 이미 실행 중입니다: ${url} (PID ${started.pid})\n` :
        `실행 중인 서버가 없어 새로 띄웠습니다: ${url} (백그라운드 · PID ${started.pid})\n`);
      process.stderr.write(`Relay ${version} · 저장소: ${storePath(target)}\n열린 화면은 새 버전으로 스스로 새로 고칩니다. 종료: relay web --close\n`);
      if (o.open) await openBrowser(url);
      return;
    }
    if (o.close) {
      const stopped = await stopServer(url, config.webPort);
      process.stderr.write(stopped ? `Relay 웹 서버를 종료했습니다: ${url} (PID ${stopped.pid})\n` : `실행 중인 Relay 웹 서버가 없습니다: ${url}\n`);
      return;
    }
    await prepare(config);
    if (o.headless) {
      // 자식에게 포트와 저장소를 명시해 부모와 같은 설정으로 띄운다. 자식은 터미널 없이 돌고 --close로 끝난다.
      const started = await startDetached(url, ["web", "--port", String(config.webPort), "--data-dir", config.dataDirectory]);
      process.stderr.write(started.already ? `Relay 웹 서버가 이미 실행 중입니다: ${url} (PID ${started.pid})\n` :
        `Relay ${version}: ${url} (백그라운드 · PID ${started.pid})\n저장소: ${storePath(config)}\n`);
      process.stderr.write("종료: relay web --close\n");
      if (o.open) await openBrowser(url);
      return;
    }
    // 화면 파일(12MB)과 서버는 여기서만 불러온다. 훅과 봇이 자주 부르는 다른 명령이 그것까지 읽고 시작하지 않게 한다.
    const { startServer } = await import("./web/server");
    const running = startServer(config);
    process.stderr.write(`Relay ${version}: ${url}\n저장소: ${storePath(config)}\n종료: Ctrl+C 또는 relay web --close\n`);
    const stop = async () => { await running.stop(); process.off("SIGINT", stop); process.off("SIGTERM", stop); };
    process.on("SIGINT", stop); process.on("SIGTERM", stop);
    if (o.open) await openBrowser(url);
  });

program.command("open-url <url>").description("브라우저가 연 relay:// 링크 처리 (설치 시 Windows에 등록). relay://web?port=7474 → 그 포트에 백그라운드 서버를 켬")
  .action(async (raw: string, _o, c: Command) => {
    if (c.optsWithGlobals().json) invalid("open-url은 --json을 지원하지 않습니다.");
    // 이 링크는 설치해 쓰는 Relay의 것이다. 시험 화면이 꺼졌을 때 이 길로 다시 켜지 않는다.
    if (isStaging()) throw new RelayError("ENVIRONMENT_MISMATCH", "시험 환경은 relay:// 링크로 켜지 않습니다. 시험 실행기(relay stage open)로 여세요.", 2, 409);
    const { port } = parseLaunchUrl(raw);
    const config = loadConfig(c.optsWithGlobals().dataDir, String(port));
    const url = `http://${config.webHost}:${config.webPort}`;
    if (config.remote?.local || config.chat?.local) await ensureLocal(config.dataDirectory, { upgrade: true });
    const started = await startDetached(url, ["web", "--port", String(config.webPort), "--data-dir", config.dataDirectory]);
    process.stderr.write(started.already ? `Relay 웹 서버가 이미 실행 중입니다: ${url} (PID ${started.pid})\n` :
      `Relay ${version}: ${url} (백그라운드 · PID ${started.pid})\n저장소: ${storePath(config)}\n종료: relay web --close\n`);
  });

/** OS 기본 브라우저에는 생성한 루프백 주소만 넘기고, 저장된 세션 텍스트는 절대 넘기지 않는다. */
async function openBrowser(url: string) {
  try {
    const command = process.platform === "win32" ? ["powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", `Start-Process -FilePath '${url}' -ErrorAction Stop`] :
      process.platform === "darwin" ? ["open", url] : ["xdg-open", url];
    const child = Bun.spawn(command, { stdout: "ignore", stderr: "ignore", windowsHide: true });
    if (await child.exited !== 0) throw new Error();
  } catch { process.stderr.write(`브라우저를 열지 못했습니다. 직접 접속하세요: ${url}\n`); }
}

try {
  enterStaging();
  autoInstallHostHooks();
  if (process.argv.length <= 2) program.outputHelp();
  // (내부) 시험 환경의 기본 봇. 에이전트 CLI의 인자를 그대로 받으므로 명령 해석기를 거치지 않는다.
  else if (process.argv[2] === "trial-agent" && isStaging()) process.exitCode = await runTrialAgent(process.argv[3] ?? "", process.argv.slice(4));
  else await program.parseAsync(process.argv);
} catch (error) {
  if (error instanceof CommanderError && error.exitCode === 0) process.exitCode = 0;
  else {
    const failure = error instanceof CommanderError ? new RelayError("INVALID_ARGUMENT", error.message.replace(/^error: /, "")) :
      error instanceof RelayError ? error : storageError(error);
    const json = process.argv.includes("--json");
    process.stderr.write((json ? JSON.stringify(errorBody(failure)) : `${failure.code}: ${failure.message}`) + "\n");
    process.exitCode = failure.exitCode;
  }
}
