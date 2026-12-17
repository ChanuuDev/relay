import type { NoteList } from "@relay/core";
import type { Config } from "../config";
import { openDatabase } from "../db/database";
import { RemoteClient } from "../remote/client";
import { NoteStore } from "./notes.store";

/** 저장소의 메모와 폴더를 있는 그대로 읽는다. 원격 모드면 원격 서버에서 받는다. 봇에게 보일 것은 bots/native/materials가 거른다. */
export async function readNotes(config: Config): Promise<NoteList> {
  if (config.mode === "remote") return new RemoteClient(config).json<NoteList>("/api/v1/notes");
  const db = openDatabase(config, true);
  try { return new NoteStore(db).list(); } finally { db.close(); }
}
