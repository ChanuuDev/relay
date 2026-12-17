import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { processInfo, startedAt } from "../process-info";

/*
 * 무거운 개발 작업은 이 PC에서 한 번에 하나만 돈다. 여러 세션이 같은 자리를 보도록 사용자 앱 자료 폴더에 차례표를 둔다.
 * 기다리는 작업 가운데 가장 가벼운 것, 같으면 먼저 온 것이 다음 차례다. 죽은 프로세스의 표는 다음에 보는 쪽이 치운다.
 */
export interface Turn { id: string; pid: number; startedAt: number; label: string; weight: number; since: number; running: number }
/** 부하 때문에 멈춘 기록. 같은 작업을 되풀이하지 않게 본다. */
export interface Strike { label: string; count: number; at: number; reason: string }

/** 차례표의 자리. 실행기는 갓 받은 소스의 첫 빌드도 감싸므로, 빌드해야 생기는 @relay/core를 부르는 모듈(environment 등)을 쓰지 않는다. */
export const loadRoot = (local = process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local")) => process.env.RELAY_DEV_ROOT?.trim() || path.join(local, "RelayDev");
const DAY = 86_400_000;
const alive = (turn: Turn) => {
  if (process.platform !== "win32") { try { process.kill(turn.pid, 0); return true; } catch { return false; } }
  const found = processInfo(turn.pid);
  return !!found && Math.abs(found.startedAt - turn.startedAt) < 3000;
};

export class Queue {
  private open: Database | undefined;
  constructor(readonly root = loadRoot()) {}
  private get db(): Database {
    if (this.open) return this.open;
    mkdirSync(this.root, { recursive: true });
    const db = new Database(path.join(this.root, "queue.db"), { create: true, strict: true });
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec(`CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, pid INTEGER NOT NULL, startedAt INTEGER NOT NULL, label TEXT NOT NULL, weight INTEGER NOT NULL, since INTEGER NOT NULL, running INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS strikes (label TEXT PRIMARY KEY, count INTEGER NOT NULL, at INTEGER NOT NULL, reason TEXT NOT NULL);`);
    return (this.open = db);
  }
  /** 도는 작업이 먼저, 그다음은 차례대로. 죽은 프로세스의 표는 뺀다. */
  list(): Turn[] {
    if (!this.open && !existsSync(path.join(this.root, "queue.db"))) return [];
    return this.db.query<Turn, []>("SELECT * FROM turns ORDER BY running DESC, weight, since, id").all().filter(alive);
  }
  /** 내 차례이고 빈자리면 잡는다. 아니면 앞에 있는 작업을 돌려준다. */
  private claim(id: string): Turn | null {
    return this.db.transaction(() => {
      const turns = this.db.query<Turn, []>("SELECT * FROM turns ORDER BY running DESC, weight, since, id").all();
      for (const turn of turns) if (!alive(turn)) this.db.query("DELETE FROM turns WHERE id = ?").run(turn.id);
      const first = turns.find(alive);
      if (first && first.id !== id) return first;
      this.db.query("UPDATE turns SET running = 1 WHERE id = ?").run(id);
      return null;
    }).immediate();
  }
  /** 차례를 기다려 자리를 잡는다. ready가 까닭을 돌려주면 시작하지 않고 기다린다. 자리를 돌려놓는 함수를 준다. */
  async take(label: string, weight: number, options: { ready?: () => string | null; waitMs?: number; say?: (reason: string) => void; pollMs?: number } = {}): Promise<() => void> {
    const id = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`, until = Date.now() + (options.waitMs ?? 30 * 60_000);
    this.db.query("INSERT INTO turns (id, pid, startedAt, label, weight, since) VALUES (?, ?, ?, ?, ?, ?)").run(id, process.pid, startedAt, label, weight, Date.now());
    const leave = () => { process.off("exit", leave); try { this.db.query("DELETE FROM turns WHERE id = ?").run(id); } catch { /* 남은 표는 다음에 보는 쪽이 치운다 */ } };
    process.on("exit", leave);
    let told = "";
    try {
      for (;;) {
        let reason = options.ready?.() ?? null;
        if (!reason) {
          const ahead = this.claim(id);
          if (!ahead) return leave;
          reason = ahead.running ? `다른 개발 작업이 도는 중입니다: ${ahead.label}` : `먼저 할 작업이 있습니다: ${ahead.label}`;
        }
        if (reason !== told) { told = reason; options.say?.(reason); }
        if (Date.now() > until) throw new Error(`개발 작업을 시작하지 못했습니다. ${told}`);
        await Bun.sleep(options.pollMs ?? 500);
      }
    } catch (error) { leave(); throw error; }
  }

  /** 부하 때문에 멈춘 작업들. 하루가 지난 기록은 잊는다. */
  stopped(): Strike[] {
    if (!this.open && !existsSync(path.join(this.root, "queue.db"))) return [];
    return this.db.query<Strike, [number]>("SELECT * FROM strikes WHERE at > ? ORDER BY at DESC").all(Date.now() - DAY);
  }
  strike(label: string, reason: string): number {
    const count = (this.stopped().find((item) => item.label === label)?.count ?? 0) + 1;
    this.db.query("INSERT INTO strikes (label, count, at, reason) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(label) DO UPDATE SET count = ?2, at = ?3, reason = ?4").run(label, count, Date.now(), reason);
    return count;
  }
  forgive(label: string) { this.db.query("DELETE FROM strikes WHERE label = ?").run(label); }
  close() { this.open?.close(); this.open = undefined; }
}
