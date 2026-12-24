import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "bun:test";
import { git, gitError, gitText } from "../src/vcs/git";

/* git 시험의 공용 도구: 임시 폴더에 만든 저장소. 파일마다 afterAll(cleanUp)을 부른다. */

const made: string[] = [];
/** git을 여러 번 띄우므로 바쁜 PC에서는 오래 걸린다. */
export const SLOW = 90_000;
export const cleanUp = () => { for (const dir of made) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 임시 폴더가 남을 뿐이다 */ } } };
export const folder = () => { const dir = mkdtempSync(path.join(tmpdir(), "relay-cmd-")); made.push(dir); return dir; };
export async function fresh(crlf = false) {
  const dir = folder(), g = (...args: string[]) => gitText(dir, args), fail = async (...args: string[]) => { const reply = await git(dir, args); expect(reply.code).not.toBe(0); return gitError(reply).code; };
  const put = (file: string, text: string) => writeFileSync(path.join(dir, file), text), commit = async (message: string, files: Record<string, string>) => { for (const [file, text] of Object.entries(files)) put(file, text); await g("add", "-A"); await g("commit", "-qm", message); return (await g("rev-parse", "HEAD")).trim(); };
  await g("init", "-q", "-b", "main"); await g("config", "user.name", "Relay"); await g("config", "user.email", "relay@example.com"); await g("config", "core.autocrlf", String(crlf)); await g("config", "commit.gpgsign", "false");
  return { dir, g, fail, put, commit, at: (file: string) => path.join(dir, file), read: (file: string) => readFileSync(path.join(dir, file), "utf8") };
}
