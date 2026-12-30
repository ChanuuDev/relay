import { RemoteClient } from "../remote/client";
import { startAgent } from "../remote/agent";
import { remoteHandler } from "../remote/web";
import type { Config } from "../config";
import { openDatabase } from "../db/database";
import { checkServe, environment, readDataMark } from "../environment";
import { errorBody, RelayError } from "../errors";
import { trialAllows } from "../staging";
import { SessionRepository } from "../session/session.repository";
import { SessionService } from "../session/session.service";
import { exportFileName, MAX_FILE_UPLOAD_BYTES, MAX_IMAGE_UPLOAD_BYTES, NOTE_FILES_PATH, NOTE_IMAGES_PATH, NoteStore, noteFileInfo, parseBatch, parseExport, parseExportImages, parseFileUpload, parseImageUpload } from "../notes/notes.store";
import { createHash } from "node:crypto";
import path from "node:path";
import { GIT_API, INDEX_API, MAX_CHAT_UPLOAD_BODY, MAX_INDEX_BODY_BYTES, serveIndex, type SemanticIndex } from "@relay/core";
import { EmbedderHost, RemoteIndex, loadEmbedding, localIndex, startIndexWorker } from "../notes/embed";
import { BlueprintStore } from "../blueprint/blueprint.store";
import { BLUEPRINT_API, serveBlueprintLocal } from "../blueprint/blueprint-api";
import { BotRegistry } from "../bots/registry";
import { CHAT_API, CHAT_UPLOADS_PATH, serveChat, type ChatApiService } from "../chat/chat-api";
import { RemoteChatService } from "../chat/chat-remote";
import { ChatService } from "../chat/chat.service";
import { ChatStore } from "../chat/chat.store";
import { DeviceFiles } from "../chat/device-files";
import { ChatUploads } from "../chat/uploads";
import { ChatExecutor } from "../remote/chat-executor";
import { turnsDirectory } from "../bots/native/home";
import { createNativeBots, hostsChat } from "../bots/native/index";
import { CONNECTOR_CALLBACK_PATH, NATIVE_BOT_API, serveNativeBots, type NativeBotApiContext } from "../bots/native/api";
import { OrcaBotAdapter } from "../bots/orca.adapter";
import { LocalServiceProfiles, NO_PROFILES } from "../bots/webhook-profiles";
import { WebhookBotAdapter } from "../bots/webhook.adapter";
import { startBotDispatcher } from "../bots/dispatcher";
import { HostedNotify, NOTIFY_API, serveNotify, type NotifyBackend } from "../notify/api";
import { LocalNotify } from "../notify/local";
import { NoticeOutbox } from "../notify/outbox";
import { CalculatorStore, parseHistoryAction } from "../calculator/calculator.store";
import { parseBoardAction, parseEventBatch, parseEventFilter, parseTaskBatch, parseTaskFilter, PlannerStore } from "../planner/planner.store";
import { startHolidaySync, syncLocalHolidays } from "../planner/holidays";
import { copyToClipboard, deleteItems, fileResponse, listDirectory, searchDirectory, makeFile, makeFolder, openPath, pasteItems, places, renameItem, saveFile, statPath, systemLauncher, systemRemover, type FileClipboardWriter, type Launcher, type Remover } from "../files/files.service";
import { api, parseAction } from "./api";
import { assets, buildId, mermaidFrameHtml, pageFor } from "./assets";
import { FULL_SCREEN_PATH, isFullScreen } from "./full-screen";
import { identityHeaders, portFailure, RESTART_HEADER } from "./control";
import { checkRequest, checkWrite, diagramHeaders, MAX_IMPORT_BYTES, playerHeaders, securityHeaders } from "./security";
import { playerHtml, playerTarget } from "./youtube-player";
import { parseUpdateAction, runUpdateAction } from "../update/api";
import { UPDATE_PATH } from "../update/types";
import { Updater } from "../update/updater";
import { gitResponse, serveGit, type GitService } from "../vcs/api";
import { Discards } from "../vcs/discard";
import { GitRuns } from "../vcs/runs";
import { workingBots } from "../vcs/working";
import { PLAYER_PATH } from "./youtube-shared";
import { MERMAID_FRAME_PATH } from "./lib/mermaid";

export const NOTES_PATH = "/api/v1/notes";
export const NOTES_EXPORT_PATH = "/api/v1/notes/export";
export const NOTES_IMPORT_PATH = "/api/v1/notes/import";
/** 메모 그림 한 장, 또는 메모에 올린 파일(그림·PDF)의 내용. 주소의 id는 내용의 sha256이라 내용이 바뀌지 않으므로 오래 보관해도 된다. */
export const NOTE_IMAGE = /^\/api\/v1\/notes\/(?:images|files)\/([0-9a-f]{64})$/;
export const FILES_PATH = "/api/v1/files";
export const FILES_OPEN_PATH = "/api/v1/files/open";
export const FILES_PASTE_PATH = "/api/v1/files/paste";
export const FILES_DELETE_PATH = "/api/v1/files/delete";
export const FILES_STAT_PATH = "/api/v1/files/stat";
export const FILES_SAVE_PATH = "/api/v1/files/save";
export const FILES_MKDIR_PATH = "/api/v1/files/mkdir";
export const FILES_MKFILE_PATH = "/api/v1/files/mkfile";
export const FILES_RENAME_PATH = "/api/v1/files/rename";
export const FILES_CLIPBOARD_PATH = "/api/v1/files/clipboard";
/** 파일 정리(붙여넣기·삭제·새 폴더·새 파일·이름 바꾸기·클립보드 복사) 경로 */
const FILES_CHANGE_PATHS = new Set([FILES_PASTE_PATH, FILES_DELETE_PATH, FILES_MKDIR_PATH, FILES_MKFILE_PATH, FILES_RENAME_PATH, FILES_CLIPBOARD_PATH]);
/** 파일 탐색기의 쓰기 경로. 모두 같은 출처 JSON POST만 받는다. */
const FILES_WRITE_PATHS = new Set([FILES_OPEN_PATH, FILES_SAVE_PATH, ...FILES_CHANGE_PATHS]);
export const CALCULATOR_PATH = "/api/v1/calculator/history";
/** 일정 관리: Tasks, 업무 보드(칸반), 캘린더 일정. 모두 GET 조회와 같은 출처 JSON POST 저장이다. */
export const TASKS_PATH = "/api/v1/tasks";
export const BOARD_PATH = "/api/v1/board";
export const EVENTS_PATH = "/api/v1/events";
const PLANNER_PATHS = new Set([TASKS_PATH, BOARD_PATH, EVENTS_PATH]);
/** 공휴일 공공 API를 지금 받아 온다(평소에는 매일 서울 00:00에 받는다). */
export const HOLIDAY_SYNC_PATH = "/api/v1/holidays/sync";
/** 목록에서 하는 세션 정리. `:id`는 Relay 내부 ID다. */
export const SESSION_ACTIONS = /^\/api\/v1\/sessions\/([^/]+)\/actions$/;

