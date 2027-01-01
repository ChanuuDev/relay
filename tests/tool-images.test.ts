import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chatStepsOf, type ChatStep } from "@relay/core";
import { reduceLine } from "../src/bots/native/claude.engine";
import { activityOf, createEngineState, endTool, pushNote, pushTool, STEPS_KEPT } from "../src/bots/native/progress";
import { ToolImages } from "../src/bots/native/tool-images";
import { ChatUploads } from "../src/chat/uploads";
import { stepRuns } from "../src/web/lib/chat-progress";

const png = readFileSync(path.join(import.meta.dir, "../src/web/public/icons/chat.png"));

test("이미지 확인 · 허용된 그림만 저장하고 원본을 덮어써도 보존하며 채팅별로 정리한다", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "relay-view-"));
  try {
    const root = path.join(dir, "work"), uploads = new ChatUploads(path.join(dir, "chat-uploads"));
    mkdirSync(root);
    const store = new ToolImages(dir, "first", root, [root]);
    writeFileSync(path.join(dir, "outside.png"), png);
    writeFileSync(path.join(root, "view.png"), png);
    expect(store.file({ file_path: "../outside.png" })).toEqual([]);
    const [id] = store.file({ file_path: "view.png" });
    const other = new ToolImages(dir, "second").blocks([{ type: "content", content: { type: "image", data: png.toString("base64") } }])[0]!;
    expect(other).not.toBe(id);
    writeFileSync(path.join(root, "view.png"), "not png");
    expect(store.file({ file_path: "view.png" })).toEqual([]);
    expect(store.blocks([{ type: "input_image", image_url: "https://example.invalid/a.png" }, { type: "text", text: png.toString("base64") }])).toEqual([]);
    expect(readFileSync(uploads.find(id!)!.path).equals(png)).toBe(true);
    uploads.dropThread("first");
    expect(uploads.find(id!)).toBeNull();
    expect(uploads.find(other)?.type).toBe("image/png");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("이미지 확인 · 실패하거나 끝나지 않은 읽기와 비공개 블록은 그림으로 표시하지 않는다", () => {
  const state = createEngineState();
  const image = { type: "image", source: { type: "base64", data: png.toString("base64") } };
  const dir = mkdtempSync(path.join(tmpdir(), "relay-failed-view-"));
  try {
    state.images = new ToolImages(dir, "thread");
    const use = (id: string) => ({ type: "tool_use", id, name: "Read", input: { file_path: "view.png" } });
    reduceLine(state, JSON.stringify({ type: "assistant", message: { content: [use("a"), use("b"), { type: "thinking", content: [image] }] } }));
    reduceLine(state, JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "b", is_error: true, content: [image] }] } }));
    expect(state.progress.steps).toEqual([
      { kind: "tool", name: "Read", state: "running", detail: "view.png" },
      { kind: "tool", name: "Read", state: "failed", detail: "view.png" },
    ]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("이미지 확인 · 진행 중인 도구 사이에 결과가 생겨도 순서와 묶음 키를 지킨다", () => {
  const tool: ChatStep = { kind: "tool", name: "Read", state: "running" };
  const view: ChatStep = { ...tool, state: "done", images: ["a".repeat(32)] };
  const before = stepRuns([tool, tool, tool, tool]);
  const after = stepRuns([tool, view, view, tool], 0, before);
  expect(after.map(run => [run.kind, run.key, run.end])).toEqual([["tools", 0, 1], ["images", 1, 3], ["tools", 3, 4]]);
  expect(stepRuns([view, tool], 2, after)[0]?.key).toBe(1);
});

test("이미지 확인 · 긴 작업에서 최근 도구가 밀려나도 설명 사이의 그림을 보존한다", () => {
  const state = createEngineState();
  pushNote(state, "먼저");
  pushTool(state, "v", "ViewImage", {});
  endTool(state, "v", false, { ids: ["a".repeat(32)] });
  pushNote(state, "다음");
  for (let i = 0; i < STEPS_KEPT * 3; i++) pushTool(state, String(i), "Bash", {});
  const steps = chatStepsOf(activityOf(state.progress));
  expect(stepRuns(steps).map(run => run.kind)).toEqual(["note", "images", "note", "tools"]);
  expect(steps[1]).toMatchObject({ index: 1, images: ["a".repeat(32)] });
});
