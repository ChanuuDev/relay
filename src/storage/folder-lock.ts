import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { localDirectory } from "./profile";

/** 살아 있음을 이만큼 적지 않은 자리는 주인이 사라진 것으로 본다. */
const STALE_MS = 60_000;

/** 한 데이터 폴더에서 한 프로세스만 하는 일의 자리. 잡은 쪽은 `STALE_MS`보다 자주 `keep`을 불러야 한다. 꺼진 프로세스가 남긴 자리는 다시 잡는다. */
export class FolderLock {
  private readonly directory: string;
  private readonly file: string;
  private readonly token = `${process.pid}:${randomUUID()}`;
  constructor(dataDirectory: string, name: string) { this.directory = path.join(localDirectory(dataDirectory), name); this.file = path.join(this.directory, "owner"); }

  private owner(): string | null { try { return readFileSync(this.file, "utf8"); } catch { return null; } }
  private held(): boolean {
    const pid = Number(this.owner()?.split(":")[0]);
    try { if (Date.now() - statSync(this.file).mtimeMs > STALE_MS) return false; } catch { return false; }
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
  }
  take(): boolean {
    mkdirSync(path.dirname(this.directory), { recursive: true, mode: 0o700 });
    for (let turn = 0; turn < 2; turn += 1) {
      try { mkdirSync(this.directory); writeFileSync(this.file, this.token, { mode: 0o600 }); return true; } catch { if (this.held()) return false; }
      rmSync(this.directory, { recursive: true, force: true });
    }
    return false;
  }
  /** 아직 내 것이면 살아 있음을 적는다. */
  keep(): boolean {
    if (this.owner() !== this.token) return false;
    try { utimesSync(this.file, new Date(), new Date()); } catch { /* 다음에 다시 적는다 */ }
    return true;
  }
  release() { if (this.owner() === this.token) rmSync(this.directory, { recursive: true, force: true }); }
}
