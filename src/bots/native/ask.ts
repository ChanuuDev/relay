import { tmpdir } from "node:os";

/** 실행 파일과, 그 앞에 끼울 인자(스크립트 실행기로 돌릴 때의 스크립트 경로). */
export type EngineCli = { path: string | null; prefix?: string[]; reason?: string };

/** CLI를 잠깐 띄워 출력을 읽는다. until이 값을 돌려주면 거기서 멈춘다. */
export async function ask<T>(cli: EngineCli, args: string[], options: { input?: string; waitMs: number; cwd?: string; env?: Record<string, string>; until: (line: string) => T | null }): Promise<T | null> {
  const child = Bun.spawn([cli.path!, ...(cli.prefix ?? []), ...args], {
    stdin: options.input === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true, cwd: options.cwd ?? tmpdir(),
    // 봇이 아니라 목록을 묻는 실행이다. 훅이 세션으로 기록하지 않게 한다.
    env: { ...process.env, ...options.env, RELAY_BOT_ID: "catalog", RELAY_SKIP_HOOK_INSTALL: "1" },
  });
  const timer = setTimeout(() => { try { child.kill(); } catch { /* 이미 끝났다 */ } }, options.waitMs);
  try {
    if (options.input !== undefined) { const stdin = child.stdin as unknown as { write: (text: string) => void; flush: () => void }; stdin.write(options.input); stdin.flush(); }
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const value = options.until(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (value !== null) return value;
      }
    }
    return buffer ? options.until(buffer) : null;
  } catch { return null; } finally {
    clearTimeout(timer);
    try { child.kill(); } catch { /* 이미 끝났다 */ }
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export const jsonLine = (line: string): Record<string, unknown> | null => {
  try { const parsed: unknown = JSON.parse(line); return isRecord(parsed) ? parsed : null; } catch { return null; }
};

/** Claude Code에게 말을 걸지 않고 물어보기만 하는 실행의 인자. 훅과 MCP 서버를 켜지 않는다. */
export const CLAUDE_ASK = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--settings", '{"disableAllHooks":true}'];