/** 화면이 쓰는 저장소와 기능. 준 것만 그 경로가 열린다. */
export interface Features {
  /** 메모 저장(POST /api/v1/notes)·내보내기·가져오기(POST /api/v1/notes/import)·그림 올리기(POST /api/v1/notes/images)와 보기(GET /api/v1/notes/images/:id),
   *  메모에 올리는 파일(그림·PDF)의 형식·한도(GET /api/v1/notes/files)·올리기(POST /api/v1/notes/files)·보기(GET /api/v1/notes/files/:id) */
  notes?: NoteStore;
  /** 로컬 디스크를 읽는 GET /api/v1/files*, 탐색기·기본 앱으로 넘기는 POST /api/v1/files/open, 복사·이동 POST /api/v1/files/paste, 휴지통 이동 POST /api/v1/files/delete,
   *  새 폴더 POST /api/v1/files/mkdir, 새 파일 POST /api/v1/files/mkfile, 이름 바꾸기 POST /api/v1/files/rename, 시스템 파일 복사 POST /api/v1/files/clipboard, 뷰어 저장 POST /api/v1/files/save.
   *  remove를 주지 않으면 운영체제의 휴지통(Windows)이나 바로 삭제를 쓴다. */
  files?: { launch: Launcher; remove?: Remover; clipboard?: FileClipboardWriter };
  /** 쓰기 연결의 세션 서비스. 목록에서 하는 세션 정리(POST /api/v1/sessions/:id/actions) */
  writer?: SessionService;
  /** 계산기 이력(GET·POST /api/v1/calculator/history) */
  calculator?: CalculatorStore;
  /** 일정 관리(GET·POST /api/v1/tasks, /api/v1/board, /api/v1/events) */
  planner?: PlannerStore;
  /** 메모 의미 검색(POST /api/v1/notes/search, GET /api/v1/notes/index-status 등 @relay/core의 INDEX_API). host는 이 PC의 임베딩 서버로, 있으면 검색 질의를 벡터로 바꿔 싣는다. */
  index?: { engine: () => SemanticIndex | null; host?: EmbedderHost };
  /** 블루프린트 설계도 저장소와 다중 봇 레지스트리(/api/v1/blueprints*, /api/v1/bots*, /api/v1/deliveries*). */
  blueprints?: { store: BlueprintStore | null; registry: BotRegistry };
  /** Relay Chat: 봇과 주고받는 채팅(/api/v1/chats*). 봇이 있는 이 PC에서 처리하므로 원격 모드에서도 원격 서버로 넘기지 않는다. */
  chat?: ChatApiService;
  /** Relay 내장 봇의 설정·성격(SOUL.md)·기억(/api/v1/bots/native*). 봇이 이 PC에서 돌므로 원격 모드에서도 원격 서버로 넘기지 않는다. */
  nativeBots?: NativeBotApiContext;
  /** 작업 상태 알림. 채팅 저장소를 쓰면 그 저장소로 넘기고, 아니면 이 PC가 답한다. */
  notify?: NotifyBackend;
  /** 이 PC의 업데이트 확인(GET·POST /api/v1/update). 원격 모드에서도 이 PC가 답한다. */
  update?: Updater;
  /** 이 PC의 Git 저장소(/api/v1/git/*). 원격 모드에서도 이 PC의 저장소는 이 PC가 답한다. */
  git?: GitService;
  hasActiveWork?: () => boolean;
  /** 지금 다시 뜨면 끊기는 일이 있는가(Git 실행, 봇에게 보내는 중인 말). 도는 봇은 서버와 떨어져 돌고 다시 뜬 서버가 이어 읽으므로 넣지 않는다. */
  cutsWork?: () => boolean;
}

