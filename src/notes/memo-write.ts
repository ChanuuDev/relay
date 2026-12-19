import { readFileSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { DOC_STATUSES, DOC_TYPES, headingOf, MAX_BODY, MAX_NAME, type DocStatus, type DocType, NOTE_FILES_PATH, NOTE_IMAGES_PATH, type NoteBatch, type NoteBlob, type NoteItem, type NoteList } from "@relay/core";
import { loadConfig, type Config } from "../config";
import { openDatabase } from "../db/database";
import { invalid, RelayError } from "../errors";
import { RemoteClient } from "../remote/client";
import { turnGuard } from "../bots/native/materials";
import { withIndex } from "./embed-cli";
import { prepareAttachment, type Upload } from "./memo-attach";
import type { MemoIndex } from "./memo";
import { NoteStore, parseBatch } from "./notes.store";

// `relay memo write`·`relay memo mkdir`: 에이전트가 메모 API의 JSON을 조립하지 않고 메모를 쓰고 고친다.
// 저장은 메모 저장 경로(POST /api/v1/notes와 같은 묶음) 하나만 쓴다. 폴더는 경로로 주면 없는 것만 만든다.

type Tools = { asciiJson: (value: unknown) => string; memoIndex: (config: Config) => Promise<MemoIndex> };
type Folder = Extract<NoteItem, { kind: "folder" }>;
type Note = Extract<NoteItem, { kind: "note" }>;

/** 메모 목록을 읽고 저장 묶음을 보낸다. 원격 모드면 원격 서버에 쓴다. */
type NoteAccess = { list: () => Promise<NoteList>; apply: (batch: NoteBatch, upload?: Upload) => Promise<{ revision: number }> };
async function withNotes<T>(config: Config, action: (access: NoteAccess) => Promise<T>): Promise<T> {
  const guard = turnGuard(config);
  // 봇의 차례면 제외한 메모와 폴더를 빼고 보이고, 저장하기 전에 다뤄도 되는 자료인지 본다.
  const seen = (access: NoteAccess): NoteAccess => (guard ? {
    list: async () => { const all = await access.list(); return { ...all, items: await guard.noteItems(all.items) }; },
    apply: async (batch, upload) => { await guard.noteBatch((await access.list()).items, batch); return access.apply(batch, upload); },
  } : access);
  if (config.mode === "remote") {
    const client = new RemoteClient(config, 30_000);
    return action(seen({
      list: () => client.json<NoteList>("/api/v1/notes"),
      apply: async (batch, upload) => {
        if (upload) {
          const blob = await client.json<NoteBlob>(upload.inline ? NOTE_IMAGES_PATH : NOTE_FILES_PATH, { data: upload.bytes.toString("base64") });
          if (blob.id !== upload.sha256) throw new RelayError("STORAGE_ERROR", "저장된 첨부 파일의 해시가 다릅니다.", 5, 502);
        }
        return client.json<{ revision: number }>("/api/v1/notes", batch);
      },
    }));
  }
  const db = openDatabase(config);
  try {
    const store = new NoteStore(db);
    return await action(seen({
      list: async () => store.list(),
      apply: async (batch, upload) => db.transaction(() => {
        if (upload) {
          if (upload.inline) store.saveImage(upload.bytes);
          else store.saveFile(upload.bytes);
        }
        return store.apply(parseBatch(batch));
      })(),
    }));
  } finally { db.close(); }
}

const same = (a: string, b: string) => a.trim().toLocaleLowerCase("ko") === b.trim().toLocaleLowerCase("ko");
/** "Relay/설계" 같은 경로의 폴더를 차례로 찾고, 없는 것부터 아래는 새로 만든다. 같은 이름이 여럿이면 먼저 만든 폴더를 쓴다. */
export function ensureFolders(items: readonly NoteItem[], raw: string, makeId: () => string, now: number): { folderId: string | null; path: Array<{ id: string; name: string }>; created: Folder[] } {
  const names = raw.split("/").map((part) => part.trim()).filter(Boolean);
  for (const name of names) if (name.length > MAX_NAME) invalid(`폴더 이름이 너무 깁니다(최대 ${MAX_NAME}자): ${name.slice(0, 30)}…`);
  const folders = items.filter((item): item is Folder => item.kind === "folder");
  const ids = new Set(folders.map((folder) => folder.id));
  const created: Folder[] = [];
  const trail: Array<{ id: string; name: string }> = [];
  let parent: string | null = null;
  for (const name of names) {
    const at: string | null = parent;
    // 없는 폴더를 가리키는 항목은 화면에서 최상위에 보이므로 최상위로 본다.
    const found = folders.filter((folder) => (folder.parentId && ids.has(folder.parentId) ? folder.parentId : null) === at && same(folder.name, name))
      .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))[0] ?? created.find((folder) => folder.parentId === at && same(folder.name, name));
    const folder: Folder = found ?? { id: makeId(), kind: "folder", parentId: at, name, position: null, createdAt: now, updatedAt: now };
    if (!found) created.push(folder);
    trail.push({ id: folder.id, name: folder.name });
    parent = folder.id;
  }
  return { folderId: parent, path: trail, created };
}

