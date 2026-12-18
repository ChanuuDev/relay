// 운영 관리 영역에서만 사용. 입력은 검증한 백업 파일, 출력은 정제하고 인증 암호화한 사본이다.
import { randomUUID } from "node:crypto";
import { openSync, closeSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { checkDate, checkSchema, sanitize, seal, tables, type Rows } from "../../src/stage/snapshot";

const [backup, output, takenAt, owner] = process.argv.slice(2);
const key = process.env.RELAY_SNAPSHOT_KEY ?? "";
if (!backup || !output || !takenAt || !owner || !/^usr_[a-f0-9-]{36}$/i.test(owner) || !/^[0-9a-f]{64}$/i.test(key))
  throw Error("사용법: snapshot.ts <검증한 pg_dump 파일> <출력> <기준 시각 ISO> <사용자 ID> (RELAY_SNAPSHOT_KEY 필요)");
checkDate(takenAt);
const name = "relay-snapshot-" + randomUUID();
async function docker(args: string[], input?: Blob | string) {
  const child = Bun.spawn(["docker", ...args], { stdin: typeof input === "string" ? Buffer.from(input) : input ?? "ignore", stderr: "ignore", stdout: "pipe" });
  const text = await new Response(child.stdout).text();
  if (await child.exited) throw Error("격리 DB 또는 백업 확인 실패");
  return text.trim();
}
const inside = ["exec", "-i", name];
const query = async (sql: string) => JSON.parse(await docker([...inside, "psql", "-XAtq", "-U", "postgres", "-v", "ON_ERROR_STOP=1"], sql));
const lock = backup + ".stage-lock";
const fd = openSync(lock, "wx", 0o600);
try {
  if (!statSync(backup).isFile()) throw Error("백업 파일이 필요합니다.");
  await docker(["run", "--rm", "-d", "--pull=never", "--network=none", "--memory=1g", "--cpus=1", "--log-driver=none",
    "--name", name, "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "postgres:16-alpine"]);
  for (let i = 0; i < 60; i++) {
    try { await docker([...inside, "pg_isready", "-U", "postgres", "-h", "127.0.0.1"]); break; }
    catch { await Bun.sleep(500); }
  }
  await docker([...inside, "pg_restore", "--exit-on-error", "--no-owner", "--no-acl", "-U", "postgres", "-d", "postgres"], Bun.file(backup));
  checkSchema(await query(`SELECT json_object_agg(table_name,fields) FROM
    (SELECT table_name,string_agg(column_name,' ' ORDER BY ordinal_position) fields FROM information_schema.columns
    WHERE table_schema='public' GROUP BY table_name) t;`));
  if (!await query(`SELECT to_json(EXISTS (SELECT FROM users WHERE id='${owner}'));`)) throw Error("대상 사용자가 없습니다.");
  const rows = {} as Rows;
  for (const table of tables) {
    const where = table === "session_updates" ? "session_id IN (SELECT id FROM sessions WHERE user_id='" + owner + "')" : "user_id='" + owner + "'";
    rows[table] = await query(`SELECT coalesce(json_agg(t),'[]') FROM public."${table}" t WHERE ${where};`);
  }
  const item = sanitize(rows, takenAt, Buffer.from(await Bun.file(new URL("../../src/web/public/icons/stage/app-192.png", import.meta.url)).arrayBuffer()));
  writeFileSync(output, seal(item, key), { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ snapshot: item.id, takenAt, report: item.report }));
} finally {
  await docker(["rm", "-f", name]).catch(() => {});
  closeSync(fd);
  unlinkSync(lock);
}
