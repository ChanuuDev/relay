import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { CONFIG } from "../app.tokens.js";
import { expireChats } from "../chat/chat-retention.js";
import type { ServerConfig } from "../config.js";
import { IdempotencyInterceptor } from "../common/idempotency.interceptor.js";
import { DB, type Db } from "../db/database.js";
import { FilesService } from "../files/files.service.js";
import { StorageImportService } from "../import/storage-import.service.js";
import { NotesService } from "../notes/notes.service.js";
import { NotifyService } from "../notify/notify.service.js";
import { SessionsService } from "../sessions/sessions.service.js";

/** 매일 새벽: 보관 기간이 지난 세션, 하루 지난 멱등 키, 30일 지난 휴지통, 30일 넘게 어느 메모도 쓰지 않은 그림, 끝내지 않고 둔 저장소 옮기기를 비운다. 기동 때도 한 번 돈다. */
@Injectable()
export class MaintenanceService implements OnModuleInit {
  private readonly logger = new Logger("maintenance");
  constructor(@Inject(DB) private readonly db: Db, private readonly sessions: SessionsService, private readonly files: FilesService,
    private readonly notes: NotesService, private readonly transfers: StorageImportService, private readonly notify: NotifyService,
    @Inject(CONFIG) private readonly config: ServerConfig) {}

  onModuleInit() { void this.run("startup"); }

  @Cron("0 30 3 * * *", { timeZone: "Asia/Seoul" })
  async nightly() {
    await this.run("nightly");
    // 배포·복원 직후 기동 때는 대화를 지우지 않는다. 원격 서버의 야간 작업에서만 정리한다.
    if (this.config.local) return;
    try {
      const { threads, rooms } = await expireChats(this.db);
      this.logger.log(`nightly: 90일 지난 채팅 ${threads}건, 대화방 ${rooms}개 정리`);
    } catch (error) {
      this.logger.warn(`nightly: 채팅 정리 실패: ${(error as Error).message}`);
    }
  }

  async run(reason: string) {
    try {
      const sessions = await this.sessions.expireAll();
      await IdempotencyInterceptor.purge(this.db);
      const trash = await this.files.purgeTrash();
      const images = await this.notes.pruneImages();
      await this.transfers.purge();
      await this.notify.purge();
      this.logger.log(`${reason}: 보관 기간 지난 세션 ${sessions}건, 휴지통 ${trash}묶음, 쓰지 않는 메모 그림 ${images}장 정리`);
    } catch (error) {
      this.logger.warn(`${reason}: 유지 작업 실패: ${(error as Error).message}`);
    }
  }
}