/** 폴더 경로에 메모를 쓴다. 그 폴더에 같은 제목의 글 메모가 있으면 새로 만들지 않고 본문을 고친다(같은 명령을 다시 불러도 겹쳐 생기지 않는다).
 *  제목을 주지 않으면 본문의 첫 `# 제목`을 쓴다. */
export async function putNote(config: Config, input: { path: string; title?: string; body: string; beforeUpdate?: (note: Note) => Promise<void> }): Promise<{ action: "created" | "updated" | "unchanged"; item: Note; path: Array<{ id: string; name: string }>; created: Folder[] }> {
  const body = input.body.replace(/\r\n?/g, "\n");
  if (body.length > MAX_BODY) invalid(`본문이 너무 깁니다(최대 ${MAX_BODY.toLocaleString("en-US")}자).`);
  const now = Date.now();
  return withNotes(config, async (access) => {
    const items = (await access.list()).items;
    const ensured = ensureFolders(items, input.path, () => crypto.randomUUID(), now);
    const heading = body.split("\n").map((line) => headingOf(line)).find((head) => head?.[0] === 1)?.[1]?.trim();
    const title = (input.title?.trim() || heading || "").slice(0, MAX_NAME);
    const found = title ? items.filter((item): item is Note => item.kind === "note" && item.parentId === ensured.folderId && !item.file && same(item.title, title))
      .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))[0] : undefined;
    if (found) {
      if (found.body === body) return { action: "unchanged" as const, item: found, path: ensured.path, created: [] };
      await input.beforeUpdate?.(found);
      const item: Note = { ...found, body, updatedAt: now };
      await access.apply({ upserts: [item], deletes: [] });
      return { action: "updated" as const, item, path: ensured.path, created: [] };
    }
    const item: Note = { id: crypto.randomUUID(), kind: "note", parentId: ensured.folderId, title, body, position: null, createdAt: now, updatedAt: now };
    await access.apply({ upserts: [...ensured.created, item], deletes: [] });
    return { action: "created" as const, item, path: ensured.path, created: ensured.created };
  });
}

function readBody(o: { file?: string; stdin?: boolean; body?: string }): string {
  if ([o.file !== undefined, o.stdin === true, o.body !== undefined].filter(Boolean).length !== 1) invalid("본문은 --file <파일>, --stdin, --body <글> 중 하나로 주세요.");
  if (o.body !== undefined) return o.body;
  let bytes: Uint8Array;
  try { bytes = readFileSync(o.file !== undefined ? path.resolve(o.file) : 0); } catch { throw new RelayError("FILE_NOT_FOUND", `본문 파일을 읽을 수 없습니다: ${o.file ?? "표준 입력"}`, 3, 404); }
  // Windows PowerShell이 만든 UTF-16 파일과 BOM이 붙은 UTF-8도 받는다. 다른 코드 페이지로 깨진 글은 저장하지 않는다.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes).replace(/^﻿/, "");
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, ""); }
  catch { return invalid("본문이 UTF-8 텍스트가 아닙니다. UTF-8로 저장한 파일을 --file로 주세요."); }
}

