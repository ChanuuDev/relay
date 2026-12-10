import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { summaryAdvice, summaryBlocks, summaryLine, summaryText, tidySummary } from "@relay/core";
import { human } from "../src/output/human";
import { width } from "../src/output/terminal";
import { cleanup, cli, root, temporary } from "./helpers";

const SHAPED = "로그인 콜백의 상태 검증을 고쳤고 테스트가 통과했다.\n\n- 변경: src/auth/callback.ts, tests/auth.test.ts\n- 검증: npm test 통과\n  - 데스크톱 브라우저 확인\n- 남은 일: 모바일 브라우저 확인";
// 형식이 생기기 전의 기록: 라벨 문장을 한 줄에 이어 쓴 요약.
const ONE_LINE = "완료(1차 22시): 로그인 콜백과 세션 쿠키를 고치고 화면 문구를 다듬었다. 검증: 단위 테스트 12건 통과, 빌드 12.5초. 배포: 스테이징 반영(백업 app.bak-1.tgz). 남은 일: 모바일 확인.";

describe("summary shape", () => {
  test("stored text keeps its lines and drops what a shell appended", () => {
    expect(tidySummary("첫 줄  \r\n\r\n\r\n\r\n- 항목\t\r\n\r\n")).toBe("첫 줄\n\n- 항목");
    expect(summaryText(`\n${SHAPED}\n`)).toBe(SHAPED);
    expect(() => summaryText(" \n ")).toThrow("summary");
    expect(() => summaryText(42)).toThrow("summary");
    expect(() => summaryText("가".repeat(4001))).toThrow("summary");
  });

  test("paragraphs, labelled items and nested items are read as written", () => {
    expect(summaryBlocks(SHAPED)).toEqual([
      { kind: "paragraph", text: "로그인 콜백의 상태 검증을 고쳤고 테스트가 통과했다." },
      { kind: "list", ordered: false, items: [
        { label: "변경", text: "src/auth/callback.ts, tests/auth.test.ts", depth: 0 },
        { label: "검증", text: "npm test 통과", depth: 0 },
        { label: null, text: "데스크톱 브라우저 확인", depth: 1 },
        { label: "남은 일", text: "모바일 브라우저 확인", depth: 0 },
      ] },
    ]);
    // 표시 없이 라벨로만 줄을 나눈 요약도 목록이고, 번호 목록과 이어 쓴 줄을 구분한다.
    expect(summaryBlocks("목표: 가\n현재: 나")).toEqual([{ kind: "list", ordered: false, items: [
      { label: "목표", text: "가", depth: 0 }, { label: "현재", text: "나", depth: 0 }] }]);
    expect(summaryBlocks("1. 첫째\n   이어 쓴 줄\n2) 둘째")).toEqual([{ kind: "list", ordered: true, items: [
      { label: null, text: "첫째 이어 쓴 줄", depth: 0 }, { label: null, text: "둘째", depth: 0 }] }]);
    // 시각·주소·경로의 쌍점은 라벨이 아니다.
    for (const text of ["- 22:03:26 기동", "- https://example.test/a: 확인", "- C:\\work\\notes 정리"]) {
      expect(summaryBlocks(`머리\n\n${text}`)[1]).toMatchObject({ items: [{ label: null }] });
    }
    expect(summaryBlocks("여러 줄\n요약 그대로")).toEqual([{ kind: "paragraph", text: "여러 줄\n요약 그대로" }]);
  });

  test("an old one-line record is shown as the list its labels describe; plain prose is left alone", () => {
    const [list] = summaryBlocks(ONE_LINE);
    expect(list).toMatchObject({ kind: "list", items: [
      { label: "완료(1차 22시)", text: "로그인 콜백과 세션 쿠키를 고치고 화면 문구를 다듬었다." },
      { label: "검증", text: "단위 테스트 12건 통과, 빌드 12.5초." },
      { label: "배포", text: "스테이징 반영(백업 app.bak-1.tgz)." },
      { label: "남은 일", text: "모바일 확인." }] });
    // 라벨 없는 앞 문장은 문단으로 남고, 라벨 뒤의 문장은 그 항목에 붙는다.
    expect(summaryBlocks(`21:00 재개: ${"앞선 작업을 이어서 진행했다. ".repeat(4)}다음: 화면 검증. 커밋은 하지 않았다.`)).toMatchObject([
      { kind: "paragraph" }, { kind: "list", items: [{ label: "다음", text: "화면 검증. 커밋은 하지 않았다." }] }]);
    const prose = "라벨 없이 길게 이어 쓴 문장이다. ".repeat(8).trim();
    expect(summaryBlocks(prose)).toEqual([{ kind: "paragraph", text: prose }]);
    expect(summaryBlocks("짧은 기록: 그대로. 다음: 그대로.")).toHaveLength(1);
  });

  test("a row shows the whole summary on one line", () => {
    expect(summaryLine(SHAPED)).toBe("로그인 콜백의 상태 검증을 고쳤고 테스트가 통과했다. · 변경: src/auth/callback.ts, tests/auth.test.ts · 검증: npm test 통과 · 데스크톱 브라우저 확인 · 남은 일: 모바일 브라우저 확인");
    expect(summaryLine("첫 기록")).toBe("첫 기록");
  });

  test("advice names the shape only when the summary misses it", () => {
    expect(summaryAdvice(SHAPED)).toEqual([]);
    expect(summaryAdvice("진행")).toEqual([]);
    expect(summaryAdvice(ONE_LINE.repeat(2))[0]).toContain("개조식");
    expect(summaryAdvice("첫 줄\\n\\n- 변경: 가")[0]).toContain("\\n");
    // 경로에 든 \n은 줄바꿈으로 보지 않는다.
    expect(summaryAdvice("src\\notes\\embed.ts 수정")).toEqual([]);
    expect(summaryAdvice(`${"긴 줄\n".repeat(300)}`)[0]).toContain("600자");
  });

  test("terminal detail keeps paragraphs and hangs a wrapped item under its text", () => {
    const at = "2026-01-02T03:04:05.000Z";
    const long = `${SHAPED}\n- 주의: ${"줄이 넘어가는 긴 항목 ".repeat(8).trim()}`;
    const session = { id: "ses", provider: "anthropic", agent: "claude-code", providerSessionId: "p", sessionName: "이름", model: null,
      workingDirectory: "C:/work/project", summary: long, parentSessionId: null, createdAt: at, updatedAt: at, endedAt: null, endReason: null,
      status: null, pinned: false, git: null, compaction: null };
    const lines = human({ session, updates: [{ id: "u", sessionId: "ses", sequence: 1, summary: ONE_LINE, createdAt: at }], updatesPage: { total: 1 } }, 80).split("\n");
    for (const line of lines) expect(width(line)).toBeLessThanOrEqual(80);
    const start = lines.indexOf("최근 작업 요약");
    expect(lines.slice(start + 1, start + 5)).toEqual(["  로그인 콜백의 상태 검증을 고쳤고 테스트가 통과했다.", "",
      "  - 변경: src/auth/callback.ts, tests/auth.test.ts", "  - 검증: npm test 통과"]);
    expect(lines).toContain("    - 데스크톱 브라우저 확인");
    const wrapped = lines.findIndex(line => line.startsWith("  - 주의: "));
    expect(lines[wrapped + 1]).toMatch(/^ {4}\S/);
    // 옛 한 줄 기록도 이력에서 항목으로 나뉜다.
    expect(lines).toContain("      - 검증: 단위 테스트 12건 통과, 빌드 12.5초.");
    // 표의 요약 칸은 한 줄이다.
    expect(human({ items: [session], page: { total: 1, offset: 0 } }, 200)).toContain("통과했다. · 변경: src/auth/callback.ts");
  });
});

