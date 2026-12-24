import { expect, test } from "bun:test";
import { GIT_ERRORS, pcGitRequest, type GitAction, type GitCommitDetail, type GitConflict, type GitContent, type GitFile, type GitLog, type GitRun, type GitStatus } from "../packages/core/src/git";

test("다른 PC에 건네는 Git 요청은 정한 것뿐이다", () => {
  for (const path of ["repo", "status", "content", "blob", "log", "commit", "branches", "stashes", "conflict", "runs", "runs/r_1"]) expect(pcGitRequest("GET", `/api/v1/git/${path}`)).toBe(true);
  for (const path of ["repos", "runs", "runs/r_1/cancel"]) expect(pcGitRequest("POST", `/api/v1/git/${path}`)).toBe(true);
  for (const [method, path] of [["GET", "repos"], ["GET", "runs/a/cancel"], ["POST", "status"], ["PUT", "runs"], ["GET", "runs/../x"], ["GET", "statusx"]] as const) expect(pcGitRequest(method, `/api/v1/git/${path}`)).toBe(false);
});

// 다른 PC의 답에서는 이 이름의 글자 값에 `peer:<기기>/`가 붙는다(src/remote/paths.ts). 절대 경로가 아닌 값에 쓰면 여기서 타입 오류가 난다.
type Marked = "paths" | "parent" | "from" | "to" | "home" | "target" | "destination" | "sources" | "done";
type Keys<T> = T extends T ? keyof T : never;
const none: Extract<Keys<GitAction> | keyof (GitRun & GitFile & GitStatus & GitContent & GitConflict & GitLog & GitCommitDetail), Marked>[] = [];
test("경로로 바뀌는 이름을 쓰지 않고, 오류마다 문구가 있다", () => { expect(none).toEqual([]); for (const [code, text] of Object.entries(GIT_ERRORS)) { expect(code).toStartWith("GIT_"); expect(text).toMatch(/\.$/); } });
