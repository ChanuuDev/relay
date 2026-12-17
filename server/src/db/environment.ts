import { RelayError, type RelayEnvironment } from "@relay/core";

/*
 * 이 DB가 시험 환경의 것인지를 DB 자신에 적어 둔다(COMMENT ON DATABASE). 덤프에는 실리지 않으므로, 운영 자료를 시험 DB에 부어도 표식이 남고
 * 시험 DB의 덤프가 다른 곳에 표식을 옮기지도 않는다. 스키마를 바꾸기 전에 부른다: 시험 서버가 운영 DB로 부팅하면 마이그레이션 전에 멈춘다.
 */
const MARK = /^relay-environment:staging(?::([A-Za-z0-9][A-Za-z0-9._-]{2,79}))?$/;
const refuse = (message: string): never => { throw new RelayError("ENVIRONMENT_MISMATCH", message, 2, 409); };

/** DB 연결에서 쓰는 만큼. node-postgres와 PGlite가 같은 모양이다. */
export interface MarkClient { query(text: string): Promise<{ rows: Record<string, unknown>[] }> }

export async function claim(client: MarkClient, environment: RelayEnvironment, id?: string): Promise<void> {
  const [row] = (await client.query("SELECT shobj_description(oid, 'pg_database') AS note, quote_ident(current_database()) AS name FROM pg_database WHERE datname = current_database()")).rows;
  const mark = MARK.exec(String(row?.note ?? ""));
  if (environment !== "staging") {
    if (mark) refuse("시험 환경의 DB입니다. 스키마를 바꾸거나 자료를 읽지 않았습니다.");
    return;
  }
  if (mark) { if (id && mark[1] && mark[1] !== id) refuse("다른 시험 환경의 DB입니다. 연결하지 않았습니다."); return; }
  // 표식은 빈 DB에만 처음 붙인다. 표식 없이 자료가 든 DB는 운영 DB일 수 있다.
  const tables = (await client.query("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%' LIMIT 1")).rows;
  if (tables.length) refuse("시험 표식이 없는 DB에 이미 자료가 있습니다. 운영 DB일 수 있어 연결하지 않았습니다.");
  await client.query(`COMMENT ON DATABASE ${String(row!.name)} IS 'relay-environment:staging${id ? `:${id}` : ""}'`);
}

/** 스키마를 올리기 전에 부른다. 표식을 붙일 수 있는(DB를 가진) 계정으로 부른다. */
export async function claimDatabase(databaseUrl: string, environment: RelayEnvironment, id?: string): Promise<void> {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 8_000 });
  await client.connect();
  try { await claim(client, environment, id); } finally { await client.end(); }
}
