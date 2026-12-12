import { expect, test } from "bun:test";
import { chatFormatted, chatLines, chatSpans, continueLine, indentLines, inOpenFence, toggleList, toggleMark } from "../src/web/lib/chat-format";

const kinds = (text: string) => chatLines(text).map((line) => line.kind).join(" ");
const spans = (text: string) => chatSpans(text, 0, text.length).map((span) => `${span.kind}:${text.slice(span.start, span.end)}`);

test("줄마다 글머리·번호·인용·제목·구분선·코드 울타리를 읽는다", () => {
  expect(kinds("- 하나\n* 둘\n1. 셋\n2) 넷\n> 인용\n## 제목\n---\n글")).toBe("bullet bullet number number quote heading rule text");
  expect(kinds("-하나\n#태그\n1.5배\n- ")).toBe("text text text bullet");
  expect(kinds("```ts\n- 목록 아님\n# 제목 아님\n```\n- 목록")).toBe("fence code code fence bullet");
  // 여는 것보다 짧거나 다른 기호로는 닫히지 않는다.
  expect(kinds("````\n```\n~~~\n````")).toBe("fence code code fence");
  expect(kinds("")).toBe("text");
  expect(kinds("가\n")).toBe("text text");
});

test("줄의 자리와 단계, 체크 상자를 안다", () => {
  const text = "가\n  - [x] 나";
  expect(chatLines(text)[1]).toEqual({ kind: "bullet", start: 2, end: 11, body: 10, marker: "-", depth: 1, checked: true });
  expect(text.slice(10)).toBe("나");
});

test("코드·굵게·기울임·취소선을 읽고, 서식이 아닌 기호는 지나간다", () => {
  expect(spans("`npm run`과 **굵게** 그리고 *기울임* ~~취소~~")).toEqual(["code:`npm run`", "bold:**굵게**", "italic:*기울임*", "strike:~~취소~~"]);
  expect(spans("2 * 3 * 4, snake_case_name, a ** b ** c, ``")).toEqual([]);
  expect(spans("`**코드 안**`")).toEqual(["code:`**코드 안**`"]);
  expect(spans("``안의 ` 하나``")).toEqual(["code:``안의 ` 하나``"]);
  expect(spans("**굵은 `코드`도**")).toEqual(["bold:**굵은 `코드`도**", "code:`코드`"]);
  expect(spans("**`코드`**")).toEqual(["bold:**`코드`**", "code:`코드`"]);
  expect(spans("**굵은 `**`**")).toEqual(["bold:**굵은 `**`**", "code:`**`"]);
  expect(spans("\\*아님\\* 열기만 한 `코드")).toEqual([]);
  expect(chatFormatted("그냥 글입니다.\n두 줄")).toBe(false);
  expect(chatFormatted("`서식`")).toBe(true);
});

test("목록에서 줄을 바꾸면 기호가 이어지고, 빈 항목에서 바꾸면 목록이 끝난다", () => {
  expect(continueLine("- 하나", 4)).toEqual({ text: "- 하나\n- ", from: 7, to: 7 });
  expect(continueLine("  9. 아홉", 7)?.text).toBe("  9. 아홉\n  10. ");
  expect(continueLine("- [x] 한 일", 9)?.text).toBe("- [x] 한 일\n- [ ] ");
  expect(continueLine("> 인용", 4)?.text).toBe("> 인용\n> ");
  expect(continueLine("- 하나\n- ", 7)).toEqual({ text: "- 하나\n", from: 5, to: 5 });
  // 항목 가운데에서 바꾸면 뒤의 글이 다음 항목으로 간다.
  expect(continueLine("- 하나둘", 4)?.text).toBe("- 하나\n- 둘");
  expect(continueLine("글", 1)).toBeNull();
  expect(continueLine("- 하나", 1)).toBeNull();
  expect(continueLine("```\n- 코드", 8)).toBeNull();
});

test("닫지 않은 코드 울타리 안인지 안다", () => {
  expect(inOpenFence("```", 3)).toBe(true);
  expect(inOpenFence("```ts\nconst a", 13)).toBe(true);
  expect(inOpenFence("```\na\n```", 4)).toBe(false);
  expect(inOpenFence("```\na\n```", 9)).toBe(false);
  expect(inOpenFence("글 `코드`", 3)).toBe(false);
});

test("목록의 단계를 들이고 낸다", () => {
  expect(indentLines("- 가\n- 나", 6, 6, false)).toEqual({ text: "- 가\n  - 나", from: 8, to: 8 });
  expect(indentLines("- 가\n  - 나", 8, 8, true)).toEqual({ text: "- 가\n- 나", from: 6, to: 6 });
  expect(indentLines("- 가\n- 나", 0, 7, false)?.text).toBe("  - 가\n  - 나");
  expect(indentLines("- 가", 3, 3, true)).toBeNull();
  expect(indentLines("글", 1, 1, false)).toBeNull();
});

test("고른 글을 감싸고 벗긴다", () => {
  expect(toggleMark("가나다", 1, 2, "`")).toEqual({ text: "가`나`다", from: 2, to: 3 });
  expect(toggleMark("가`나`다", 2, 3, "`")).toEqual({ text: "가나다", from: 1, to: 2 });
  expect(toggleMark("**가**", 0, 5, "**")).toEqual({ text: "가", from: 0, to: 1 });
  expect(toggleMark("", 0, 0, "**")).toEqual({ text: "****", from: 2, to: 2 });
  expect(toggleList("가\n나", 0, 3, "bullet").text).toBe("- 가\n- 나");
  expect(toggleList("- 가\n- 나", 0, 7, "bullet").text).toBe("가\n나");
  expect(toggleList("- 가\n- 나", 0, 7, "number").text).toBe("1. 가\n2. 나");
  expect(toggleList("가", 1, 1, "bullet")).toEqual({ text: "- 가", from: 3, to: 3 });
});
