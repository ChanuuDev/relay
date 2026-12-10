import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  CHAT_FIRST_NOTE, chatPreviewOf, chatTitleOf, chatUploadName, composeChatMessage, isChatNoReply,
  parseChatRename, parseChatSend, parseChatStart, parseChatUpload,
} from "@relay/core";
import { ChatStore } from "../src/chat/chat.store";
import { fixture } from "./helpers";

describe("채팅 코어", () => {
  test("봇에게 가는 글은 사용자의 말 뒤에 첨부 목록을 붙이고, 메모는 본문 대신 ID와 읽는 방법만 싣는다", () => {
    const text = composeChatMessage({
      text: "이 설계를 검토해 줘",
      attachments: [
        { kind: "note", name: "채팅 설계", id: "a7921425-4561-4efd-a37c-e880023c6583" },
        { kind: "folder", name: "Chat", id: "9b56f244" },
        { kind: "file", name: "server.ts", path: "C:/work/relay/src/web/server.ts" },
        { kind: "directory", name: "src", path: "C:/work/relay/src" },
        { kind: "image", name: "clipboard.png", path: "C:/work/data/chat-uploads/ab/ab12-clipboard.png" },
        { kind: "upload", name: "보고서.pdf", path: "C:/work/data/chat-uploads/cd/cd34-보고서.pdf" },
      ],
    });
    expect(text.startsWith("이 설계를 검토해 줘\n\n[첨부 — Relay Chat]\n")).toBe(true);
    expect(text).toContain("- Relay 메모 「채팅 설계」 · 메모 ID: a7921425-4561-4efd-a37c-e880023c6583 (`relay memo --find a7921425-4561-4efd-a37c-e880023c6583`로 읽습니다. /relay-memo 스킬)");
    expect(text).toContain("- Relay 메모 폴더 「Chat」 · 폴더 ID: 9b56f244");
    expect(text).toContain("- 파일: C:/work/relay/src/web/server.ts");
    expect(text).toContain("- 폴더: C:/work/relay/src");
    expect(text).toContain("- 그림: C:/work/data/chat-uploads/ab/ab12-clipboard.png");
    expect(text).toContain("- 올린 파일: C:/work/data/chat-uploads/cd/cd34-보고서.pdf");
    expect(text).not.toContain(CHAT_FIRST_NOTE);
  });

  test("새 채팅의 첫 말에만 머리말이 붙고, 글 없이 첨부만 보내면 확인해 달라는 말이 들어간다", () => {
    const first = composeChatMessage({ text: "안녕", attachments: [] }, { first: true });
    expect(first).toBe(`${CHAT_FIRST_NOTE}\n\n안녕`);
    expect(composeChatMessage({ text: "안녕", attachments: [] })).toBe("안녕");
    const only = composeChatMessage({ text: "", attachments: [{ kind: "file", name: "a.txt", path: "C:/a.txt" }] });
    expect(only).toBe("첨부한 자료를 확인해 주세요.\n\n[첨부 — Relay Chat]\n- 파일: C:/a.txt");
  });

  test("제목은 첫 줄에서, 미리 보기는 한 줄로 줄여 만든다", () => {
    expect(chatTitleOf({ text: "\n## 로그인 오류를   고쳐 줘\n둘째 줄", attachments: [] })).toBe("로그인 오류를 고쳐 줘");
    expect(Array.from(chatTitleOf({ text: "가".repeat(100), attachments: [] })).length).toBe(48);
    expect(chatTitleOf({ text: "", attachments: [{ kind: "file", name: "보고서.md", path: "C:/a/보고서.md" }] })).toBe("보고서.md");
    expect(chatPreviewOf("여러\n줄의   글")).toBe("여러 줄의 글");
    expect(chatPreviewOf("", [{ kind: "file", name: "a.txt", path: "C:/a.txt" }])).toBe("첨부 1개 · a.txt");
    expect(isChatNoReply(" NO_REPLY\n")).toBe(true);
    expect(isChatNoReply("NO_REPLY 입니다")).toBe(false);
  });

  test("입력 검사: 빈 말, 모르는 항목, 상대 경로, 너무 많은 첨부를 거절하고 같은 첨부는 한 번만 남긴다", () => {
    expect(parseChatSend({ text: "  안녕\r\n하세요  " })).toEqual({ text: "안녕\n하세요", attachments: [] });
    expect(() => parseChatSend({ text: "   " })).toThrow("보낼 글이나 첨부");
    expect(() => parseChatSend({ text: "a", extra: 1 })).toThrow("허용하지 않는 항목");
    expect(() => parseChatSend({ text: "a", attachments: [{ kind: "file", name: "a", path: "relative/a.txt" }] })).toThrow("절대 경로");
    expect(() => parseChatSend({ text: "a", attachments: [{ kind: "note", name: "a", id: "../x" }] })).toThrow("메모 ID");
    expect(() => parseChatSend({ text: "a", attachments: [{ kind: "video", name: "a", path: "C:/a" }] })).toThrow("kind");
    expect(() => parseChatSend({ text: "a", attachments: Array.from({ length: 21 }, (_unused, index) => ({ kind: "file", name: "a", path: `C:/a${index}` })) })).toThrow("20개까지");
    const same = { kind: "file", name: "a.txt", path: "C:/a.txt" };
    expect(parseChatSend({ text: "", attachments: [same, same, { kind: "directory", name: "a.txt", path: "C:/a.txt" }] }).attachments).toHaveLength(2);
    expect(parseChatStart({ target: { adapterId: "orca", targetId: "orca:bot-1" }, text: "시작" })).toEqual({ target: { adapterId: "orca", targetId: "orca:bot-1" }, text: "시작", attachments: [] });
    expect(() => parseChatStart({ text: "시작" })).toThrow("봇을 정해야");
    expect(parseChatRename({ title: "  새 제목 " })).toEqual({ title: "새 제목" });
    expect(() => parseChatRename({ title: "줄\n바꿈" })).toThrow("한 줄");
    expect(parseChatUpload({ name: "a.png", type: "image/png", data: "aGk=" })).toEqual({ name: "a.png", type: "image/png", data: "aGk=" });
    expect(() => parseChatUpload({ name: "a.png", data: "data:image/png;base64,aGk=" })).toThrow("base64");
  });

  test("올린 파일 이름은 경로 구분자와 예약 문자를 빼고 확장자를 남긴다", () => {
    expect(chatUploadName("..\\..\\evil:name?.png")).toBe("_.._evil_name_.png");
    expect(chatUploadName("  ")).toBe("file");
    expect(chatUploadName(`${"가".repeat(200)}.pdf`)).toBe(`${"가".repeat(80)}.pdf`);
    expect(chatUploadName("con. ")).toBe("con");
  });
});

