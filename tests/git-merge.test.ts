import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { GitCommit, GitConflict, GitFile, GitStatus } from "@relay/core";
import { reachOf } from "../src/web/lib/git-log";
import { openMerge, type MergeDraft, type MergeTexts } from "../src/web/lib/merge-model";

/* 충돌을 푸는 규칙과, 풀다 만 것을 남기는 일. 세 칸으로 펼친 화면과 카드가 같은 규칙을 쓴다. */

mock.module("../src/web/lib/app-intent", () => ({ onIntent: () => {} }));
mock.module("../src/web/lib/queries", () => ({ ConnectionError: class extends Error {} }));
const { clearDrafts, draftOf, keepDraft, mergeTexts } = await import("../src/web/lib/git-merge");

const text = (...lines: string[]) => `${lines.join("\n")}\n`;
/** 첫 충돌은 서로 다른 낱말을 고쳐 자동으로 합칠 수 있고, 둘째는 같은 낱말을 다르게 고쳤다. 머리와 꼬리는 한쪽만 고쳤다. */
const texts: MergeTexts = {
  base: text("머리", "가", "price = 100, count = 1", "나", "다", "rate = 5", "라", "꼬리"),
  mine: text("머리", "가", "price = 200, count = 1", "나", "다", "rate = 6", "라", "나의 꼬리"),
  theirs: text("남의 머리", "가", "price = 100, count = 9", "나", "다", "rate = 7", "// 덧붙임", "라", "꼬리"),
};

describe("세 쪽 합치기", () => {
  const board = openMerge(texts), start = board.start(), first = 0, second = 1, spot = (draft: MergeDraft, at: number) => board.spots(draft)[at]!, pick = (draft: MergeDraft, at: number, way: Parameters<typeof board.settle>[2]) => board.settle(draft, spot(draft, at).index, way);
  test("한쪽만 고친 곳은 받아 두고 충돌만 남긴다", () => {
    expect(start.result).toBe(text("남의 머리", "가", "price = 100, count = 1", "나", "다", "rate = 5", "라", "나의 꼬리"));
    expect(board.left(start)).toEqual({ changes: 0, conflicts: 2, simple: 1 });
    expect(board.spots(start)).toMatchObject([
      { line: 3, simple: true, done: false, before: ["남의 머리", "가"], after: ["나", "다", "rate = 5"], mine: ["price = 200, count = 1"], base: ["price = 100, count = 1"], theirs: ["price = 100, count = 9"], now: ["price = 100, count = 1"] },
      { line: 6, simple: false, done: false, mine: ["rate = 6"], theirs: ["rate = 7", "// 덧붙임"], now: ["rate = 5"] },
    ]);
  });
  test("고른 대로 결과가 되고, 다시 고르면 앞서 고른 것이 남지 않는다", () => {
    const seen = (["mine", "theirs", "both", "again", ["직접", "쓴 글"], []] as const).map((way) => { const draft = pick(pick(start, second, "theirs"), second, way); return [spot(draft, second).now, spot(draft, second).done]; });
    expect(seen).toEqual([[["rate = 6"], true], [["rate = 7", "// 덧붙임"], true], [["rate = 6", "rate = 7", "// 덧붙임"], true], [["rate = 5"], false], [["직접", "쓴 글"], true], [[], true]]);
    expect(spot(pick(start, first, "auto"), first)).toMatchObject({ now: ["price = 200, count = 9"], done: true });
  });
  test("앞의 충돌을 풀어 줄 수가 달라져도 뒤의 자리가 맞는다", () => {
    const longer = pick(start, first, ["하나", "둘", "셋"]); expect(spot(longer, second)).toMatchObject({ line: 8, now: ["rate = 5"], before: ["셋", "나", "다"] });
    const done = pick(longer, second, "theirs"); expect(done.result).toBe(text("남의 머리", "가", "하나", "둘", "셋", "나", "다", "rate = 7", "// 덧붙임", "라", "나의 꼬리")); expect(board.left(done)).toEqual({ changes: 0, conflicts: 0, simple: 0 });
    expect(pick(pick(done, first, []), second, "mine").result).toBe(text("남의 머리", "가", "나", "다", "rate = 6", "라", "나의 꼬리"));
  });
  test("간단한 충돌만 한꺼번에 풀고, 겹친 곳은 그대로 둔다", () => {
    const draft = board.sweep(start, "simple"); expect(board.left(draft)).toEqual({ changes: 0, conflicts: 1, simple: 0 }); expect(board.spots(draft).map((one) => one.done)).toEqual([true, false]);
  });
  test("남겨 둔 것을 그대로 이어 쓰고, 맞지 않으면 쓰지 않는다", () => {
    const kept = JSON.parse(JSON.stringify(pick(start, first, "both"))) as MergeDraft; expect(board.fits(kept)).toBe(true); expect(pick(kept, second, "mine").result).toBe(pick(pick(start, first, "both"), second, "mine").result);
    expect([{ ...kept, result: "짧은 글" }, { ...kept, states: kept.states.slice(1) }, { ...kept, states: [...kept.states].reverse() }].map(board.fits)).toEqual([false, false, false]);
  });
  test("편집기에서 다 고친 글을 이어받으면 모두 정한 것이고, 어디가 무엇이 됐는지 안다", () => {
    const draft = board.take(text("남의 머리", "가", "price = 200, count = 9", "나", "다", "rate = 6.5", "라", "나의 꼬리")); expect(board.left(draft)).toEqual({ changes: 0, conflicts: 0, simple: 0 }); expect(board.fits(draft)).toBe(true);
    expect(board.spots(draft).map((one) => one.now)).toEqual([["price = 200, count = 9"], ["rate = 6.5"]]); expect(pick(draft, second, "again").result).toContain("rate = 5\n");
  });
  test("처음부터 양쪽에만 있던 파일은 온 글이 충돌이다", () => {
    const fresh = openMerge({ mine: "나\n", base: "", theirs: "남\n" }), draft = fresh.start(); expect(fresh.spots(draft)).toMatchObject([{ line: 1, base: [], now: [] }]); expect(fresh.settle(draft, 0, "both").result.trim().split("\n")).toEqual(["나", "남"]);
  });
  test("같은 것을 고쳤으면 충돌이 아니다", () => { const same = openMerge({ ...texts, theirs: texts.mine }); expect(same.left(same.start())).toEqual({ changes: 0, conflicts: 0, simple: 0 }); expect(same.start().result).toBe(texts.mine); });
});

