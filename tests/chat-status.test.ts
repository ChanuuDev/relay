import { expect, test } from "bun:test";
import type { ChatThread } from "@relay/core";
import { countWork, workState } from "../src/web/lib/chat-status";

const thread = (title: string, patch: Partial<ChatThread> = {}) => ({ title, state: "idle", pendingTurn: null, ...patch }) as ChatThread;
const pending = (state: string) => ({ state }) as ChatThread["pendingTurn"];

test("채팅의 상태: 끊겨서 결과를 모르는 차례는 오류가 아니라 멈춤이고, 답이 끝난 채팅은 알리지 않는다", () => {
  expect(workState(thread("끝남"))).toBeNull();
  expect(workState(thread("답하는 중", { state: "working" }))).toBe("working");
  expect(workState(thread("물음", { state: "working", asking: true }))).toBe("asking");
  expect(workState(thread("멈춤", { stopped: true }))).toBe("stopped");
  expect(workState(thread("끊김", { state: "failed", pendingTurn: pending("uncertain") }))).toBe("stopped");
  expect(workState(thread("오류", { state: "failed" }))).toBe("failed");
});

test("상태별 개수: 하나도 없는 상태는 빠지고, 어느 채팅인지 다섯 개까지 적는다", () => {
  expect(countWork([thread("끝남")])).toEqual([]);
  const counts = countWork([...Array.from({ length: 7 }, (_, index) => thread(`작업 ${index + 1}`, { state: "working" })), thread("배포", { state: "failed" }), thread("끝남")]);
  expect(counts.map(({ state, count, label }) => [state, count, label])).toEqual([["working", 7, "진행 중 7개"], ["failed", 1, "오류 1개"]]);
  expect(counts[0]!.hint.split("\n")).toEqual(["진행 중 7개", "· 작업 1", "· 작업 2", "· 작업 3", "· 작업 4", "· 작업 5", "· 외 2개"]);
});