describe("summary on the command line", () => {
  let dir: string;
  beforeEach(() => { dir = temporary(); });
  afterEach(() => cleanup(dir));
  const record = ["record", "--provider", "openai", "--agent", "codex", "--session-id", "a", "--cwd", root];

  test("a multi-line argument is stored line for line, tidied", () => {
    expect(cli(dir, [...record, "--summary", `${SHAPED.replace(/\n/g, "\r\n")}\r\n`]).data.session.summary).toBe(SHAPED);
    const updated = cli(dir, ["update", "--session-id", "a", "--summary", SHAPED]);
    expect(updated.stderr).toBe(""); expect(updated.data.advice).toBeUndefined();
    expect(cli(dir, ["show", "a", "--history"]).data.updates.map((u: { summary: string }) => u.summary)).toEqual([SHAPED, SHAPED]);
  });

  test("--summary-file reads a UTF-8 file for record, update and continue; it replaces --summary, never joins it", () => {
    const file = path.join(dir, "summary.txt");
    // Windows PowerShell의 utf8 저장은 BOM을 붙인다.
    writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${SHAPED}\n`)]));
    expect(cli(dir, [...record, "--summary-file", file]).data.session.summary).toBe(SHAPED);
    writeFileSync(file, "두 번째 요약\n\n- 남은 일: 없음\n");
    expect(cli(dir, ["update", "--session-id", "a", "--summary-file", file]).data.session.summary).toBe("두 번째 요약\n\n- 남은 일: 없음");
    expect(cli(dir, ["continue", "a", "--provider", "anthropic", "--agent", "claude-code", "--session-id", "b", "--summary-file", file]).data.session.summary)
      .toBe("두 번째 요약\n\n- 남은 일: 없음");
    for (const args of [["--summary", "가", "--summary-file", file], [], ["--summary-file", path.join(dir, "missing.txt")]]) {
      const failed = cli(dir, ["update", "--session-id", "a", ...args]);
      expect(failed.code).toBe(2); expect(failed.stdout).toBe(""); expect(failed.data.error.code).toBe("INVALID_ARGUMENT");
    }
    // 다른 코드 페이지로 저장한 파일은 깨진 글자로 저장하지 않고 거절한다.
    writeFileSync(file, Buffer.from([0xbf, 0xe4, 0xbe, 0xe0]));
    const encoded = cli(dir, ["update", "--session-id", "a", "--summary-file", file]);
    expect(encoded.code).toBe(2); expect(encoded.data.error.message).toContain("UTF-8");
    expect(cli(dir, ["show", "a", "--history"]).data.updates).toHaveLength(2);
  });

  test("standard input and the note on a one-line summary", () => {
    cli(dir, [...record, "--summary", "첫 기록"]);
    const piped = Bun.spawnSync([process.execPath, path.join(root, "src/index.ts"), "update", "--session-id", "a", "--summary-file", "-", "--data-dir", dir, "--json"],
      { cwd: root, env: { ...process.env, RELAY_DATA_DIR: dir }, stdin: Buffer.from(`${SHAPED}\n`), stdout: "pipe", stderr: "pipe" });
    expect(piped.exitCode).toBe(0); expect(JSON.parse(piped.stdout.toString()).session.summary).toBe(SHAPED);
    // 한 줄로 길게 쓴 요약은 저장하되, JSON에는 advice로, 사람에게는 stderr의 참고 줄로 꼴을 알린다.
    const flat = cli(dir, ["update", "--session-id", "a", "--summary", ONE_LINE.repeat(2)]);
    expect(flat.code).toBe(0); expect(flat.stderr).toBe(""); expect(flat.data.session.summary).toBe(ONE_LINE.repeat(2));
    expect(flat.data.advice).toHaveLength(1); expect(flat.data.advice[0]).toContain("--summary-file");
    const plain = Bun.spawnSync([process.execPath, path.join(root, "src/index.ts"), "update", "--session-id", "a", "--summary", ONE_LINE.repeat(2), "--data-dir", dir],
      { cwd: root, env: { ...process.env, RELAY_DATA_DIR: dir }, stdout: "pipe", stderr: "pipe" });
    expect(plain.exitCode).toBe(0); expect(plain.stderr.toString()).toMatch(/^참고: 요약이 한 줄 \d+자입니다/);
    expect(plain.stdout.toString()).toContain("- 검증: 단위 테스트 12건 통과");
  });
});
