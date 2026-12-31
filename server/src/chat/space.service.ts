import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  CHAT_ROUTING_VERSION, DEVICE_PATH, MAX_SPACES, RelayError, isDeviceRef, spaceStale, targetUnsupported, turnBusy,
  type ChatDetailResponse, type ChatSpaceDeleted, type ChatSpaceImage, type ChatSpaceInput, type ChatSpaceMove, type ChatSpacePatch, type ChatSpaceResponse, type ChatSpacesResponse, type ChatTargetsResponse,
} from "@relay/core";
import { CONFIG } from "../app.tokens.js";
import type { AuthContext } from "../common/decorators.js";
import type { ServerConfig } from "../config.js";
import { DB, lockUser, schema, type Db } from "../db/database.js";
import { botTargetsOf, bump, liveTurn, lockThread, newId, notFound, oneThread, placedIn, revisionOf, spaceBrief, spaceImageVersion, spaceOf, spaceViews, switchable, type SpaceRow } from "./chat.repository.js";
import { ChatService } from "./chat.service.js";

const { chatRooms, chatSpaceBots, chatSpaces, chatThreads, nativeBots } = schema;
/** 실행 PC가 줄인 WebP의 최대 크기. 목록을 읽을 때마다 함께 읽히는 값이라 작게 둔다. */
const MAX_IMAGE_BYTES = 256 * 1024;
const oneSpace = (userId: string, id: string) => and(eq(chatSpaces.userId, userId), eq(chatSpaces.id, id));

/**
 * 스페이스와 봇 배치의 원본. 스페이스는 실행 PC 하나에 묶이고, 작업 디렉토리는 그 PC만 풀 수 있는 참조로 둔다.
 * 스페이스를 바꿔도 이미 접수한 차례는 따라가지 않는다(차례가 접수할 때의 작업 디렉토리를 적어 둔다). 다음 질문부터 새 설정으로 새 세션을 연다.
 */
@Injectable()
export class SpaceService {
  constructor(@Inject(DB) private readonly db: Db, @Inject(CONFIG) private readonly config: ServerConfig, private readonly chats: ChatService) {}

  /** device를 주면 그 PC의 스페이스만 준다. */
  async list(userId: string, deviceId: string | null): Promise<ChatSpacesResponse> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.select().from(chatSpaces).where(and(eq(chatSpaces.userId, userId), ...(deviceId ? [eq(chatSpaces.executionDeviceId, deviceId)] : []))).orderBy(asc(chatSpaces.createdAt), asc(chatSpaces.id));
      return { schemaVersion: 1 as const, revision: await revisionOf(tx, userId), items: await spaceViews(tx, userId, rows) };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  /** 스페이스를 만든다. 요청한 PC가 실행 PC가 된다. 같은 ID로 다시 부르면 만들어 둔 스페이스를 돌려준다. */
  async create(auth: AuthContext, input: ChatSpaceInput): Promise<ChatSpaceResponse> {
    const { userId, deviceId } = auth;
    if (!deviceId) throw new RelayError("INVALID_ARGUMENT", "스페이스의 채팅을 실행할 PC를 알 수 없습니다. 봇이 있는 PC의 Relay에서 만들어 주세요.");
    const id = input.id ?? newId("spc");
    return this.db.transaction(async (tx) => {
      await lockUser(tx, userId);
      const known = await spaceOf(tx, userId, id);
      if (known) return this.view(tx, known);
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(chatSpaces).where(eq(chatSpaces.userId, userId)) as [{ n: number }];
      if (n >= MAX_SPACES) throw new RelayError("INVALID_ARGUMENT", `스페이스는 ${MAX_SPACES}개까지 만들 수 있습니다.`);
      this.checkWorkDir(input.workDir, deviceId);
      this.checkImage(input.image);
      await this.checkBots(tx, userId, input.bots);
      const at = new Date();
      await tx.insert(chatSpaces).values({ userId, id, name: input.name, executionDeviceId: deviceId, workDir: input.workDir, workDirName: input.workDir ? input.workDirName : null, image: input.image ?? null, createdAt: at, updatedAt: at });
      await this.place(tx, userId, id, input.bots);
      await bump(tx, userId);
      return this.view(tx, (await spaceOf(tx, userId, id))!);
    });
  }

