from pathlib import Path


def patch(file, old, new):
    p = Path(file)
    s = p.read_bytes().decode("utf-8")
    crlf = "\r\n" in s
    s = s.replace("\r\n", "\n")
    assert s.count(old) == 1, file
    s = s.replace(old, new)
    if crlf:
        s = s.replace("\n", "\r\n")
    p.write_bytes(s.encode("utf-8"))


patch("tests/files.spec.ts", '''  // 글·그림은 두 번 누르면 뷰어로 열리므로, 기본 앱은 오른쪽 클릭 메뉴로 연다.
  await row(page, "보고서.txt").click({ button: "right" });
  await page.getByRole("menuitem", { name: "기본 앱으로 열기" }).click();''', '''  // 글·그림은 두 번 누르면 뷰어로 열리므로, 기본 앱은 오른쪽 클릭 메뉴로 연다.
  await row(page, "보고서.txt").click({ button: "right" });
  // 칠하는 줄은 하나뿐이다: 마우스로 열면 아무 줄도 칠하지 않고, 가리킨 줄만 칠하며, 키보드로 옮기면 칠도 함께 옮겨 가고, 메뉴 밖으로 나가면 지운다.
  const menu = page.getByRole("menu");
  const painted = () => menu.locator(".menu-item").evaluateAll((items) =>
    items.filter((item) => getComputedStyle(item).backgroundColor !== "rgba(0, 0, 0, 0)").map((item) => item.textContent));
  await expect(menu).toBeFocused();
  await expect.poll(painted).toEqual([]);
  await menu.getByRole("menuitem", { name: "기본 앱으로 열기" }).hover();
  await expect(menu.getByRole("menuitem", { name: "기본 앱으로 열기" })).toBeFocused();
  await expect.poll(painted).toEqual(["기본 앱으로 열기"]);
  await page.keyboard.press("ArrowUp");
  await expect.poll(painted).toEqual(["뷰어로 열기"]);
  await menu.getByRole("menuitem", { name: "삭제" }).hover();
  await expect.poll(painted).toEqual(["삭제"]);
  await page.mouse.move(4, 4);
  await expect(menu).toBeFocused();
  await expect.poll(painted).toEqual([]);
  await page.keyboard.press("ArrowDown");
  await expect.poll(painted).toEqual(["뷰어로 열기"]);
  await page.getByRole("menuitem", { name: "기본 앱으로 열기" }).click();''')

patch("tests/web.spec.ts", '''  await expect(menu.getByRole("menuitemradio", { name: "작업 중" })).toBeFocused();
  await page.screenshot({ path: test.info().outputPath("session-menu.png") });''', '''  // 마우스로 열면 아무 줄도 칠하지 않고 메뉴 자체에 초점을 둔다. ↓로 첫 항목부터 고른다.
  await expect(menu).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemradio", { name: "작업 중" })).toBeFocused();
  await page.screenshot({ path: test.info().outputPath("session-menu.png") });''')
print("ok")
