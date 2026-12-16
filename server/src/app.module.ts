import { Module, type DynamicModule, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { ScheduleModule } from "@nestjs/schedule";
import { CONFIG } from "./app.tokens.js";
import { AuthController } from "./auth/auth.controller.js";
import { AuthService } from "./auth/auth.service.js";
import { CalculatorController } from "./calculator/calculator.controller.js";
import { CalculatorService } from "./calculator/calculator.service.js";
import { ChatController } from "./chat/chat.controller.js";
import { ChatService } from "./chat/chat.service.js";
import { ChatSignals } from "./chat/chat.signals.js";
import { ExecutionController } from "./chat/execution.controller.js";
import { ExecutionService } from "./chat/execution.service.js";
import { SpaceController } from "./chat/space.controller.js";
import { SpaceService } from "./chat/space.service.js";
import { RoomController } from "./chat/room.controller.js";
import { RoomService } from "./chat/room.service.js";
import { AuthGuard } from "./common/auth.guard.js";
import { IdempotencyInterceptor } from "./common/idempotency.interceptor.js";
import { RelayErrorFilter } from "./common/relay-error.filter.js";
import { requestLog } from "./common/request-log.js";
import type { ServerConfig } from "./config.js";
import { DatabaseModule, type Db } from "./db/database.js";
import { DevicesController } from "./devices/devices.controller.js";
import { DevicesService } from "./devices/devices.service.js";
import { FilesController } from "./files/files.controller.js";
import { FilesService } from "./files/files.service.js";
import { HealthController } from "./health/health.controller.js";
import { ImportController } from "./import/import.controller.js";
import { ImportService } from "./import/import.service.js";
import { StorageImportController } from "./import/storage-import.controller.js";
import { StorageImportService } from "./import/storage-import.service.js";
import { MaintenanceService } from "./maintenance/maintenance.service.js";
import { NotifyController } from "./notify/notify.controller.js";
import { NotifyService } from "./notify/notify.service.js";
import { NotesController } from "./notes/notes.controller.js";
import { NotesService } from "./notes/notes.service.js";
import { NotesIndexController } from "./notes/index.controller.js";
import { NotesIndexService } from "./notes/index.service.js";
import { AgentController } from "./pcs/agent.controller.js";
import { PcBroker } from "./pcs/pc-broker.service.js";
import { PcsController } from "./pcs/pcs.controller.js";
import { ActivityController, BoardController, EventsController, TasksController } from "./planner/planner.controller.js";
import { HolidaysController } from "./holidays/holidays.controller.js";
import { HolidaysService } from "./holidays/holidays.service.js";
import { PlannerService } from "./planner/planner.service.js";
import { StorageController } from "./storage/storage.controller.js";
import { StorageService } from "./storage/storage.service.js";
import { SessionsController } from "./sessions/sessions.controller.js";
import { SessionsService } from "./sessions/sessions.service.js";
import { BlueprintsController, BotsController, DeliveriesController, InboxController } from "./blueprints/blueprints.controller.js";
import { BlueprintsService } from "./blueprints/blueprints.service.js";

@Module({})
export class AppModule implements NestModule {
  static forRoot(db: Db, config: ServerConfig, options: { schedule?: boolean; log?: boolean } = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [DatabaseModule.forRoot(db), ...(options.schedule === false ? [] : [ScheduleModule.forRoot()])],
      controllers: [HealthController, AuthController, DevicesController, SessionsController, NotesIndexController, NotesController, CalculatorController, ImportController, StorageController, StorageImportController, SpaceController, RoomController, ChatController, ExecutionController, NotifyController,
        // 이 PC의 데이터 서비스에는 다른 PC가 붙지 않고 서버 파일도 없다.
        ...(config.local ? [] : [FilesController, PcsController, AgentController]),
        TasksController, BoardController, EventsController, HolidaysController, ActivityController, BlueprintsController, BotsController, DeliveriesController, InboxController],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: "RELAY_LOG", useValue: options.log !== false },
        AuthService, StorageService, ChatSignals, ChatService, SpaceService, RoomService, ExecutionService, NotifyService, DevicesService, SessionsService, NotesService, NotesIndexService, CalculatorService, FilesService, ImportService, StorageImportService, MaintenanceService, PcBroker, PlannerService, HolidaysService, BlueprintsService,
        { provide: APP_FILTER, useClass: RelayErrorFilter },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
      ],
    };
  }

  constructor() {}

  configure(consumer: MiddlewareConsumer) {
    consumer.apply(requestLog).forRoutes("*path");
  }
}
