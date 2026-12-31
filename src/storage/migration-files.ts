import journal from "@relay/server/drizzle/meta/_journal.json" with { type: "text" };
import m0000 from "@relay/server/drizzle/0000_init.sql" with { type: "text" };
import m0001 from "@relay/server/drizzle/0001_note_images.sql" with { type: "text" };
import m0002 from "@relay/server/drizzle/0002_planner.sql" with { type: "text" };
import m0003 from "@relay/server/drizzle/0003_holiday_years.sql" with { type: "text" };
import m0004 from "@relay/server/drizzle/0004_tasks_provider_google.sql" with { type: "text" };
import m0005 from "@relay/server/drizzle/0005_note_index.sql" with { type: "text" };
import m0006 from "@relay/server/drizzle/0006_blueprints.sql" with { type: "text" };
import m0007 from "@relay/server/drizzle/0007_inbox.sql" with { type: "text" };
import m0008 from "@relay/server/drizzle/0008_note_files.sql" with { type: "text" };
import m0009 from "@relay/server/drizzle/0009_task_plan.sql" with { type: "text" };
import m0010 from "@relay/server/drizzle/0010_chat.sql" with { type: "text" };
import m0011 from "@relay/server/drizzle/0011_runtime.sql" with { type: "text" };
import m0012 from "@relay/server/drizzle/0012_transfer.sql" with { type: "text" };
import m0013 from "@relay/server/drizzle/0013_spaces.sql" with { type: "text" };
import m0014 from "@relay/server/drizzle/0014_notifications.sql" with { type: "text" };
import m0015 from "@relay/server/drizzle/0015_rooms.sql" with { type: "text" };
import m0016 from "@relay/server/drizzle/0016_room_calls.sql" with { type: "text" };
import m0017 from "@relay/server/drizzle/0017_room_rules.sql" with { type: "text" };
import m0018 from "@relay/server/drizzle/0018_space_image.sql" with { type: "text" };

/**
 * 데이터 서비스의 스키마 SQL. relay.exe에는 서버 폴더가 없으므로 글로 묶어 두고, 서비스를 켤 때 풀어 마이그레이터에 넘긴다.
 * server/drizzle에 파일을 더하면 여기에도 더한다(tests/storage-runtime.test.ts가 빠진 것을 잡는다).
 */
export const MIGRATION_FILES: Record<string, string> = {
  "meta/_journal.json": journal as unknown as string,
  "0000_init.sql": m0000,
  "0001_note_images.sql": m0001,
  "0002_planner.sql": m0002,
  "0003_holiday_years.sql": m0003,
  "0004_tasks_provider_google.sql": m0004,
  "0005_note_index.sql": m0005,
  "0006_blueprints.sql": m0006,
  "0007_inbox.sql": m0007,
  "0008_note_files.sql": m0008,
  "0009_task_plan.sql": m0009,
  "0010_chat.sql": m0010,
  "0011_runtime.sql": m0011,
  "0012_transfer.sql": m0012,
  "0013_spaces.sql": m0013,
  "0014_notifications.sql": m0014,
  "0015_rooms.sql": m0015,
  "0016_room_calls.sql": m0016,
  "0017_room_rules.sql": m0017,
  "0018_space_image.sql": m0018,
};