describe("채팅 저장소", () => {
  let f: ReturnType<typeof fixture>;
  let clock = 1_000;
  let store: ChatStore;
  beforeEach(() => { f = fixture(); clock = 1_000; store = new ChatStore(f.db, () => (clock += 10)); });
  afterEach(() => f.close());

  test("채팅을 만들고 말을 차례로 더하면 미리 보기·말 수·마지막 시각이 따라오고, 쓸 때마다 저장 번호가 오른다", () => {
    expect(store.revision()).toBe(0);
    const thread = store.createThread({ adapterId: "orca", targetId: "orca:b1", targetName: "Relay 봇", agent: "claude", title: "첫 채팅" });
    // 받은 객체는 그대로 다시 쓰므로 비대칭 매처를 섞지 않는다(Bun의 toMatchObject가 그 자리의 값을 바꾼다).
    expect(thread.id).toMatch(/^cht_/);
    expect(thread).toMatchObject({ state: "idle", preview: "", messageCount: 0, externalRef: null, agent: "claude" });
    const mine = store.addMessage(thread.id, { role: "user", state: "done", text: "안녕하세요", attachments: [{ kind: "file", name: "a.txt", path: "C:/a.txt" }] });
    const answer = store.addMessage(thread.id, { role: "assistant", state: "working", text: "" });
    expect([mine.seq, answer.seq]).toEqual([1, 2]);
    expect(store.thread(thread.id)).toMatchObject({ preview: "안녕하세요", messageCount: 2, lastMessageAt: answer.createdAt });
    expect(store.pending(thread.id)?.id).toBe(answer.id);
    const before = store.revision();
    const done = store.updateMessage(answer.id, { state: "done", text: "반갑습니다", activity: { tools: 2, lastTool: "Bash", notes: ["확인 중"], errors: [] } });
    expect(done).toMatchObject({ state: "done", text: "반갑습니다", activity: { tools: 2, lastTool: "Bash" } });
    expect(store.revision()).toBe(before + 1);
    expect(store.thread(thread.id)?.preview).toBe("반갑습니다");
    expect(store.pending(thread.id)).toBeNull();
    expect(store.messages(thread.id).map((item) => [item.seq, item.role, item.text])).toEqual([[1, "user", "안녕하세요"], [2, "assistant", "반갑습니다"]]);
    expect(store.messages(thread.id)[0]!.attachments).toEqual([{ kind: "file", name: "a.txt", path: "C:/a.txt" }]);
  });

  test("바뀐 것이 없는 갱신은 저장 번호를 올리지 않는다", () => {
    const thread = store.createThread({ adapterId: "orca", targetId: "orca:b1", targetName: "봇", title: "t" });
    const answer = store.addMessage(thread.id, { role: "assistant", state: "working", text: "", activity: { tools: 1, notes: [], errors: [] } });
    const before = store.revision();
    store.updateMessage(answer.id, { state: "working", activity: { tools: 1, notes: [], errors: [] } });
    store.updateThread(thread.id, { state: "idle" });
    expect(store.revision()).toBe(before);
    store.updateThread(thread.id, { state: "working", externalRef: { chatId: "c1" } });
    expect(store.revision()).toBe(before + 1);
    expect(store.thread(thread.id)).toMatchObject({ state: "working", externalRef: { chatId: "c1" } });
  });

  test("채팅 목록은 마지막 말이 최근인 순이고, 지우면 말도 함께 사라지며 붙어 있던 첨부를 돌려준다", () => {
    const first = store.createThread({ adapterId: "orca", targetId: "orca:b1", targetName: "봇", title: "먼저" });
    const second = store.createThread({ adapterId: "webhook", targetId: "webhook:p1", targetName: "훅", title: "나중" });
    store.addMessage(second.id, { role: "user", state: "done", text: "둘째", attachments: [{ kind: "image", name: "a.png", path: "C:/data/chat-uploads/aa/a.png" }] });
    store.addMessage(first.id, { role: "user", state: "done", text: "첫째", attachments: [{ kind: "image", name: "a.png", path: "C:/data/chat-uploads/aa/a.png" }] });
    expect(store.threads().map((item) => item.title)).toEqual(["먼저", "나중"]);
    expect(store.pathInUse("C:/data/chat-uploads/aa/a.png")).toBe(true);
    const removed = store.deleteThread(second.id);
    expect(removed).toEqual({ deleted: true, attachments: [{ kind: "image", name: "a.png", path: "C:/data/chat-uploads/aa/a.png" }] });
    expect(store.messages(second.id)).toEqual([]);
    expect(store.pathInUse("C:/data/chat-uploads/aa/a.png")).toBe(true);
    store.deleteThread(first.id);
    expect(store.pathInUse("C:/data/chat-uploads/aa/a.png")).toBe(false);
    expect(store.deleteThread(first.id).deleted).toBe(false);
    expect(() => store.need(first.id)).toThrow("채팅을 찾을 수 없습니다");
    expect(() => store.addMessage(first.id, { role: "user", state: "done", text: "x" })).toThrow("채팅을 찾을 수 없습니다");
  });
});
