from pathlib import Path

p = Path(__file__).resolve().parents[2] / "tests" / "office.spec.ts"
s = p.read_bytes().decode("utf-8")
start = s.index('  await agent(page, "결과 정리").focus();\n  const bubbleBox')
end = s.index('  // 메뉴의 세션 상세 열기는 세션 창에서 그 세션을 연다.')
new = '''  // 인계 방 책상에 앉은 세션을 잡아 작업 중 방에 놓는다(로비·홀 세션은 돌아다니므로 앉아 있는 세션으로 본다).
  await agent(page, "막 시작한 세션").focus();
  const detail = win(page).locator(".office-bubble");
  await expect(detail).toBeVisible();
  await page.waitForTimeout(120);
  const bubbleBox = await detail.boundingBox();
  await agent(page, "막 시작한 세션").blur();
  await expect(detail).toHaveCount(0);
  const start = { x: bubbleBox!.x + bubbleBox!.width / 2, y: bubbleBox!.y + bubbleBox!.height + 30 };
  await page.mouse.move(start.x, start.y);
  await expect(win(page).locator(".office-stage")).toHaveAttribute("data-hovering", "");
  await page.mouse.down();
  const target = screen(820, 200);
  for (let step = 1; step <= 12; step++) await page.mouse.move(start.x + ((target.x - start.x) * step) / 12, start.y + ((target.y - start.y) * step) / 12);
  await expect(win(page).locator(".office-stage")).toHaveAttribute("data-dragging", "");
  await page.mouse.up();
  await expect(win(page).locator(".office-stage")).not.toHaveAttribute("data-dragging", "");
  await expect(agent(page, "막 시작한 세션")).toContainText("작업 중");
  expect(cli(["show", "office-new", "--provider", "openai"]).session.status).toBe("working");

'''
s = s[:start] + new + s[end:]
p.write_bytes(s.encode("utf-8"))
print("ok")