describe("풀다 만 것", () => {
  const R = "C:\\sample", kept = (result: string, key = "k") => ({ key, stamp: "1-1", draft: { result, states: [] } }), store = new Map<string, string>();
  let room = Infinity;
  const file = (name: string, change: GitFile["change"]): GitFile => ({ file: name, change, stamp: "1-1" }), status = (files: GitFile[], state: GitStatus["repo"]["state"] = null, total = files.length): GitStatus => ({ repo: { path: R, name: "sample", branch: "main", head: null, state }, upstream: null, files, total, stashes: 0, bots: [], took: 1, doing: null });
  beforeEach(() => {
    room = Infinity; store.clear();
    globalThis.localStorage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { if (value.length > room) throw new Error("자리가 없다"); store.set(key, value); }, removeItem: (key: string) => void store.delete(key) } as Storage;
    clearDrafts(R, status([])); clearDrafts("C:\\other", status([]));
  });
  test("파일마다 남기고, 세 쪽의 내용이 다르면 이어 쓰지 않는다", () => {
    keepDraft(R, "a", kept("하나")); keepDraft("C:\\other", "a", kept("남의 저장소"));
    expect(draftOf("c:/Sample/", "a", "k")).toEqual(kept("하나")); expect([draftOf(R, "a", "다른 충돌"), draftOf(R, "b", "k")]).toEqual([null, null]);
    store.set("relay-git-merge-v1", "{"); expect(draftOf(R, "a", "k")).toBeNull(); store.set("relay-git-merge-v1", JSON.stringify({ [`c:/sample\na`]: { key: "k", draft: 1 } })); expect(draftOf(R, "a", "k")).toBeNull();
  });
  test("하던 일이 끝나고 충돌도 없으면 그 저장소의 것만 치운다", () => {
    const put = () => { keepDraft(R, "a", kept("하나")); keepDraft("C:\\other", "a", kept("둘")); }, left = () => [draftOf(R, "a", "k"), draftOf("C:\\other", "a", "k")].map((one) => one?.draft.result ?? null);
    put(); clearDrafts(R, status([], "merge")); clearDrafts(R, status([file("a", "conflict")])); clearDrafts(R, status([], null, 9000)); expect(left()).toEqual(["하나", "둘"]);
    clearDrafts(R, status([file("a", "modified")])); expect(left()).toEqual([null, "둘"]);
  });
  test("크거나 자리가 없으면 창이 열려 있는 동안만 기억하고, 오래된 것부터 버린다", () => {
    keepDraft(R, "큰 파일", kept("가".repeat(300_000))); expect(store.size).toBe(0); expect(draftOf(R, "큰 파일", "k")?.draft.result).toHaveLength(300_000);
    room = 50; keepDraft(R, "a", kept("가".repeat(100))); expect(store.size).toBe(0); expect(draftOf(R, "a", "k")?.draft.result).toHaveLength(100);
    room = Infinity; for (let i = 0; i < 9; i++) keepDraft(R, `f${i}`, kept("나".repeat(150_000))); expect([0, 2, 3, 8].map((i) => draftOf(R, `f${i}`, "k") !== null)).toEqual([false, false, true, true]);
  });
  test("줄마다 합칠 수 있는 충돌만 세 글로 준다", () => {
    const side = (text: string) => ({ kind: "text" as const, text, eol: "lf" as const, encoding: "utf-8" as const }), of = (more: Partial<GitConflict>) => mergeTexts({ file: "a", base: side("원래"), mine: side("나"), theirs: side("남"), edited: null, names: { mine: "", theirs: "" }, stamp: "", key: "", ...more });
    expect(of({})).toEqual({ base: "원래", mine: "나", theirs: "남" }); expect(of({ base: { kind: "none" } })).toEqual({ base: "", mine: "나", theirs: "남" }); expect([of({ mine: { kind: "none" } }), of({ theirs: { kind: "binary", size: 1 } })]).toEqual([null, null]);
  });
});

test("지금 브랜치에 든 커밋인지는 표에 있는 것만 말한다", () => {
  const commit = (id: string, ...parents: string[]): GitCommit => ({ id, parents, time: 0, author: "", subject: "" }), byId = new Map([commit("옆", "가"), commit("끝", "합침"), commit("합침", "가", "나"), commit("나", "가"), commit("가", "표 밖")].map((one) => [one.id, one]));
  const reach = reachOf(byId, "끝"); expect(["끝", "합침", "나", "가", "옆", "표 밖"].map(reach)).toEqual([true, true, true, true, false, null]); expect([reachOf(byId, null)("가"), reachOf(byId, "표 밖")("가"), reachOf(new Map(), "끝")("끝")]).toEqual([null, null, null]);
});
