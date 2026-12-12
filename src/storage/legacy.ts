import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import type { Config } from "../config";

/** 옮기기 전의 저장소(relay.db)에 남은 기록. 파일을 만들거나 스키마를 올리지 않도록 읽기 전용으로만 연다. */
export const GENERAL_TABLES = ["sessions", "notes", "tasks", "calendar_events", "blueprints", "calculations", "inbox_messages"] as const;
export const CHAT_TABLES = ["chat_threads", "native_bots"] as const;

export function legacyHasData(config: Pick<Config, "databasePath">, scope: "all" | "chat" = "all"): { table: string; count: number }[] {
  if (!existsSync(config.databasePath)) return [];
  const db = new Database(config.databasePath, { readonly: true });
  try {
    const known = new Set((db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name));
    return [...(scope === "all" ? GENERAL_TABLES : []), ...CHAT_TABLES].filter((table) => known.has(table))
      .map((table) => ({ table, count: (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n })).filter((row) => row.count > 0);
  } finally { db.close(); }
}
