import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('server/src/db/schema.ts')
P.rep('import { bigint, boolean, check, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";',
      'import { bigint, boolean, check, customType, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";')
P.rep('''const stamp = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
''', '''const stamp = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
/** node-postgres는 Buffer, PGlite는 Uint8Array로 돌려준다. 둘 다 Uint8Array로 다룬다. */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({ dataType: () => "bytea" });
''')
P.rep('''export const notesMeta = pgTable("notes_meta", {''', '''/** 메모에 붙인 그림. id는 내용의 sha256이며, 사용자마다 따로 둔다. 본문은 /api/v1/notes/images/<id>로 가리킨다. */
export const noteImages = pgTable("note_images", {
  userId: text("user_id").notNull().references(() => users.id),
  id: text("id").notNull(),
  type: text("type").notNull(),
  size: integer("size").notNull(),
  data: bytea("data").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.id] }),
  check("note_images_id_check", sql`length(${t.id}) = 64`),
]);

export const notesMeta = pgTable("notes_meta", {''')
P.save()

P = Patch('server/src/notes/notes.service.ts')
P.rep('''import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { EXPORT_FORMAT, mergeDecision, type NoteApplied, type NoteBatch, type NoteExport, type NoteImportResult, type NoteItem, type NoteList } from "@relay/core";
import { DB, lockUser, schema, type Db } from "../db/database.js";

const { notes, notesMeta } = schema;''', '''import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, isNotNull, lt, notInArray, sql } from "drizzle-orm";
import { EXPORT_FORMAT, checkImage, imageIdsIn, mergeDecision, noteImageUrl, type NoteApplied, type NoteBatch, type NoteExport, type NoteImage, type NoteImageExport,
  type NoteImageType, type NoteImportResult, type NoteItem, type NoteList } from "@relay/core";
import { DB, lockUser, schema, type Db } from "../db/database.js";

const { notes, notesMeta, noteImages } = schema;
/** 쓰는 메모가 없는 그림을 지우기까지 기다리는 시간. 로컬 서버와 같다. */
export const IMAGE_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");''')
P.rep('''  async exportAll(userId: string, now = new Date()): Promise<NoteExport> {
    return { format: EXPORT_FORMAT, schemaVersion: 1, exportedAt: now.toISOString(), items: (await this.list(userId)).items };
  }
''', '''  /** 다른 환경으로 옮길 파일. 메모가 가리키는 그림을 base64로 담는다(그림이 없으면 images 키를 넣지 않는다). */
  async exportAll(userId: string, now = new Date()): Promise<NoteExport> {
    const { items } = await this.list(userId);
    const ids = [...new Set(items.flatMap((item) => (item.kind === "note" ? imageIdsIn(item.body) : [])))];
    const images: NoteImageExport[] = [];
    for (let offset = 0; offset < ids.length; offset += 100) {
      const rows = await this.db.select({ id: noteImages.id, type: noteImages.type, data: noteImages.data }).from(noteImages)
        .where(and(eq(noteImages.userId, userId), inArray(noteImages.id, ids.slice(offset, offset + 100))));
      for (const row of rows) images.push({ id: row.id, type: row.type as NoteImageType, data: Buffer.from(row.data).toString("base64") });
    }
    return { format: EXPORT_FORMAT, schemaVersion: 1, exportedAt: now.toISOString(), items, ...(images.length ? { images } : {}) };
  }

  /** 그림을 저장한다. 같은 내용이면 이미 있는 것을 그대로 쓴다. */
  async saveImage(userId: string, bytes: Uint8Array, now = Date.now()): Promise<NoteImage> {
    const type = checkImage(bytes);
    const id = sha256(bytes);
    await this.db.insert(noteImages).values({ userId, id, type, size: bytes.length, data: bytes, createdAt: now }).onConflictDoNothing();
    return { schemaVersion: 1, id, type, size: bytes.length, url: noteImageUrl(id) };
  }

  async image(userId: string, id: string): Promise<{ type: NoteImageType; data: Uint8Array } | null> {
    const [row] = await this.db.select({ type: noteImages.type, data: noteImages.data }).from(noteImages)
      .where(and(eq(noteImages.userId, userId), eq(noteImages.id, id))).limit(1);
    return row ? { type: row.type as NoteImageType, data: row.data } : null;
  }

  /** 어느 메모도 가리키지 않은 채 IMAGE_GRACE_MS가 지난 그림을 지운다. 지운 수를 돌려준다. */
  async pruneImages(now = Date.now()): Promise<number> {
    const old = await this.db.select({ userId: noteImages.userId, id: noteImages.id }).from(noteImages).where(lt(noteImages.createdAt, now - IMAGE_GRACE_MS));
    let removed = 0;
    for (const userId of new Set(old.map((row) => row.userId))) {
      const used = new Set((await this.db.select({ body: notes.body }).from(notes)
        .where(and(eq(notes.userId, userId), eq(notes.kind, "note"), sql`strpos(${notes.body}, ${"/api/v1/notes/images/"}) > 0`)))
        .flatMap((row) => imageIdsIn(row.body)));
      const unused = old.filter((row) => row.userId === userId && !used.has(row.id)).map((row) => row.id);
      for (let offset = 0; offset < unused.length; offset += 100) {
        const deleted = await this.db.delete(noteImages).where(and(eq(noteImages.userId, userId), inArray(noteImages.id, unused.slice(offset, offset + 100))))
          .returning({ id: noteImages.id });
        removed += deleted.length;
      }
    }
    return removed;
  }

  /** 가져온 그림을 넣는다. 내용의 해시가 id와 다르거나 받지 않는 형식이면 버린다. */
  private async mergeImages(userId: string, images: Array<{ id: string; data: string }>, tx: Db, now = Date.now()) {
    for (const image of images) {
      const bytes = Buffer.from(image.data, "base64");
      let type: NoteImageType;
      try { type = checkImage(bytes); } catch { continue; }
      if (sha256(bytes) !== image.id) continue;
      await tx.insert(noteImages).values({ userId, id: image.id, type, size: bytes.length, data: bytes, createdAt: now }).onConflictDoNothing();
    }
  }
''')
P.rep('''  async merge(userId: string, items: NoteItem[]): Promise<NoteImportResult> {
    return this.db.transaction(async (tx) => {
      await lockUser(tx, userId);''', '''  async merge(userId: string, items: NoteItem[], images: Array<{ id: string; data: string }> = []): Promise<NoteImportResult> {
    return this.db.transaction(async (tx) => {
      await lockUser(tx, userId);
      await this.mergeImages(userId, images, tx);''')
