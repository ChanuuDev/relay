import { beforeEach, expect, mock, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { GitContent, GitFile, GitStatus } from "@relay/core";
import { useFeedback } from "../src/web/lib/feedback";
import { ALL_PICKED, toggleChange, type Change } from "../src/web/lib/git-picks";

/* 커밋에 넣으려고 고른 것. 고르지 않은 것이 커밋되거나, 고른 줄이 다른 줄로 바뀌지 않아야 한다. */

// 불러올 때 브라우저의 창을 읽는 두 모듈은 여기서 쓰지 않으므로 비워 둔다.
mock.module("../src/web/lib/app-intent", () => ({ onIntent: () => {} }));
mock.module("../src/web/lib/queries", () => ({ ConnectionError: class extends Error {} }));
const { contentQuery, WORK } = await import("../src/web/lib/git"), { checkLines, committed, fileState, filesState, fillMessage, forget, pickFiles, pickLines, picksOf, setAmend, tidy, useGitWork, workOf, writeMessage } = await import("../src/web/lib/git-work");

const R = "C:\\sample", A = "a".repeat(40), B = "b".repeat(40);
const file = (name: string, change: GitFile["change"] = "modified", stamp = "1-1"): GitFile => ({ file: name, change, stamp });
const status = (files: GitFile[], head: string | null = A, total = files.length): GitStatus => ({ repo: { path: R, name: "sample", branch: "main", head, state: null }, upstream: null, files, total, stashes: 0, bots: [], took: 1 });
/** 두 곳이 바뀐 파일: 둘째 줄을 고치고 다섯째 줄을 새로 넣었다. */
const changes: Change[] = [{ startLine1: 1, endLine1: 2, startLine2: 1, endLine2: 2 }, { startLine1: 4, endLine1: 4, startLine2: 4, endLine2: 5 }];
const part = (index = 1) => toggleChange(changes, ALL_PICKED, index), seen = { head: A, stamp: "1-1", digest: "d1" };
beforeEach(() => { useGitWork.setState({ repos: {} }); useFeedback.setState({ toast: null }); });

test("바뀐 파일은 처음부터 들어가고, 새 파일은 고른 것만 들어간다", () => {
  const files = [file("a"), file("b", "deleted"), { ...file("새 이름", "renamed"), oldFile: "옛 이름" }, file("새것", "untracked"), file("충돌", "conflict"), { ...file("안쪽", "untracked"), special: "repo" as const }];
  expect(files.map((item) => fileState(workOf(R), item))).toEqual(["on", "on", "on", "off", null, null]);
  expect([filesState(workOf(R), files), filesState(workOf(R), files.slice(0, 3)), filesState(workOf(R), files.slice(4))]).toEqual(["mixed", "on", null]);
  expect(picksOf(workOf(R), files)).toEqual([{ file: "a", stamp: "1-1" }, { file: "b", stamp: "1-1" }, { file: "새 이름", oldFile: "옛 이름", stamp: "1-1" }]);
  // 한꺼번에 넣고 빼도 고를 수 없는 것은 그대로다. 경로는 글자의 크기와 나누는 표시가 달라도 같은 저장소다.
  pickFiles("c:/Sample/", files, true); expect(picksOf(workOf(R), files).map((pick) => pick.file)).toEqual(["a", "b", "새 이름", "새것"]);
  pickFiles(R, files, false); expect(picksOf(workOf(R), files)).toEqual([]);
  // 되돌린 파일이 다시 바뀌면 처음 보는 변경이다.
  forget(R, files); expect(files.map((item) => fileState(workOf(R), item))).toEqual(["on", "on", "on", "off", null, null]);
});

test("일부 줄만 고르면 그 줄과 그때의 글을 함께 보내고, 모두 넣거나 모두 빼면 파일 전체로 다룬다", () => {
  const a = file("a"), later = { ...a, stamp: "2-2" };
  pickLines(R, a, seen, changes, part());
  expect(fileState(workOf(R), a)).toBe("mixed");
  // 그 사이 파일이 바뀌었어도 고를 때의 글로 보내, 서버가 견주어 거절하게 한다.
  expect(picksOf(workOf(R), [later])).toEqual([{ file: "a", stamp: "1-1", lines: { digest: "d1", ranges: [{ from: 1, fromCount: 1, to: 1, toCount: 1 }] } }]);
  pickLines(R, a, seen, changes, toggleChange(changes, part(0), 1));
  expect([fileState(workOf(R), a), workOf(R).lines, picksOf(workOf(R), [a])]).toEqual(["off", {}, []]);
  pickLines(R, a, seen, changes, ALL_PICKED);
  expect(picksOf(workOf(R), [later])).toEqual([{ file: "a", stamp: "2-2" }]);
  // 상자에서 파일 전체를 넣으면 줄 고르기는 풀린다.
  pickLines(R, a, seen, changes, part()); pickFiles(R, [a], true); expect([fileState(workOf(R), a), workOf(R).lines]).toEqual(["on", {}]);
});

test("커밋한 뒤에는 넣은 것을 잊고, 일부러 뺀 줄이 남은 파일은 뺀 채로 둔다", () => {
  const files = [file("a"), file("b"), file("c")];
  pickLines(R, files[0]!, seen, changes, part()); pickFiles(R, [files[2]!], false); writeMessage(R, "첫 글"); setAmend(R, A);
  committed(R, "첫 글", picksOf(workOf(R), files));
  expect({ ...workOf(R), states: files.map((item) => fileState(workOf(R), item)) }).toMatchObject({ message: "", amend: null, lines: {}, states: ["off", "on", "off"] });
  // 커밋하는 동안 다음 글을 쓰기 시작했으면 지우지 않는다.
  writeMessage(R, "다음 글"); committed(R, "첫 글", []); expect(workOf(R).message).toBe("다음 글");
});

test("커밋하고 목록을 새로 읽기 전에 켠 앞 커밋 고치기는 방금 만든 커밋을 고친다. 다 읽고 나면 목록의 커밋을 따른다", async () => {
  const settle = (next: GitStatus) => { const found = tidy(workOf(R), next); if (found) useGitWork.getState().edit(R, () => found); }, now = () => { const { made, amend, dropped } = workOf(R); return [made, amend, dropped]; };
  const C = "c".repeat(40), reading = Promise.withResolvers<void>();
  settle(status([file("a")])); committed(R, "", [], B, reading.promise);
  expect(now()).toEqual([B, null, false]);
  setAmend(R, workOf(R).made); settle(status([file("a")])); expect(now()).toEqual([B, B, false]);
  settle(status([], B)); expect(now()).toEqual([null, B, false]);
  // 새 목록이 다른 커밋을 가리키면 그 사이 다른 데서 바꾼 것이다.
  committed(R, "", [], C, new Promise(() => {})); setAmend(R, C); settle(status([], A)); expect(now()).toEqual([null, null, true]);
  // 커밋하자마자 앞의 커밋에 있는 브랜치로 옮겼으면 목록의 커밋은 그대로다. 다 읽은 뒤에도 옛 커밋을 붙들면 다음 커밋이 계속 거절된다.
  committed(R, "", [], B, reading.promise); settle(status([], A)); expect(now()[0]).toBe(B);
  reading.resolve(); await Bun.sleep(5); expect(now()[0]).toBeNull();
});

test("커밋이 바뀌면 사라진 파일을 잊고, 앞 커밋 고치기를 끈다", () => {
  const files = [file("a"), file("b"), file("새것", "untracked")];
  pickFiles(R, [files[1]!], false); pickFiles(R, [files[2]!], true); setAmend(R, A);
  const settle = (next: GitStatus) => { const found = tidy(workOf(R), next); if (found) useGitWork.getState().edit(R, () => found); return found !== null; };
  expect([settle(status(files)), settle(status(files)), settle(status([files[0]!]))]).toEqual([true, false, false]);
  // 커밋이 그대로면 잠깐 사라졌다 돌아온 파일도 고른 대로다.
  expect([workOf(R).off, workOf(R).on, workOf(R).amend]).toEqual([new Set(["b"]), new Set(["새것"]), A]);
  // 목록이 잘렸으면 없어진 것인지 알 수 없어 그대로 둔다.
  settle(status([files[0]!], B, 9_000)); expect([workOf(R).off.size, workOf(R).amend]).toEqual([1, null]);
  // 새 파일을 넣은 채로 다른 곳에서 커밋했으면 이제 새 파일이 아니다.
  settle(status([files[0]!, file("새것")], A)); expect([workOf(R).off, workOf(R).on]).toEqual([new Set(), new Set()]);
});

test("앞 커밋 고치기가 꺼지면 채워 준 글도 걷는다. 고친 글은 남기고, 저절로 꺼졌으면 그렇게 알린다", () => {
  const amend = (text?: string) => { setAmend(R, A); fillMessage(R, "앞 커밋의 글"); if (text !== undefined) writeMessage(R, text); };
  const now = () => { const { message, amend, filled, dropped } = workOf(R); return [message, amend, filled, dropped]; };
  amend(); setAmend(R, null); expect(now()).toEqual(["", null, null, false]);
  amend("고친 글"); setAmend(R, null); expect(now()).toEqual(["고친 글", null, null, false]);
  // 다른 곳에서 커밋해 지금 커밋이 바뀌었다. 채워 준 글을 두면 새 커밋에 앞 커밋의 글이 붙는다.
  const moved = (head: string) => useGitWork.getState().edit(R, () => tidy(workOf(R), status([], head))!);
  amend(); moved(B); expect(now()).toEqual(["", null, null, true]); writeMessage(R, "새 글"); expect(now()).toEqual(["새 글", null, null, false]);
  amend("고친 글"); moved("c".repeat(40)); expect(now()).toEqual(["고친 글", null, null, true]);
});

test("줄을 고른 파일이 바뀌면 글을 견주어, 같으면 잇고 다르면 풀어서 알린다", async () => {
  const client = new QueryClient(), a = file("a", "modified", "2-2"), b = file("b", "modified", "2-2"), c = file("c");
  const answer = (item: GitFile, digest: string, whole: GitContent["whole"] = null) => client.setQueryData(contentQuery(R, item, { before: A, after: WORK }).queryKey, { file: item.file, before: { kind: "none" }, after: { kind: "none" }, stamp: item.stamp, digest, whole } satisfies GitContent);
  for (const item of [a, b, c]) pickLines(R, item, { ...seen, digest: `옛 ${item.file}` }, changes, part());
  answer(a, "옛 a"); answer(b, "새 b");
  await checkLines(client, R, status([a, b, c]));
  // a는 다시 저장했을 뿐 글이 그대로다. c는 바뀌지 않아 읽지도 않는다.
  expect(Object.entries(workOf(R).lines).map(([name, pick]) => [name, pick.stamp, pick.digest])).toEqual([["a", "2-2", "옛 a"], ["c", "1-1", "옛 c"]]);
  // 옛 줄 번호를 새 글에 맞추지 않는다. 뺀 줄까지 딸려 가지 않게 파일도 뺀다.
  expect([fileState(workOf(R), b), useFeedback.getState().toast?.text]).toEqual(["off", "파일이 바뀌어 줄 선택을 풀고 커밋에서 뺐습니다: b"]);
});
