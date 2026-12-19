import { expect, test } from "bun:test";
import { Glob } from "bun";
import path from "node:path";
import ts from "typescript";

test("Relay UI의 도움말은 브라우저 title 대신 공통 툴팁을 쓴다", async () => {
  const root = path.join(import.meta.dir, "..", "src", "web");
  const offenders: string[] = [];
  const nativeWrappers = new Set(["Badge", "Input", "Dialog.Title", "SelectTrigger", "SelectItem", "ResizableHandle"]);
  for (const file of new Glob("**/*.tsx").scanSync({ cwd: root })) {
    const text = await Bun.file(path.join(root, file)).text();
    if (!text.includes("title")) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isJsxAttribute(node) && node.name.getText(source) === "title") {
        const tag = node.parent.parent.tagName.getText(source);
        // iframe의 접근성 이름과 컴포넌트의 문서 제목은 도움말이 아니다.
        if ((/^[a-z]/.test(tag) && tag !== "iframe") || nativeWrappers.has(tag)) {
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          offenders.push(`${file}:${line} <${tag}> — data-tooltip 또는 ButtonTooltip 사용`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(offenders).toEqual([]);
});