export function memoWriteCommands(memo: Command, tools: Tools) {
  const print = (command: Command, data: unknown, text: string): void =>
    void process.stdout.write(command.optsWithGlobals().json ? `${tools.asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));

  memo.command("attach").description("일반 메모에 그림·다른 메모 링크를 덧붙이거나 폴더에 파일을 올림. 같은 첨부는 한 번만 저장하며 같은 이름의 다른 파일은 거절")
    .option("--note <id>", "그림 또는 링크를 덧붙일 메모 ID")
    .option("--image <path>", "본문 그림 (PNG·JPEG·GIF·WebP·AVIF, 10MB까지)")
    .option("--alt <text>", "그림 설명 (생략하면 파일 이름)")
    .option("--link <id>", "연결할 다른 메모 ID")
    .option("--folder <id>", "파일을 올릴 폴더 ID")
    .option("--file <path>", "파일 메모로 올릴 그림·PDF(20MB까지) 또는 UTF-8 글 파일(20만 자까지)")
    .action(async (_, c: Command) => {
      const o = c.optsWithGlobals();
      const config = loadConfig(o.dataDir);
      turnGuard(config)?.mayEdit("메모 첨부");
      await withNotes(config, async (access) => {
        const list = await access.list();
        const { item, upload, action, sha256, linkedId } = prepareAttachment(list, o);
        const revision = action === "unchanged" ? list.revision
          : (await access.apply(parseBatch({ upserts: [item], baseRevision: list.revision }), upload)).revision;
        const result = { schemaVersion: 1, action, noteId: item.id, folderId: item.parentId, linkedId, sha256, revision };
        const label = { created: "파일 등록", appended: "본문에 추가", unchanged: "이미 첨부됨" }[action];
        print(c, result, [label, "메모 ID: " + item.id, linkedId ? "연결한 메모 ID: " + linkedId : "SHA-256: " + sha256].join("\n"));
      });
    });

  memo.command("write").description("메모를 새로 쓰거나(--title·--path) 있는 메모의 본문을 바꿈(--note). 본문은 --file·--stdin·--body 중 하나. 폴더 경로의 없는 폴더는 만듦")
    .option("--note <id>", "고칠 메모 ID (없으면 새 메모를 씀)")
    .option("--title <text>", "제목 (새 메모에서 생략하면 본문의 첫 # 제목)")
    .option("--path <folders>", "새 메모를 넣을 폴더 경로, 예: \"Relay/설계\" (없는 폴더는 만듦)")
    .option("--folder <id>", "새 메모를 넣을 폴더 ID")
    .option("--file <path>", "본문을 UTF-8 파일에서 읽음").option("--stdin", "본문을 표준 입력에서 읽음").option("--body <text>", "본문")
    .option("--append", "--note와 함께: 본문을 바꾸지 않고 끝에 덧붙임")
    .option("--type <type>", `문서 유형: ${DOC_TYPES.join(" | ")}`).option("--status <status>", `문서 상태: ${DOC_STATUSES.join(" | ")} | none`)
    .option("--project <name>", "프로젝트 이름(검색에서 프로젝트로 좁힐 때 씀)")
    .action(async (own: Record<string, string | boolean | undefined>, c: Command) => {
      // --folder·--type·--status·--project는 relay memo에도 있는 이름이라 commander가 윗 명령의 옵션으로 읽기도 한다. 합쳐진 값에서 꺼낸다.
      const merged = c.optsWithGlobals() as Record<string, string | boolean | undefined>;
      const text = (key: string) => { const value = own[key] ?? merged[key]; return typeof value === "string" ? value : undefined; };
      const o = { note: text("note"), title: text("title")?.trim(), path: text("path"), folder: text("folder"), file: text("file"), stdin: own.stdin === true, body: text("body"),
        append: own.append === true, type: text("type"), status: text("status"), project: text("project") };
      if (o.type !== undefined && !DOC_TYPES.includes(o.type as DocType)) invalid(`--type: ${DOC_TYPES.join(" | ")} 중 하나를 입력하세요.`);
      if (o.status !== undefined && o.status !== "none" && !DOC_STATUSES.includes(o.status as DocStatus)) invalid(`--status: ${DOC_STATUSES.join(" | ")} | none 중 하나를 입력하세요.`);
      if (o.note !== undefined && (o.path !== undefined || o.folder !== undefined)) invalid("--note로 고칠 때는 --path·--folder를 쓰지 않습니다(자리는 그대로 둡니다).");
      if (o.note === undefined && o.append) invalid("--append는 --note와 함께 씁니다.");
      if (o.path !== undefined && o.folder !== undefined) invalid("--path와 --folder 중 하나만 지정하세요.");
      if (o.title !== undefined && o.title.length > MAX_NAME) invalid(`제목이 너무 깁니다(최대 ${MAX_NAME}자).`);
      const given = readBody(o).replace(/\r\n?/g, "\n");
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const now = Date.now();
      const index = o.note !== undefined || o.folder !== undefined ? await tools.memoIndex(config) : null;

      const result = await withNotes(config, async (access) => {
        if (o.note !== undefined) {
          const found = index!.resolve(o.note);
          if (found.kind !== "note") return invalid("--note: 폴더가 아니라 메모 ID를 주세요.");
          if (found.file && found.file.format !== "text") return invalid("그림·PDF 메모는 본문이 없어 고칠 수 없습니다. 이름과 자리만 바꿉니다.");
          const body = o.append ? `${found.body.replace(/\s+$/, "")}${found.body.trim() ? "\n\n" : ""}${given}` : given;
          if (body.length > MAX_BODY) invalid(`본문이 너무 깁니다(최대 ${MAX_BODY.toLocaleString("en-US")}자).`);
          const item: Note = { ...found, title: o.title ?? found.title, body, updatedAt: now };
          const unchanged = item.title === found.title && item.body === found.body;
          const revision = unchanged ? null : (await access.apply({ upserts: [item], deletes: [] })).revision;
          return { action: unchanged ? "unchanged" as const : o.append ? "appended" as const : "updated" as const, item, revision, path: index!.find(found.id).path, created: [] as Folder[] };
        }
        if (given.length > MAX_BODY) invalid(`본문이 너무 깁니다(최대 ${MAX_BODY.toLocaleString("en-US")}자).`);
        let folderId: string | null = null, trail: Array<{ id: string; name: string }> = [], created: Folder[] = [];
        if (o.folder !== undefined) {
          const folder = index!.resolve(o.folder);
          if (folder.kind !== "folder") return invalid("--folder: 메모가 아니라 폴더 ID를 주세요.");
          folderId = folder.id; trail = [...index!.find(folder.id).path, { id: folder.id, name: folder.name }];
        } else if (o.path !== undefined) {
          const ensured = ensureFolders((await access.list()).items, o.path, () => crypto.randomUUID(), now);
          folderId = ensured.folderId; trail = ensured.path; created = ensured.created;
        }
        const heading = given.split("\n").map((line) => headingOf(line)).find((head) => head?.[0] === 1)?.[1]?.trim();
        const item: Note = { id: crypto.randomUUID(), kind: "note", parentId: folderId, title: (o.title ?? heading ?? "").slice(0, MAX_NAME), body: given, position: null, createdAt: now, updatedAt: now };
        const revision = (await access.apply({ upserts: [...created, item], deletes: [] })).revision;
        return { action: "created" as const, item, revision, path: trail, created };
      });

      // 문서 유형·상태·프로젝트는 본문과 따로 저장된다. 새 설계서·결정 기록은 상태를 주지 않으면 초안이다.
      const docType = o.type as DocType | undefined;
      const docStatus = o.status === undefined ? (result.action === "created" && (docType === "design" || docType === "decision") ? "draft" as const : undefined) : o.status === "none" ? null : o.status as DocStatus;
      const meta = docType !== undefined || docStatus !== undefined || o.project !== undefined
        ? (await withIndex(config, (api) => api.setMeta({ noteId: result.item.id, ...(docType ? { docType } : {}), ...(docStatus !== undefined ? { docStatus } : {}), ...(o.project !== undefined ? { project: o.project.trim() } : {}) }))).meta
        : undefined;

      const name = result.item.title.trim() || result.item.body.split("\n").find((line) => line.trim())?.trim().slice(0, 80) || "제목 없는 메모";
      const word = { created: "새 메모를 썼습니다", updated: "메모 본문을 바꿨습니다", appended: "메모 끝에 덧붙였습니다", unchanged: "바뀐 내용이 없어 그대로 두었습니다" }[result.action];
      print(c, { schemaVersion: 1, action: result.action, noteId: result.item.id, revision: result.revision, path: result.path, createdFolders: result.created.map(({ id, name: folder }) => ({ id, name: folder })), ...(meta ? { meta } : {}) },
        [`${word}: ${name} · 메모 ID: ${result.item.id}`, `- 위치: ${result.path.map((part) => part.name).join(" › ") || "최상위"}`,
          ...(result.created.length ? [`- 만든 폴더: ${result.created.map((folder) => folder.name).join(", ")}`] : []),
          `- 읽기: relay memo --find ${result.item.id.slice(0, 8)}`].join("\n"));
    });

  memo.command("mkdir <path>").description("폴더 경로를 없으면 만들고 ID를 보임, 예: relay memo mkdir \"Relay/설계\"")
    .action(async (raw: string, _o: unknown, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const result = await withNotes(config, async (access) => {
        const ensured = ensureFolders((await access.list()).items, raw, () => crypto.randomUUID(), Date.now());
        if (!ensured.folderId) return invalid("폴더 경로를 입력하세요. 예: \"Relay/설계\"");
        const revision = ensured.created.length ? (await access.apply({ upserts: ensured.created, deletes: [] })).revision : null;
        return { ...ensured, revision };
      });
      print(c, { schemaVersion: 1, folderId: result.folderId, path: result.path, createdFolders: result.created.map(({ id, name }) => ({ id, name })), revision: result.revision },
        `${result.created.length ? `폴더를 만들었습니다(${result.created.map((folder) => folder.name).join(", ")})` : "이미 있는 폴더입니다"}: ${result.path.map((part) => part.name).join(" › ")} · 폴더 ID: ${result.folderId}`);
    });
}