/** 세션 조회는 service(읽기 전용 연결)로 한다. 쓰기는 features에 준 저장소로만 하며 모두 같은 출처 JSON만 받는다. 자료를 PostgreSQL에 두면 service가 없고, 그 경로는 모두 원격 처리기가 데이터 서비스로 넘긴다. */
export function handler(service: SessionService | null, config: Config, { notes, files, writer, calculator, planner, index, blueprints, chat, nativeBots, notify, update, git, hasActiveWork, cutsWork }: Features = {}) {
  // 보안 헤더에 이 프로세스의 ID를 더한다. `relay web --close`가 이 값으로 종료할 서버를 찾는다.
  const pid = identityHeaders();
  const data = environment().mark && readDataMark(config.dataDirectory);
  const generation = data ? Bun.hash(JSON.stringify([data.id, data.generation, data.createdAt])).toString(36) : undefined;
  const headers = { ...securityHeaders(config.webPort), ...pid };
  const failed = (error: unknown, allow?: string) => {
    const failure = error instanceof RelayError ? error : new RelayError("INTERNAL_ERROR", "요청 처리 중 오류가 발생했습니다.", 5, 500);
    return Response.json(errorBody(failure), { status: failure.httpStatus,
      headers: { ...headers, ...(failure.code === "DB_BUSY" ? { "Retry-After": "3" } : {}),
        ...(failure.httpStatus === 405 ? { Allow: allow ?? "GET" } : {}) } });
  };
  const store = () => { if (!notes) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404); return notes; };
  /** 메모 목록. ETag가 저장 번호(revision)라 바뀌지 않았으면 304로 본문 없이 답한다. */
  const listNotes = (request: Request, url: URL) => {
    if (url.search) throw new RelayError("INVALID_ARGUMENT", "메모 목록은 query를 받지 않습니다.");
    const tag = `"${store().revision()}"`;
    if (request.headers.get("if-none-match") === tag) return new Response(null, { status: 304, headers: { ...headers, ETag: tag } });
    const data = store().list();
    return Response.json(data, { headers: { ...headers, ETag: `"${data.revision}"` } });
  };
  const saveNotes = async (request: Request) => {
    try {
      checkWrite(request, config.webPort);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "메모 저장은 query를 받지 않습니다.");
      const target = store();
      let body: unknown;
      try { body = await request.json(); } catch { throw new RelayError("INVALID_ARGUMENT", "JSON 본문을 읽을 수 없습니다."); }
      return Response.json(target.apply(parseBatch(body)), { headers });
    } catch (error) { return failed(error, "GET, POST"); }
  };
  const readBody = async (request: Request) => {
    try { return await request.json() as unknown; } catch { throw new RelayError("INVALID_ARGUMENT", "JSON 본문을 읽을 수 없습니다."); }
  };
  /** 메모 의미 검색·색인 API. 경로와 요청 검사는 원격 서버와 같은 함수(serveIndex)가 한다. 읽기 응답은 내용의 해시를 ETag로 달아, 바뀌지 않았으면 304로 답한다. */
  const serveNotesIndex = async (request: Request, url: URL) => {
    try {
      const engine = index?.engine();
      if (!index || !engine) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      if (request.method !== "GET" && request.method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "GET 조회와 POST만 허용합니다.", 2, 405);
      let body: unknown;
      if (request.method === "POST") { checkWrite(request, config.webPort, MAX_INDEX_BODY_BYTES); body = await readBody(request); } else checkRequest(request, config.webPort);
      const query = Object.fromEntries(url.searchParams);
      // 검색의 wait(밀리초): 쉬다 꺼진 임베딩 서버를 그만큼 기다렸다가 찾는다. CLI와 에이전트가 붙이고, 글자를 칠 때마다 찾는 화면은 붙이지 않는다.
      if (request.method === "POST" && url.pathname === "/api/v1/notes/search" && query.wait !== undefined) {
        const wait = Math.min(30_000, Math.max(0, Number(query.wait) || 0));
        delete query.wait;
        if (wait > 0 && index.host && (body as { mode?: unknown } | null)?.mode !== "keyword") await index.host.ensure(wait).catch(() => false);
      }
      const result = await serveIndex(engine, request.method, url.pathname, query, body);
      if (request.method !== "GET") return Response.json(result, { headers });
      const text = JSON.stringify(result);
      const tag = `"${createHash("sha256").update(text).digest("hex").slice(0, 32)}"`;
      if (request.headers.get("if-none-match") === tag) return new Response(null, { status: 304, headers: { ...headers, ETag: tag } });
      return new Response(text, { headers: { ...headers, "Content-Type": "application/json;charset=utf-8", ETag: tag } });
    } catch (error) { return failed(error, "GET, POST"); }
  };
  /** 다른 환경으로 옮길 파일. 주소로 바로 열어도 날짜를 붙인 이름으로 내려받는다. */
  const exportNotes = (url: URL) => {
    if (url.search) throw new RelayError("INVALID_ARGUMENT", "메모 내보내기는 query를 받지 않습니다.");
    const data = store().exportAll();
    return new Response(`${JSON.stringify(data, null, 2)}\n`, { headers: { ...headers, "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportFileName()}"` } });
  };
  /** 내보낸 파일을 합친다. 저장과 같은 쓰기 검사를 거치되, 파일 하나를 통째로 받으므로 크기 상한만 크다. */
  const importNotes = async (request: Request) => {
    try {
      checkWrite(request, config.webPort, MAX_IMPORT_BYTES);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "메모 가져오기는 query를 받지 않습니다.");
      const target = store();
      const body = await readBody(request);
      return Response.json(target.merge(parseExport(body), parseExportImages(body)), { headers });
    } catch (error) { return failed(error, "POST"); }
  };
  /** 붙여 넣거나 고른 그림 한 장을 base64 JSON으로 받는다. 쓰기 검사는 같고 크기 상한만 그림에 맞춘다. */
  const saveImage = async (request: Request) => {
    try {
      checkWrite(request, config.webPort, MAX_IMAGE_UPLOAD_BYTES);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "그림 올리기는 query를 받지 않습니다.");
      const target = store();
      const { data } = parseImageUpload(await readBody(request));
      return Response.json(target.saveImage(Buffer.from(data, "base64")), { headers });
    } catch (error) { return failed(error, "POST"); }
  };
  /** 메모에 올리는 파일(그림·PDF) 하나를 base64 JSON으로 받는다. 본문 그림과 같은 저장소에 두고, 화면은 돌려받은 id를 메모의 file에 넣는다. */
  const saveNoteFile = async (request: Request) => {
    try {
      checkWrite(request, config.webPort, MAX_FILE_UPLOAD_BYTES);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "파일 올리기는 query를 받지 않습니다.");
      const target = store();
      const { data } = parseFileUpload(await readBody(request));
      return Response.json(target.saveFile(Buffer.from(data, "base64")), { headers });
    } catch (error) { return failed(error, "GET, POST"); }
  };
  /** 그림과 올린 파일 보기. 파일 내용처럼 이 화면(같은 출처)에서만 읽고, 문서로 열어도 아무것도 실행하지 않게 격리한다. */
  const readImage = (request: Request, url: URL, id: string) => {
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin" && site !== "none") throw new RelayError("FORBIDDEN", "이 화면에서 보낸 요청만 받습니다.", 2, 403);
    if (url.search) throw new RelayError("INVALID_ARGUMENT", "그림 보기는 query를 받지 않습니다.");
    const tag = `"${id}"`;
    const cache = { ETag: tag, "Cache-Control": "private, max-age=31536000, immutable" };
    if (request.headers.get("if-none-match") === tag) return new Response(null, { status: 304, headers: { ...headers, ...cache } });
    const image = store().image(id);
    if (!image) throw new RelayError("NOT_FOUND", url.pathname.startsWith(NOTE_FILES_PATH) ? "파일 내용이 없습니다." : "그림이 없습니다.", 3, 404);
    return new Response(image.data as Uint8Array<ArrayBuffer>, { headers: { ...headers, ...cache, "Content-Type": image.type, "Content-Security-Policy": "default-src 'none'; sandbox" } });
  };
  /** 탐색기에서 보기·기본 앱으로 열기. 메모 저장과 같은 쓰기 검사(같은 출처 JSON)를 거친다. */
  const openFile = async (request: Request) => {
    try {
      checkWrite(request, config.webPort);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "열기 요청은 query를 받지 않습니다.");
      return Response.json(openPath(await readBody(request), files!.launch), { headers });
    } catch (error) { return failed(error, "POST"); }
  };
  /** 복사·잘라내기한 항목 붙여넣기, 휴지통으로 옮기기, 새 폴더, 새 파일, 이름 바꾸기. 열기와 같은 쓰기 검사를 거친다. */
  const writeFiles = async (request: Request, pathname: string) => {
    try {
      checkWrite(request, config.webPort);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "파일 정리 요청은 query를 받지 않습니다.");
      const body = await readBody(request);
      return Response.json(pathname === FILES_CLIPBOARD_PATH ? await copyToClipboard(body, files!.clipboard)
        : pathname === FILES_PASTE_PATH ? pasteItems(body) : pathname === FILES_MKDIR_PATH ? makeFolder(body) : pathname === FILES_MKFILE_PATH ? makeFile(body)
        : pathname === FILES_RENAME_PATH ? renameItem(body) : deleteItems(body, files!.remove ?? systemRemover), { headers });
    } catch (error) { return failed(error, "POST"); }
  };
  /** 뷰어에서 고친 글 저장. 쓰기 검사는 같고, 파일 하나를 base64로 받으므로 크기 상한만 크다. */
  const saveText = async (request: Request) => {
    try {
      checkWrite(request, config.webPort, MAX_IMPORT_BYTES);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "저장 요청은 query를 받지 않습니다.");
      return Response.json(saveFile(await readBody(request)), { headers });
    } catch (error) { return failed(error, "POST"); }
  };
  /** 작업 상태·고정·종료·종료 취소·삭제. 메모 저장과 같은 쓰기 검사(같은 출처 JSON)를 거친다. */
  const actOnSession = async (request: Request, encoded: string) => {
    try {
      checkWrite(request, config.webPort);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "세션 정리는 query를 받지 않습니다.");
      let id: string;
      try { id = decodeURIComponent(encoded); } catch { throw new RelayError("INVALID_ARGUMENT", "잘못된 URL 인코딩입니다."); }
      return Response.json(writer!.act(id, parseAction(await readBody(request))), { headers });
    } catch (error) { return failed(error, "POST"); }
  };
  /** 계산 이력 추가·지우기. 메모 저장과 같은 쓰기 검사(같은 출처 JSON)를 거친다. */
  const saveCalculation = async (request: Request) => {
    try {
      checkWrite(request, config.webPort);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "계산 이력 저장은 query를 받지 않습니다.");
      return Response.json(calculator!.apply(parseHistoryAction(await readBody(request))), { headers });
    } catch (error) { return failed(error, "GET, POST"); }
  };
  /** query를 키 하나에 값 하나로 읽는다. */
  const queryOf = (url: URL) => {
    const result: Record<string, string> = {};
    for (const [key, value] of url.searchParams) {
      if (Object.hasOwn(result, key)) throw new RelayError("INVALID_ARGUMENT", `중복된 query key: ${key}`);
      result[key] = value;
    }
    return result;
  };
  /** Task·보드·일정 조회. ETag가 저장 번호(revision)라 바뀌지 않았으면 304로 본문 없이 답한다. */
  const readPlanner = (request: Request, url: URL) => {
    const store = planner!;
    const query = queryOf(url);
    if (url.pathname === BOARD_PATH && url.search) throw new RelayError("INVALID_ARGUMENT", "업무 보드는 query를 받지 않습니다.");
    const taskFilter = url.pathname === TASKS_PATH ? parseTaskFilter(query) : {};
    const eventFilter = url.pathname === EVENTS_PATH ? parseEventFilter(query) : {};
    const tag = `"${store.revision()}"`;
    if (request.headers.get("if-none-match") === tag) return new Response(null, { status: 304, headers: { ...headers, ETag: tag } });
    const data = url.pathname === TASKS_PATH ? store.tasks(taskFilter) : url.pathname === EVENTS_PATH ? store.events(eventFilter) : store.board();
    return Response.json(data, { headers: { ...headers, ETag: `"${data.revision}"` } });
  };
  /** Task·일정 저장 묶음과 보드 동작. 메모 저장과 같은 쓰기 검사(같은 출처 JSON)를 거친다. */
  const savePlanner = async (request: Request, pathname: string) => {
    try {
      checkWrite(request, config.webPort);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "저장은 query를 받지 않습니다.");
      const body = await readBody(request);
      return Response.json(pathname === TASKS_PATH ? planner!.applyTasks(parseTaskBatch(body))
        : pathname === EVENTS_PATH ? planner!.applyEvents(parseEventBatch(body)) : planner!.applyBoard(parseBoardAction(body)), { headers });
    } catch (error) { return failed(error, "GET, POST"); }
  };
  /** 공휴일 즉시 동기화. 메모 저장과 같은 쓰기 검사를 거친다. 인증키가 없으면 409다. */
  const syncHolidays = async (request: Request) => {
    try {
      checkWrite(request, config.webPort);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "공휴일 동기화는 query를 받지 않습니다.");
      await readBody(request);
      return Response.json(await syncLocalHolidays(config), { headers });
    } catch (error) { return failed(error, "POST"); }
  };
  /** 파일 탐색기 조회. 디스크 내용이라 다른 사이트(같은 컴퓨터의 다른 포트 포함)가 넣는 요청은 받지 않는다. */
  const readFiles = async (request: Request, url: URL): Promise<Response> => {
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin" && site !== "none") throw new RelayError("FORBIDDEN", "이 화면에서 보낸 요청만 받습니다.", 2, 403);
    if (url.pathname === `${FILES_PATH}/content`) return fileResponse(request, url, headers);
    if (url.pathname === `${FILES_PATH}/places`) {
      if (url.search) throw new RelayError("INVALID_ARGUMENT", "places는 query를 받지 않습니다.");
      return Response.json(places(), { headers });
    }
    if (url.pathname === FILES_PATH && url.searchParams.has("q")) return Response.json(await searchDirectory(url.searchParams, request.signal), { headers });
    if (url.pathname !== FILES_PATH && url.pathname !== FILES_STAT_PATH) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
    for (const key of url.searchParams.keys()) if (key !== "path") throw new RelayError("INVALID_ARGUMENT", `허용하지 않는 query key: ${key}`);
    if (url.searchParams.getAll("path").length !== 1) throw new RelayError("INVALID_ARGUMENT", "path를 한 번 주세요.");
    const target = url.searchParams.get("path");
    return Response.json(url.pathname === FILES_STAT_PATH ? statPath(target) : listDirectory(target), { headers });
  };
  const read = async (request: Request): Promise<Response> => {
    let allow: string | undefined;
    try {
      const url = new URL(request.url);
      const notesPath = url.pathname === NOTES_PATH;
      const exportPath = Boolean(notes) && url.pathname === NOTES_EXPORT_PATH;
      const importPath = Boolean(notes) && url.pathname === NOTES_IMPORT_PATH;
      const uploadPath = Boolean(notes) && url.pathname === NOTE_IMAGES_PATH;
      const noteFilesPath = Boolean(notes) && url.pathname === NOTE_FILES_PATH;
      const image = notes ? NOTE_IMAGE.exec(url.pathname) : null;
      const filesPath = Boolean(files) && (url.pathname === FILES_PATH || url.pathname.startsWith(`${FILES_PATH}/`));
      const actionPath = Boolean(writer) && SESSION_ACTIONS.test(url.pathname);
      const calculatorPath = Boolean(calculator) && url.pathname === CALCULATOR_PATH;
      const plannerPath = Boolean(planner) && PLANNER_PATHS.has(url.pathname);
      if ((notesPath && notes) || noteFilesPath || calculatorPath || plannerPath) allow = "GET, POST";
      if (url.pathname === HOLIDAY_SYNC_PATH) allow = "POST";
      if (importPath || uploadPath || actionPath || (filesPath && FILES_WRITE_PATHS.has(url.pathname))) allow = "POST";
      const player = url.pathname === PLAYER_PATH;
      checkRequest(request, config.webPort, { allowCrossSite: player });
      if (allow === "POST") throw new RelayError("METHOD_NOT_ALLOWED", `${url.pathname === HOLIDAY_SYNC_PATH ? "공휴일 동기화" : importPath ? "가져오기" : uploadPath ? "그림 올리기" : actionPath ? "세션 정리" : filesPath && url.pathname === FILES_SAVE_PATH ? "저장" : filesPath && url.pathname !== FILES_OPEN_PATH ? "파일 정리" : "열기"}는 POST만 허용합니다.`, 2, 405);
      if (request.method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", allow ? `${calculatorPath ? "계산 이력" : plannerPath ? "일정 관리" : "메모"}는 GET 조회와 POST 저장만 허용합니다.` : "GET 조회만 허용합니다.", 2, 405);
      if (notesPath) return listNotes(request, url);
      if (noteFilesPath) {
        if (url.search) throw new RelayError("INVALID_ARGUMENT", "파일 형식 조회는 query를 받지 않습니다.");
        return Response.json(noteFileInfo(), { headers });
      }
      if (calculatorPath) {
        if (url.search) throw new RelayError("INVALID_ARGUMENT", "계산 이력은 query를 받지 않습니다.");
        return Response.json(calculator!.list(), { headers });
      }
      if (plannerPath) return readPlanner(request, url);
      if (exportPath) return exportNotes(url);
      if (image) return readImage(request, url, image[1]!);
      if (filesPath) return await readFiles(request, url);
      if (player) return new Response(playerHtml(playerTarget(url)), { headers: { ...playerHeaders(config.webPort), ...pid, "Content-Type": "text/html; charset=utf-8" } });
      if (url.pathname === MERMAID_FRAME_PATH) return new Response(mermaidFrameHtml, { headers: { ...diagramHeaders(), ...pid, "Content-Type": "text/html; charset=utf-8" } });
      if (url.pathname === FULL_SCREEN_PATH) return Response.json({ schemaVersion: 1, fullScreen: isFullScreen() }, { headers });
      if (url.pathname.startsWith("/api/")) {
        if (!service) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
        return Response.json(api(url, service, config), { headers });
      }
      const asset = assets.get(/^\/sessions\/[^/]+$/.test(url.pathname) ? "/" : url.pathname);
      if (!asset) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      if ("file" in asset) return new Response(Bun.file(asset.file), { headers: { ...headers, "Content-Type": asset.type, "Cache-Control": asset.cache } });
      return new Response(asset.type.startsWith("text/html") ? pageFor(asset.body, environment().kind, generation) : asset.body, { headers: { ...headers, "Content-Type": asset.type } });
    } catch (error) { return failed(error, allow); }
  };
  /** 블루프린트·봇·전달 API. 로컬 SQLite 저장소와 다중 봇 레지스트리로 처리한다. */
  const serveBlueprints = async (request: Request, url: URL) => {
    try {
      if (!blueprints?.store) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      if (request.method !== "GET" && request.method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "GET 조회와 POST만 허용합니다.", 2, 405);
      let body: unknown;
      if (request.method === "POST") { checkWrite(request, config.webPort); body = await readBody(request); } else checkRequest(request, config.webPort);
      const query = queryOf(url);
      const result = await serveBlueprintLocal(
        {
          store: blueprints.store,
          registry: blueprints.registry,
          loadSources: async () => {
            const noteItems = notes ? notes.list().items : [];
            const sessions = service?.repo.rows("", [], 200, 0) ?? [];
            let meta, cards, semanticLinks;
            const eng = index?.engine();
            if (eng) {
              try {
                const [m, l] = await Promise.all([eng.metaList(), eng.links()]);
                meta = m.items;
                semanticLinks = l.items;
              } catch { /* 색인 메타 없이도 메모 컴파일은 진행한다. */ }
            }
            return { notes: noteItems, sessions, ...(meta ? { meta } : {}), ...(cards ? { cards } : {}), ...(semanticLinks ? { semanticLinks } : {}) };
          },
        },
        request.method, url.pathname, query, body, request.headers.get("if-none-match"),
      );
      if (!result) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      if (result.status === 304) return new Response(null, { status: 304, headers: { ...headers, ...(result.etag ? { ETag: result.etag } : {}) } });
      return Response.json(result.body, { status: result.status, headers: { ...headers, ...(result.etag ? { ETag: result.etag } : {}) } });
    } catch (error) { return failed(error, "GET, POST"); }
  };
  /** 채팅 API. 쓰기는 메모 저장과 같은 검사(같은 출처 JSON)를 거친다. 올린 파일 보기는 화면이 그림으로 넣어 읽는다. */
  const serveChats = async (request: Request, url: URL) => {
    try {
      if (!chat) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      if (request.method !== "GET" && request.method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "GET 조회와 POST만 허용합니다.", 2, 405);
      let body: unknown;
      if (request.method === "POST") { checkWrite(request, config.webPort, url.pathname === CHAT_UPLOADS_PATH ? MAX_CHAT_UPLOAD_BODY : undefined); body = await readBody(request); }
      else {
        checkRequest(request, config.webPort);
        const site = request.headers.get("sec-fetch-site");
        if (site !== null && site !== "same-origin" && site !== "none") throw new RelayError("FORBIDDEN", "이 화면에서 보낸 요청만 받습니다.", 2, 403);
      }
      const result = await serveChat(chat, request.method, url.pathname, queryOf(url), body, request.headers.get("if-none-match"));
      if (!result) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      const tag: Record<string, string> = result.etag ? { ETag: result.etag } : {};
      if ("file" in result) {
        // 그림만 화면에 그대로 보이고, 그 밖의 파일은 내려받기로만 준다. 어느 쪽도 문서로 열려 스크립트를 돌리지 못한다.
        return new Response(Bun.file(result.file.path), { headers: { ...headers, ...tag, "Cache-Control": "private, max-age=31536000, immutable",
          "Content-Type": result.file.type, "Content-Security-Policy": "default-src 'none'; sandbox", ...(result.file.image ? {} : { "Content-Disposition": "attachment" } as Record<string, string>) } });
      }
      if (result.status === 304) return new Response(null, { status: 304, headers: { ...headers, ...tag } });
      return Response.json(result.body, { status: result.status, headers: { ...headers, ...tag } });
    } catch (error) { return failed(error, "GET, POST"); }
  };
  /** Git API. 저장소의 내용이 담기므로 읽기도 이 화면에서 보낸 요청만 받는다. */
  const serveRepos = async (request: Request, url: URL) => {
    try {
      if (request.method !== "GET" && request.method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "GET 조회와 POST만 허용합니다.", 2, 405);
      let body: unknown;
      if (request.method === "POST") { checkWrite(request, config.webPort); body = await readBody(request); }
      else {
        checkRequest(request, config.webPort);
        const site = request.headers.get("sec-fetch-site");
        if (site !== null && site !== "same-origin" && site !== "none") throw new RelayError("FORBIDDEN", "이 화면에서 보낸 요청만 받습니다.", 2, 403);
      }
      const result = await serveGit(git!, request.method, url.pathname, queryOf(url), body, request.headers.get("if-none-match"), "screen");
      if (!result) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      return gitResponse(result, headers);
    } catch (error) { return failed(error, "GET, POST"); }
  };
  /** 내장 봇 API. 쓰기는 메모 저장과 같은 검사(같은 출처 JSON)를 거치고, 읽기도 이 화면에서 보낸 요청만 받는다(설정에 이 PC의 폴더 경로가 들어 있다). */
  const serveNative = async (request: Request, url: URL) => {
    try {
      if (!nativeBots) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      if (request.method !== "GET" && request.method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "GET 조회와 POST만 허용합니다.", 2, 405);
      let body: unknown;
      if (request.method === "POST") { checkWrite(request, config.webPort); body = await readBody(request); }
      else {
        checkRequest(request, config.webPort);
        const site = request.headers.get("sec-fetch-site");
        if (site !== null && site !== "same-origin" && site !== "none") throw new RelayError("FORBIDDEN", "이 화면에서 보낸 요청만 받습니다.", 2, 403);
      }
      // 계정 연결은 이 화면에서 시작한 것만 받는다: 동의 화면이 이 PC의 이 주소로 돌아온다.
      const result = await serveNativeBots({ ...nativeBots, connectRedirect: `http://127.0.0.1:${config.webPort}${CONNECTOR_CALLBACK_PATH}` }, request.method, url.pathname, queryOf(url), body);
      if (!result) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      return Response.json(result.body, { status: result.status, headers });
    } catch (error) { return failed(error, "GET, POST"); }
  };
  /**
   * 계정 연결의 동의 화면에서 돌아오는 자리. 브라우저의 이동이라 다른 사이트에서 온 요청으로 보이므로 Host만 보고,
   * 요청이 진짜인지는 연결을 시작할 때 만든 한 번짜리 state로 가린다. 결과는 닫아도 되는 작은 쪽으로 보인다.
   */
  const connectorCallback = async (request: Request, url: URL) => {
    const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
    const page = (ok: boolean, title: string, text: string, status: number) => new Response(
      `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Relay · 계정 연결</title><style>html{color-scheme:light dark;font:15px/1.6 system-ui,sans-serif}body{margin:0;min-height:100vh;display:grid;place-items:center;background:Canvas;color:CanvasText}main{max-width:420px;padding:32px;text-align:center}h1{font-size:19px;margin:14px 0 6px}p{margin:0;opacity:.72;overflow-wrap:anywhere}i{display:inline-grid;place-items:center;width:44px;height:44px;border-radius:50%;font-style:normal;font-size:22px;color:#fff;background:${ok ? "#1f9d55" : "#d64545"}}</style><main data-result="${ok ? "connected" : "failed"}"><i aria-hidden="true">${ok ? "✓" : "!"}</i><h1>${escape(title)}</h1><p>${escape(text)}</p></main></html>`,
      { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" } });
    try {
      if (!nativeBots) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      if (request.method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
      checkRequest(request, config.webPort, { allowCrossSite: true });
      const state = url.searchParams.get("state") ?? "", code = url.searchParams.get("code") ?? undefined, error = url.searchParams.get("error") ?? undefined;
      const account = await nativeBots.connectors.finish(state, { ...(code ? { code } : {}), ...(error ? { error } : {}) });
      return page(true, "계정을 연결했습니다", `${account.address} · 이 창을 닫고 Relay로 돌아가 주세요.`, 200);
    } catch (error) {
      const known = error instanceof RelayError ? error : null;
      return page(false, "계정을 연결하지 못했습니다", known?.message ?? "알 수 없는 오류입니다. Relay의 설정에서 다시 시작해 주세요.", known?.httpStatus ?? 500);
    }
  };
  /** 작업 상태 알림 API. 이 화면에서 보낸 요청만 받는다(받아 간 알림은 다시 주지 않으므로 다른 곳에서 가져가면 안 된다). */
  const serveNotices = async (request: Request, url: URL) => {
    try {
      if (!notify) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      if (request.method !== "GET" && request.method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "GET 조회와 POST만 허용합니다.", 2, 405);
      let body: unknown;
      if (request.method === "POST") { checkWrite(request, config.webPort); body = await readBody(request); }
      else {
        checkRequest(request, config.webPort);
        const site = request.headers.get("sec-fetch-site");
        if (site !== null && site !== "same-origin" && site !== "none") throw new RelayError("FORBIDDEN", "이 화면에서 보낸 요청만 받습니다.", 2, 403);
      }
      const result = await serveNotify(notify, request.method, url.pathname, queryOf(url), body);
      if (!result) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
      return Response.json(result.body, { status: result.status, headers });
    } catch (error) { return failed(error, "GET, POST"); }
  };
  /** 업데이트 확인과 알림. 이 화면에서 보낸 요청만 받는다. */
  const serveUpdate = async (request: Request, url: URL) => {
    try {
      if (request.method !== "GET" && request.method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "GET 조회와 POST만 허용합니다.", 2, 405);
      if (url.search) throw new RelayError("INVALID_ARGUMENT", "업데이트는 query를 받지 않습니다.");
      if (request.method === "GET") { checkRequest(request, config.webPort); return Response.json(update!.view(), { headers }); }
      checkWrite(request, config.webPort);
      return Response.json(await runUpdateAction(update!, parseUpdateAction(await readBody(request))), { headers });
    } catch (error) { return failed(error, "GET, POST"); }
  };
  const local = (request: Request): Response | Promise<Response> => {
    const target = new URL(request.url);
    if (notify && NOTIFY_API.test(target.pathname)) return serveNotices(request, target);
    if (INDEX_API.test(target.pathname)) return serveNotesIndex(request, target);
    if (blueprints?.store && BLUEPRINT_API.test(target.pathname)) return serveBlueprints(request, target);
    if (chat && CHAT_API.test(target.pathname)) return serveChats(request, target);
    if (git && GIT_API.test(target.pathname)) return serveRepos(request, target);
    if (nativeBots && target.pathname === CONNECTOR_CALLBACK_PATH) return connectorCallback(request, target);
    if (nativeBots && NATIVE_BOT_API.test(target.pathname)) return serveNative(request, target);
    if (request.method === "POST") {
      const pathname = target.pathname;
      if (notes && pathname === NOTES_PATH) return saveNotes(request);
      if (notes && pathname === NOTES_IMPORT_PATH) return importNotes(request);
      if (notes && pathname === NOTE_IMAGES_PATH) return saveImage(request);
      if (notes && pathname === NOTE_FILES_PATH) return saveNoteFile(request);
      if (files && pathname === FILES_OPEN_PATH) return openFile(request);
      if (files && FILES_CHANGE_PATHS.has(pathname)) return writeFiles(request, pathname);
      if (files && pathname === FILES_SAVE_PATH) return saveText(request);
      if (calculator && pathname === CALCULATOR_PATH) return saveCalculation(request);
      if (planner && PLANNER_PATHS.has(pathname)) return savePlanner(request, pathname);
      if (pathname === HOLIDAY_SYNC_PATH) return syncHolidays(request);
      const action = writer ? SESSION_ACTIONS.exec(pathname) : null;
      if (action) return actOnSession(request, action[1]);
    }
    return read(request);
  };
  const route = config.mode === "remote" ? remoteHandler(config, local, index?.host, blueprints?.registry, () => update?.poke()) : local;
  const serve = update ? (request: Request) => { const url = new URL(request.url); return url.pathname === UPDATE_PATH ? serveUpdate(request, url) : route(request); } : route;
  if (!hasActiveWork && !generation) return serve;
  return (request: Request) => {
    // 같은 포트로 돌아온 이전 탭의 저장은 로컬·원격 처리기에 넘기기 전에 막는다.
    if (generation && !["GET", "HEAD"].includes(request.method) &&
        (request.headers.has("sec-fetch-site") || request.headers.has("Relay-Generation")) &&
        request.headers.get("Relay-Generation") !== generation) {
      return failed(new RelayError("ENVIRONMENT_MISMATCH", "시험 자료가 바뀌었습니다. 작성한 내용을 복사한 뒤 새로고침하세요.", 2, 409));
    }
    const response = serve(request);
    if (!hasActiveWork || request.method !== "GET" || !request.url.endsWith("/api/v1/health")) return response;
    return Promise.resolve(response).then(result => {
      if (result.ok) {
        let activity = "unknown", restart = "hold";
        try { activity = hasActiveWork() ? "busy" : "idle"; if (cutsWork && !cutsWork()) restart = "safe"; } catch { /* 상태를 모르면 교체를 보류한다. */ }
        result.headers.set("Relay-Activity", activity);
        result.headers.set(RESTART_HEADER, restart);
      }
      return result;
    });
  };
}

/** 이 PC의 SQLite(relay.db)에 있는 자료. 저장 프로필이 있으면(자료를 PostgreSQL에 둔다) 파일을 열지도 만들지도 않는다. */
function openLocal(config: Config, host?: EmbedderHost) {
  const db = openDatabase(config, true);
  // 세션은 읽기 전용 연결로 읽고, 쓰기(메모 저장, 목록에서 하는 세션 정리, 계산 이력)는 따로 연 쓰기 연결로 한다.
  const writeDb = openDatabase(config);
  const notes = new NoteStore(writeDb);
  // 어느 메모도 가리키지 않은 지 오래된 그림은 서버를 켤 때 정리한다. 실패해도 화면은 연다.
  try { notes.pruneImages(); } catch { /* 다음에 켤 때 다시 정리한다. */ }
  const blueprints = new BlueprintStore(writeDb);
  return {
    db: writeDb, service: new SessionService(new SessionRepository(db)), blueprints,
    index: localIndex(writeDb, {}, host ? async (query, model) => (model.key === host.key ? host.query(query) : { failed: "model_mismatch" }) : undefined),
    features: { notes, writer: new SessionService(new SessionRepository(writeDb), config.retentionDays), calculator: new CalculatorStore(writeDb), planner: new PlannerStore(writeDb) },
    close() { db.close(); writeDb.close(); },
  };
}

export function startServer(config: Config) {
  checkServe(config.webPort);
  // 임베딩 설정(embedding.json)이 있으면 이 PC가 임베딩을 맡는다: 검색 질의를 벡터로 바꾸고, 떠 있는 동안 색인 워커를 돌린다. 설정이 잘못됐어도 화면은 연다.
  let host: EmbedderHost | undefined;
  try { const embedding = loadEmbedding(config.dataDirectory); if (embedding) host = new EmbedderHost(embedding); } catch { /* relay embed status가 알린다. */ }
  const local = hostsChat(config) ? null : openLocal(config, host);
  // Relay 내장 봇: Relay가 에이전트 CLI를 직접 띄운다. 다른 앱(Orca)이 꺼져 있어도 채팅이 된다.
  let nativeBotApi: NativeBotApiContext;
  // 작업 상태 알림: 로컬 전용 설정에서는 이 PC가 기록하고, 채팅 저장소를 쓰면 저장소가 기록한다(이 PC는 접수 전에 실패한 예약 회차만 알린다).
  const titles = local ? new ChatStore(local.db) : null;
  const localNotify = titles ? new LocalNotify(path.join(config.dataDirectory, "notify.json"), { title: (id) => titles.thread(id)?.title ?? null }) : null;
  let outbox: NoticeOutbox | null = null;
  const nativeBots = createNativeBots(config, local?.db ?? null, {
    changed: () => void nativeBotApi.changed?.(),
    scheduled: (run, schedule, plannedAt) => localNotify?.scheduled(run.id, schedule, plannedAt),
    scheduleFailed: (schedule, plannedAt, error) => {
      if (localNotify) localNotify.scheduleFailed(schedule, plannedAt);
      else void outbox?.add({ scheduleId: schedule.id, plannedAt, botId: schedule.botId, title: schedule.title, threadId: schedule.threadId, error, at: Date.now() }).catch(() => { /* 남겨 두었다가 다시 보낸다 */ });
    },
  });
  if (nativeBots.hosted) outbox = new NoticeOutbox(path.join(config.dataDirectory, "notify-outbox.json"), nativeBots.hosted.link);
  if (localNotify) {
    // 실행기가 실제로 뜬 뒤(받아들였거나 줄 서기가 아닌 진행)와 끝난 뒤에만 남긴다. 줄 서기와 시작 허가는 알리지 않는다.
    nativeBots.runner.onProgress((run) => { if (run.state === "running" && (run.accepted || (run.activity && !run.activity.queued))) localNotify.started(run); });
    nativeBots.runner.onSettled((run) => localNotify.ended(run));
  }
  const profiles = config.remote?.local ? new LocalServiceProfiles(config) : null;
  const botRegistry = new BotRegistry(
    [
      nativeBots.adapter,
      new OrcaBotAdapter({ config: config.bots?.orca, deviceId: config.remote?.deviceId ?? "local", deviceName: config.remote?.deviceName }),
      new WebhookBotAdapter(local?.blueprints ?? profiles ?? NO_PROFILES),
    ],
    () => local?.blueprints.listProfiles() ?? profiles?.known ?? [],
  );
  const update = new Updater({ directory: path.join(config.dataDirectory, "update"), build: buildId, mirror: config.mode === "remote" && !config.remote?.local ? config.remote?.url ?? null : null });
  const uploadsDirectory = path.join(config.dataDirectory, "chat-uploads");
  const { hosted } = nativeBots;
  const legacyChat = local ? new ChatService(new ChatStore(local.db), botRegistry, uploadsDirectory) : null;
  let botDispatcher: ReturnType<typeof startBotDispatcher> | undefined;
  let executor: ChatExecutor | null = null, chat: ChatApiService;
  if (legacyChat) chat = legacyChat;
  else {
    const uploads = new ChatUploads(uploadsDirectory), files = new DeviceFiles(config.dataDirectory, hosted!.link.deviceId, hosted!.link.local);
    const running = new ChatExecutor({ ...hosted!, dataDirectory: config.dataDirectory, botsDirectory: nativeBots.botsDirectory, runner: nativeBots.runner, scheduler: nativeBots.scheduler, registry: botRegistry, uploads, files, account: (engine) => nativeBots.accounts.accountScope(engine), botsChanged: () => { botRegistry.invalidate(); botDispatcher?.report(); } });
    hosted!.gate.approve = (run) => running.approve(run);
    executor = running;
    chat = new RemoteChatService({ link: hosted!.link, registry: botRegistry, uploads, files, store: hosted!.store, botsDirectory: nativeBots.botsDirectory, sync: () => running.sync() });
  }
  const git: GitService = { working: workingBots(nativeBots), turns: turnsDirectory(nativeBots.botsDirectory), runs: new GitRuns(), discards: new Discards(systemRemover) };
  let server;
  // 봇을 만들거나 고치면 채팅의 봇 목록이 곧바로 따라오게 하고, 서버의 봇 목록(블루프린트 전달 대상)과 채팅 저장소에도 바로 알린다.
  nativeBotApi = { ...nativeBots, changed: async () => { await botRegistry.refreshAdapter(nativeBots.adapter.id); botDispatcher?.report(); await executor?.sync().catch(() => { /* 실행기가 곧 다시 알린다 */ }); } };
  try {
    const serve = handler(local?.service ?? null, config, { ...local?.features, files: { launch: systemLauncher }, index: { engine: () => local?.index ?? null, host }, blueprints: { store: local?.blueprints ?? null, registry: botRegistry }, chat, nativeBots: nativeBotApi,
        notify: localNotify ?? (hosted ? new HostedNotify(hosted.link) : undefined), update, git,
        hasActiveWork: () => !!legacyChat?.busy || !!executor?.busy || nativeBots.store.liveCounts().size > 0 || git.runs.busy,
        cutsWork: () => !!legacyChat?.sendingNow || !!executor?.sendingNow || git.runs.busy });
    server = Bun.serve({ hostname: config.webHost, port: config.webPort,
      // 큰 저장소의 변경 목록은 기본 제한(10초)보다 오래 걸릴 수 있다.
      fetch: (request, server) => { if (GIT_API.test(new URL(request.url).pathname)) server.timeout(request, 120); return serve(request); },
      maxRequestBodySize: config.mode === "remote" ? 256 * 1024 * 1024 : MAX_IMPORT_BYTES, development: false, reusePort: false });
  } catch (error) {
    local?.close();
    if ((error as { code?: string }).code === "EADDRINUSE") throw portFailure(config.webPort, "PORT_IN_USE", "포트가 사용 중입니다. 기존 서버를 확인하거나 --port를 지정하세요.");
    throw new RelayError("SERVER_START_FAILED", "로컬 서버를 시작할 수 없습니다. 포트와 권한을 확인하세요.", 6, 500);
  }
  // 전달로 받은 일이 끝나면 화면이 묻지 않아도 전달 기록과 수신함에 적는다(원격 모드에서는 디스패처가 서버에 보고한다).
  if (local && config.mode !== "remote") nativeBots.runner.onSettled((run) => {
    if (!run.deliveryId) return;
    const id = run.deliveryId;
    void (async () => {
      const delivery = local.blueprints.getDelivery(id);
      const receipt = delivery && await botRegistry.checkDelivery(delivery);
      if (receipt) local.blueprints.updateDelivery(id, receipt);
    })().catch(() => { /* 화면이 다시 물을 때 적는다. */ });
  });
  if (executor) { executor.start(); if (trialAllows("retry")) void outbox?.flush().catch(() => {}); }
  else {
    // 서버가 꺼진 사이에 끝났거나 아직 도는 봇의 차례에 다시 붙고, 줄 서 있던 차례를 잇는다.
    try { nativeBots.runner.start(); } catch { /* 봇 실행기가 서지 못해도 화면은 연다. */ }
    // 예약한 시각에 봇에게 말을 보낸다. 꺼져 있던 동안 지난 예약은 지금 한 번 돈다.
    nativeBots.scheduler.start();
  }
  // 새 버전 확인은 뒤에서 한다. 실패해도 화면과 저장은 그대로다.
  update.start();
  const flush = () => { if (config.mode === "remote") void new RemoteClient(config).flush().catch(() => {}); };
  flush();
  const timer = setInterval(flush, 5 * 60_000);
  timer.unref();
  // 다른 앱의 봇(Orca)은 답이 끝났다고 알려 오지 않아 물어야 안다. 창을 숨긴 동안에는 화면이 묻지 않으므로 여기서 받아 적는다.
  // 끝난 채팅이 「답하는 중」으로 남으면 자동 업데이트가 계속 기다린다. 원격 저장에서는 실행기가 스스로 묻는다.
  const settle = setInterval(() => { if (legacyChat?.busy) void legacyChat.list(true).catch(() => { /* 다음에 다시 묻는다. */ }); }, 30_000);
  settle.unref();
  // 원격 모드면 휴대폰이나 다른 PC의 브라우저 화면에서 이 PC의 파일·저장소와 채팅을 쓸 수 있게 서버에 연결해 둔다(remote.shareFiles·shareChat으로 끈다).
  const agent = startAgent(config, { chat, nativeBots: nativeBotApi, git });
  // 원격 모드면 이 PC의 봇을 서버에 보고하고, 받기로 한 봇(acceptRemote)이면 전달 요청을 가져가 실행한다.
  botDispatcher = startBotDispatcher(config, botRegistry);
  // 로컬 모드이고 공휴일 인증키가 있으면 매일 서울 00:00에 공휴일을 받는다.
  const holidays = startHolidaySync(config);
  const indexer = host && host.config.auto !== false ? startIndexWorker(() => (local && config.mode !== "remote" ? local.index : new RemoteIndex(config)), host) : null;
  let stopped = false;
  return { server, async stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    clearInterval(settle);
    update.stop();
    localNotify?.close(); outbox?.stop();
    legacyChat?.close(); executor?.close(); nativeBots.scheduler.stop(); nativeBots.runner.close(); nativeBots.accounts.close(); agent.stop(); botDispatcher?.stop(); holidays.stop(); indexer?.stop(); host?.stop();
    await server.stop(false);
    local?.close();
  } };
}
