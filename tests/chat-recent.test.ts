import { expect, test } from "bun:test";
import type { ChatMessage, ChatStep } from "@relay/core";
import { chatPieces, locate, plainNote, reach } from "../src/web/lib/chat-recent";
import { progressSegments } from "../src/web/lib/chat-progress";

const message = (id: string, role: "user" | "assistant", extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, threadId: "t", seq: 0, role, state: "done", text: "글", attachments: [], activity: null, error: null, createdAt: 0, updatedAt: 0, ...extra }) as ChatMessage;
const note = (text: string): ChatStep => ({ kind: "note", text }), tool = (name: string): ChatStep => ({ kind: "tool", name });
const activity = (steps: ChatStep[], stepOffset = 0) => ({ tools: 0, notes: [], errors: [], steps, ...(stepOffset ? { stepOffset } : {}) });

test("편집기가 필요 없는 설명은 가볍게 센다", () => {
  expect(plainNote("파일을 확인하겠습니다.")).toBe(true);
  expect(plainNote("`a.ts`를 고쳤습니다.")).toBe(false);
});

test("진행 과정은 걸음 묶음에서만 나누고 잇달아 쓴 도구는 나누지 않는다", () => {
  const messages = [message("u", "user"), message("a", "assistant", { activity: activity([tool("Read"), tool("Bash"), note("`a.ts`"), tool("Edit"), tool("Edit")], 10) })];
  const pieces = chatPieces(messages, progressSegments(messages));
  expect(pieces.map((piece) => [piece.row, piece.step])).toEqual([["u", null], ["a", null], ["a", 12], ["a", 13], ["a", 15]]);
  expect(pieces.every((piece) => piece.weight > 0)).toBe(true);
});

test("끝에서부터 무게만큼 물러나고, 모자라면 처음까지 간다", () => {
  const pieces = Array.from({ length: 10 }, (_, index) => ({ row: `r${index}`, step: null, weight: 2 }));
  expect(reach(pieces, 10, 5)).toBe(7);
  expect(reach(pieces, 7, 100)).toBe(0);
});

test("말과 걸음이 늘거나 앞 걸음이 밀려나도 그리기 시작한 자리를 찾는다", () => {
  const of = (steps: ChatStep[], offset: number) => { const messages = [message("u", "user"), message("a", "assistant", { state: "working", activity: activity(steps, offset) })]; return chatPieces(messages, progressSegments(messages)); };
  const steps = [note("`0`"), note("`1`"), note("`2`"), note("`3`")];
  const at = locate(of(steps, 0), { row: "a", step: 2, at: 3 });
  expect(at).toBe(3);
  expect(locate(of([...steps, note("`4`")], 0), { row: "a", step: 2, at })).toBe(3);
  // 0~2번 걸음이 밀려나면 남은 첫 걸음부터다.
  expect(locate(of([note("`3`"), note("`4`")], 3), { row: "a", step: 2, at })).toBe(1);
  expect(locate(of(steps, 0), { row: "사라진 말", step: null, at: 99 })).toBe(5);
});