P.save()

P = Patch('server/src/notes/notes.controller.ts')
P.rep('''import { Body, Controller, Get, Headers, HttpCode, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { RelayError, exportFileName, parseBatch, parseExport } from "@relay/core";''', '''import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { IMAGE_ID, RelayError, exportFileName, parseBatch, parseExport, parseExportImages, parseImageUpload } from "@relay/core";''')
P.rep('''    return this.notes.merge(auth.userId, parseExport(body));
  }
}''', '''    return this.notes.merge(auth.userId, parseExport(body), parseExportImages(body));
  }

  /** 붙여 넣거나 고른 그림 한 장을 `{ data: base64 }`로 받는다. 돌려준 url을 본문에 넣는다. */
  @Post("images")
  @HttpCode(200)
  saveImage(@Auth() auth: AuthContext, @Body() body: unknown, @Query() query: Record<string, unknown>) {
    noQuery(query, "그림 올리기");
    return this.notes.saveImage(auth.userId, Buffer.from(parseImageUpload(body).data, "base64"));
  }

  /** 그림 보기. id가 내용의 해시라 오래 보관해도 되고, 문서로 열어도 아무것도 실행하지 않게 격리한다. */
  @Get("images/:id")
  async image(@Auth() auth: AuthContext, @Param("id") id: string, @Query() query: Record<string, unknown>,
    @Headers("if-none-match") ifNoneMatch: string | undefined, @Res() response: Response) {
    noQuery(query, "그림 보기");
    if (!IMAGE_ID.test(id)) throw new RelayError("INVALID_ARGUMENT", "그림 id가 올바르지 않습니다.");
    const tag = `"${id}"`;
    if (ifNoneMatch === tag) { response.status(304).setHeader("ETag", tag).setHeader("Cache-Control", "private, max-age=31536000, immutable").end(); return; }
    const image = await this.notes.image(auth.userId, id);
    if (!image) throw new RelayError("NOT_FOUND", "그림이 없습니다.", 3, 404);
    response.setHeader("ETag", tag).setHeader("Cache-Control", "private, max-age=31536000, immutable").setHeader("Content-Type", image.type)
      .setHeader("Content-Security-Policy", "default-src 'none'; sandbox").send(Buffer.from(image.data));
  }
}''')
P.save()

