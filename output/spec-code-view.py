"""files.spec.ts의 뷰어 테스트에 소스 코드 보기 검사를 더한다(바이트로 써서 CRLF 함정을 피한다)."""
p = "tests/files.spec.ts"
b = open(p, "rb").read()

old_write = b'  writeFileSync(path.join(disk, "\xea\xb7\xb8\xeb\xa6\xbc2.png"), PNG);\n'
assert b.count(old_write) == 1
new_write = old_write + '  writeFileSync(path.join(disk, "예제.ts"), "const greet = (name: string) => `안녕, ${name}`;\\n/* 여러 줄\\n   주석 */\\nexport default greet;\\n");\n'.encode()
b = b.replace(old_write, new_write)

old_tail = b'''  await expect(viewer.locator(".window-title")).toHaveText("\xeb\xb3\xb4\xea\xb3\xa0\xec\x84\x9c.txt");
  await expect(viewer.locator(".viewer-source")).toContainText("\xec\xb2\xab \xec\xa4\x84 \xeb\x82\xb4\xec\x9a\xa9");
  expect(errors).toEqual([]);
'''
assert b.count(old_tail) == 1
new_tail = old_tail.replace(b'  expect(errors).toEqual([]);\n', '''  // 소스 코드는 줄 번호와 구문 색이 붙고, 여러 줄 주석도 줄마다 색이 이어진다.
  await row(page, "예제.ts").dblclick();
  await expect(viewer.locator(".window-title")).toHaveText("예제.ts");
  const code = viewer.locator(".viewer-code");
  await expect(code).toHaveAttribute("data-language", "typescript");
  await expect(code.locator(".viewer-line")).toHaveCount(4);
  await expect(code.locator(".viewer-line").first().locator(".hljs-keyword").first()).toHaveText("const");
  await expect(code.locator(".viewer-line").nth(1).locator(".hljs-comment")).toHaveText("/* 여러 줄");
  await expect(code.locator(".viewer-line").nth(2).locator(".hljs-comment")).toHaveText("   주석 */");
  await expect(viewer.locator(".viewer-status")).toContainText("TypeScript · 줄 4");
  await expect(code).toHaveAttribute("style", /--gutter: 2ch/);
  expect(await code.locator(".viewer-line .hljs-keyword").first().evaluate((el) => getComputedStyle(el).color)).not.toBe(await code.locator(".viewer-line .hljs-comment").first().evaluate((el) => getComputedStyle(el).color));
  await viewer.getByRole("button", { name: "줄 바꿈" }).click();
  await expect(code).not.toHaveAttribute("data-wrap", "");
  expect(errors).toEqual([]);
'''.encode())
b = b.replace(old_tail, new_tail)

p2 = "package.json"
j = open(p2, "rb").read()
assert j.count(b"tests/files.test.ts tests/output.test.ts") == 1
j = j.replace(b"tests/files.test.ts tests/output.test.ts", b"tests/files.test.ts tests/highlight.test.ts tests/output.test.ts")
open(p, "wb").write(b)
open(p2, "wb").write(j)
print("patched")
