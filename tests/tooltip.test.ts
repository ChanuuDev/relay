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

/** JSX 안에 글자가 보이는 자리. lucide 아이콘과 null은 글자가 아니고, 안을 알 수 없는 컴포넌트는 글자가 있을 수 있다고 본다. */
function shownText(node: ts.Node, source: ts.SourceFile): string[] {
  if (ts.isJsxText(node)) return node.text.trim() ? [node.text.trim()] : [];
  if (ts.isJsxAttributes(node) || node.kind === ts.SyntaxKind.NullKeyword) return [];
  if (ts.isJsxExpression(node)) return node.expression ? shownText(node.expression, source) : [];
  if (ts.isParenthesizedExpression(node)) return shownText(node.expression, source);
  if (ts.isConditionalExpression(node)) return [...shownText(node.whenTrue, source), ...shownText(node.whenFalse, source)];
  if (ts.isBinaryExpression(node)) return shownText(node.right, source);
  if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return node.children.flatMap((child) => shownText(child, source));
  if (ts.isJsxOpeningElement(node) || ts.isJsxClosingElement(node)) return [];
  if (ts.isJsxSelfClosingElement(node)) {
    const tag = node.tagName.getText(source);
    return /^[a-z]/.test(tag) || tag === "Icon" || source.statements.some((item) => ts.isImportDeclaration(item) && item.moduleSpecifier.getText(source).includes("lucide-react") && new RegExp(`\\b${tag}\\b`).test(item.getText(source))) ? [] : [tag];
  }
  return [node.getText(source)];
}

test("글자 없이 아이콘만 있는 버튼은 툴팁으로 보일 짧은 이름이 있다", async () => {
  const root = path.join(import.meta.dir, "..", "src", "web"), offenders: string[] = [];
  for (const file of new Glob("**/*.tsx").scanSync({ cwd: root })) {
    const text = await Bun.file(path.join(root, file)).text(), source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node) && /^(button|Button|summary)$/.test(node.openingElement.tagName.getText(source)) && !shownText(node, source).length) {
        const props = node.openingElement.attributes.properties, attrs = new Map(props.filter(ts.isJsxAttribute).map((item) => [item.name.getText(source), item.initializer?.getText(source) ?? ""]));
        const wrapped = ts.isJsxElement(node.parent) && node.parent.openingElement.tagName.getText(source) === "ButtonTooltip";
        const tip = attrs.has("data-tooltip") || attrs.has("title") || wrapped, label = attrs.get("aria-label");
        // 공통 툴팁은 data-tooltip이 없으면 aria-label을 보여 준다. 항목 이름까지 든 긴 라벨에는 짧은 글을 따로 준다.
        const why = tip || props.some(ts.isJsxSpreadAttribute) ? null : !label ? "이름 없음" : label.includes("${") ? "항목 이름이 든 라벨이므로 짧은 data-tooltip 필요" : null;
        if (why) offenders.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1} — ${why}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(offenders).toEqual([]);
});