  async update(userId: string, id: string, patch: ChatSpacePatch): Promise<ChatSpaceResponse> {
    return this.db.transaction(async (tx) => {
      const space = await this.locked(tx, userId, id);
      if (patch.expectedVersion !== undefined && patch.expectedVersion !== space.version) throw spaceStale(space.version);
      if (patch.workDir !== undefined) this.checkWorkDir(patch.workDir, space.executionDeviceId);
      this.checkImage(patch.image);
      if (patch.bots) {
        // 이미 배치한 봇은 지워졌더라도 그대로 둘 수 있다. 새로 넣는 봇만 있는 봇인지 본다.
        const placed = await placedIn(tx, userId, id);
        await this.checkBots(tx, userId, patch.bots.filter((botId) => !placed.includes(botId)));
        await this.place(tx, userId, id, patch.bots);
      }
      await tx.update(chatSpaces).set({
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.workDir === undefined ? {} : { workDir: patch.workDir, workDirName: patch.workDir ? patch.workDirName ?? null : null }),
        ...(patch.image === undefined ? {} : { image: patch.image }),
        version: space.version + 1, updatedAt: new Date(),
      }).where(oneSpace(userId, id));
      await bump(tx, userId);
      return this.view(tx, (await spaceOf(tx, userId, id))!);
    });
  }

  /** 스페이스를 지운다. 안에 있던 채팅은 지우지 않고 미분류로 옮기고, 이 스페이스를 지정한 대화방은 미지정으로 둔다. */
  async remove(userId: string, id: string): Promise<ChatSpaceDeleted> {
    return this.db.transaction(async (tx) => {
      await this.locked(tx, userId, id);
      const moved = await tx.update(chatThreads).set({ spaceId: null, routeVersion: sql`${chatThreads.routeVersion} + 1` }).where(and(eq(chatThreads.userId, userId), eq(chatThreads.spaceId, id))).returning({ id: chatThreads.id, roomId: chatThreads.roomId });
      await tx.update(chatRooms).set({ spaceId: null, version: sql`${chatRooms.version} + 1`, updatedAt: new Date() }).where(and(eq(chatRooms.userId, userId), eq(chatRooms.spaceId, id)));
      await tx.delete(chatSpaces).where(oneSpace(userId, id));
      return { schemaVersion: 1 as const, revision: await bump(tx, userId), deleted: true, moved: moved.filter((row) => !row.roomId).length };
    });
  }

  async image(userId: string, id: string): Promise<ChatSpaceImage> {
    const space = await spaceOf(this.db, userId, id);
    if (!space?.image) throw notFound("스페이스 이미지");
    return { schemaVersion: 1, version: spaceImageVersion(space.image), data: space.image };
  }

  /** 이 스페이스에서 새 채팅을 열 때 고를 수 있는 봇. */
  async targets(userId: string, id: string): Promise<ChatTargetsResponse> {
    const space = await spaceOf(this.db, userId, id);
    if (!space) throw notFound("스페이스");
    return { schemaVersion: 1, routingVersion: CHAT_ROUTING_VERSION, routeVersion: 0, activeEngine: null, choices: [], space: spaceBrief(space), bots: await botTargetsOf(this.db, userId, space, null), activeBotId: null };
  }

  /**
   * 채팅을 스페이스로 옮기거나 스페이스에서 뺀다. 사용자가 Relay 봇과 직접 연 채팅만 옮길 수 있고, 답하는 중에는 옮기지 않는다.
   * 옮기면 작업 자리가 달라지므로 다음 질문은 새 세션에서 시작한다. 채팅의 봇이 그 스페이스에 없으면 함께 배치한다.
   */
  async move(userId: string, threadId: string, input: ChatSpaceMove): Promise<ChatDetailResponse> {
    await this.db.transaction(async (tx) => {
      const space = input.spaceId ? await this.locked(tx, userId, input.spaceId) : null;
      const thread = await lockThread(tx, userId, threadId);
      if ((thread.spaceId ?? null) === (space?.id ?? null)) return;
      if (!switchable(thread) || thread.roomId) throw targetUnsupported("예약·전달로 열린 채팅과 다른 앱의 봇, 대화방의 채팅은 스페이스로 옮길 수 없습니다.");
      const turn = await liveTurn(tx, userId, threadId);
      if (turn) throw turnBusy(turn.id);
      if (space?.workDir && space.executionDeviceId !== thread.executionDeviceId) throw targetUnsupported("다른 PC의 스페이스로는 옮길 수 없습니다. 이 채팅의 봇이 있는 PC의 스페이스를 골라 주세요.");
      if (space && thread.botId) {
        const placed = await placedIn(tx, userId, space.id);
        if (!placed.includes(thread.botId)) {
          await tx.insert(chatSpaceBots).values({ userId, spaceId: space.id, botId: thread.botId, position: placed.length }).onConflictDoNothing();
          await tx.update(chatSpaces).set({ version: space.version + 1, updatedAt: new Date() }).where(oneSpace(userId, space.id));
        }
      }
      await tx.update(chatThreads).set({ spaceId: space?.id ?? null, routeVersion: thread.routeVersion + 1 }).where(oneThread(thread));
      await bump(tx, userId);
    });
    return this.chats.detail(userId, threadId);
  }

  // ── 안에서 쓰는 것 ─────────────────────────────────────────────

  private async view(tx: Db, row: SpaceRow): Promise<ChatSpaceResponse> {
    return { schemaVersion: 1, revision: await revisionOf(tx, row.userId), space: (await spaceViews(tx, row.userId, [row]))[0]! };
  }

  private async locked(tx: Db, userId: string, id: string): Promise<SpaceRow> {
    const [row] = await tx.select().from(chatSpaces).where(oneSpace(userId, id)).for("update").limit(1);
    if (!row) throw notFound("스페이스");
    return row;
  }

  /** 공용 저장소에는 폴더 경로를 두지 않는다. 실행 PC만 풀 수 있는 참조여야 한다(그 PC 자신의 데이터 서비스는 경로를 그대로 둔다). */
  private checkWorkDir(workDir: string | null, deviceId: string) {
    if (!workDir) return;
    if (workDir.startsWith(DEVICE_PATH) ? !isDeviceRef(workDir, deviceId) : !this.config.local) throw new RelayError("INVALID_ARGUMENT", "workDir: 이 스페이스의 PC에서 고른 폴더여야 합니다.");
  }

  /** 실행 PC가 다시 만든 WebP만 둔다. 화면이 보낸 파일을 그대로 두지 않는다. */
  private checkImage(image: string | null | undefined) {
    if (!image) return;
    const bytes = Buffer.from(image, "base64");
    if (bytes.length > MAX_IMAGE_BYTES || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") throw new RelayError("INVALID_ARGUMENT", "image: 이미지를 읽을 수 없습니다. 다른 파일을 골라 주세요.");
  }

  private async checkBots(tx: Db, userId: string, botIds: readonly string[]) {
    if (!botIds.length) return;
    const found = await tx.select({ id: nativeBots.id }).from(nativeBots).where(and(eq(nativeBots.userId, userId), inArray(nativeBots.id, [...botIds]), isNull(nativeBots.deletedAt)));
    if (found.length !== botIds.length) throw new RelayError("NOT_FOUND", "배치할 봇을 찾을 수 없습니다. 봇 목록을 새로 고친 뒤 다시 해 주세요.", 3, 404);
  }

  /** 배치를 준 목록으로 바꾼다(순서도 목록을 따른다). */
  private async place(tx: Db, userId: string, spaceId: string, botIds: readonly string[]) {
    await tx.delete(chatSpaceBots).where(and(eq(chatSpaceBots.userId, userId), eq(chatSpaceBots.spaceId, spaceId)));
    if (botIds.length) await tx.insert(chatSpaceBots).values(botIds.map((botId, position) => ({ userId, spaceId, botId, position })));
  }
}