P = Patch('server/src/app.ts')
P.rep('''import express from "express";
''', '''import express from "express";
import { MAX_IMAGE_UPLOAD_BYTES } from "@relay/core";
''')
P.rep('''/** 본문 상한. 로컬 서버와 같다: 가져오기 64MB, 나머지 8MB. 파일 올리기(PUT)는 본문을 파서 없이 스트림으로 받는다. */''',
      '''/** 본문 상한. 로컬 서버와 같다: 가져오기 64MB, 메모 그림 16MB, 나머지 8MB. 파일 올리기(PUT)는 본문을 파서 없이 스트림으로 받는다. */''')
P.rep('''  app.use("/api/v1/notes/import", json(MAX_IMPORT_BYTES));
''', '''  app.use("/api/v1/notes/import", json(MAX_IMPORT_BYTES));
  app.use("/api/v1/notes/images", json(MAX_IMAGE_UPLOAD_BYTES));
''')
P.rep('''    if (request.path === "/api/v1/import" || request.path === "/api/v1/notes/import") return next();''',
      '''    if (request.path === "/api/v1/import" || request.path === "/api/v1/notes/import" || request.path.startsWith("/api/v1/notes/images")) return next();''')
P.save()

P = Patch('server/src/maintenance/maintenance.service.ts')
P.rep('''import { FilesService } from "../files/files.service.js";
''', '''import { FilesService } from "../files/files.service.js";
import { NotesService } from "../notes/notes.service.js";
''')
P.rep('''/** 매일 새벽: 보관 기간이 지난 세션, 하루 지난 멱등 키, 30일 지난 휴지통을 비운다. 기동 때도 한 번 돈다. */''',
      '''/** 매일 새벽: 보관 기간이 지난 세션, 하루 지난 멱등 키, 30일 지난 휴지통, 30일 넘게 어느 메모도 쓰지 않은 그림을 비운다. 기동 때도 한 번 돈다. */''')
P.rep('''  constructor(@Inject(DB) private readonly db: Db, private readonly sessions: SessionsService, private readonly files: FilesService) {}''',
      '''  constructor(@Inject(DB) private readonly db: Db, private readonly sessions: SessionsService, private readonly files: FilesService,
    private readonly notes: NotesService) {}''')
P.rep('''      const trash = await this.files.purgeTrash();
      this.logger.log(`${reason}: 보관 기간 지난 세션 ${sessions}건, 휴지통 ${trash}묶음 정리`);''', '''      const trash = await this.files.purgeTrash();
      const images = await this.notes.pruneImages();
      this.logger.log(`${reason}: 보관 기간 지난 세션 ${sessions}건, 휴지통 ${trash}묶음, 쓰지 않는 메모 그림 ${images}장 정리`);''')
P.save()
