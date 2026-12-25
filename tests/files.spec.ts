import { test, expect, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { env, ready, realClipboard, shot, useRelayServer } from "./web-helpers";

useRelayServer();

const dock = (name: string) => `.dock-item[aria-label="${name}"]`;
const win = (id: string) => `.window[data-window="${id}"]`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const row = (page: Page, name: string) => page.locator(`${win("files")} [role=option]`, { hasText: name });

/** 저장소 폴더 안에 둘러볼 파일을 만들고, 경로 입력으로 그 폴더를 연다. */
async function openFolder(page: Page) {
  // 일반 화면 테스트는 시스템 클립보드를 바꾸지 않는다. 별도 Windows Shell 테스트에서 실제 복사를 검증한다.
  await page.route("**/api/v1/files/clipboard", (route) => route.fulfill({ json: { schemaVersion: 1, copied: route.request().postDataJSON().paths.length } }));
  const disk = path.join(realpathSync(env.dir), "둘러보기");
  mkdirSync(path.join(disk, "하위 폴더"), { recursive: true });
  writeFileSync(path.join(disk, "보고서.txt"), "첫 줄 내용\n둘째 줄\n");
  writeFileSync(path.join(disk, "그림.png"), PNG);
  writeFileSync(path.join(disk, "zeta.log"), "z");
  writeFileSync(path.join(disk, ".숨김"), "x");
  writeFileSync(path.join(disk, "하위 폴더", "안쪽.md"), "# 안쪽\n");
  await ready(page);
  await page.locator(dock("파일 탐색기")).click();
  await expect(page.locator(win("files"))).toHaveAttribute("data-focused", "");
  await expect(page.locator(".menubar-app")).toHaveText("파일 탐색기");
  // 시작 화면: 즐겨찾기와 드라이브
  await expect(page.locator(".files-home")).toContainText("장치 및 드라이브");
  await expect(page.locator(".files-drive").first()).toBeVisible();
  await page.getByRole("button", { name: "경로 직접 입력 (Ctrl+L)" }).click();
  await page.getByRole("textbox", { name: "경로" }).fill(disk);
  await page.keyboard.press("Enter");
  await expect(row(page, "보고서.txt")).toBeVisible();
  // 왼쪽 트리가 임시 폴더(항목이 수천 개일 수 있다)까지 펼쳐 읽는 동안은 서버가 다른 요청을 늦게 받으므로, 지금 폴더 행이 트리에 나올 때까지 기다린다.
  await expect(page.locator('.files-tree [role=treeitem][aria-selected="true"][aria-label="둘러보기"]')).toBeVisible({ timeout: 30_000 });
  return disk;
}

/** 별도 STA 프로세스에서 FileDrop·복사 효과를 읽고 Windows Shell의 실제 붙여넣기 명령을 실행한다. */
function shellPaste(destination: string): { paths: string[]; effect: number } {
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$paths = @([Windows.Forms.Clipboard]::GetFileDropList())
if ($paths.Count -eq 0) { throw 'No file drop list' }
$stream = [Windows.Forms.Clipboard]::GetData('Preferred DropEffect')
$effect = [BitConverter]::ToUInt32($stream.ToArray(), 0)
$shell = New-Object -ComObject Shell.Application
$folder = $shell.NameSpace($env:RELAY_TEST_PASTE_TARGET)
$folder.Self.InvokeVerb('paste')
$until = (Get-Date).AddSeconds(10)
do {
  $missing = @($paths | Where-Object { -not (Test-Path -LiteralPath (Join-Path $env:RELAY_TEST_PASTE_TARGET ([IO.Path]::GetFileName($_)))) })
  if ($missing.Count -eq 0) { break }
  Start-Sleep -Milliseconds 100
} while ((Get-Date) -lt $until)
if ($missing.Count -gt 0) { throw 'Shell paste did not finish' }
[pscustomobject]@{ paths = $paths; effect = $effect } | ConvertTo-Json -Compress
`;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { windowsHide: true, timeout: 20_000, encoding: "utf8", env: { ...process.env, RELAY_TEST_PASTE_TARGET: destination } });
  if (result.status !== 0) throw new Error(`Windows Shell paste failed: ${result.stderr} ${result.error ?? ""}`);
  return JSON.parse(result.stdout);
}

test("파일 탐색기: 폴더를 열고 미리 보기·숨김·찾기·이동·키보드가 동작한다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const disk = await openFolder(page);
  await expect(page.locator(".files-crumb[aria-current=location]")).toHaveText("둘러보기");
  await expect(page.locator(".files-status")).toContainText("항목 4개 · 숨김 1개");
  await expect(row(page, ".숨김")).toHaveCount(0);
  // 폴더가 먼저, 그다음 이름 순(한국어 정렬이라 한글 뒤에 영문)
  await expect(page.locator(`${win("files")} [role=option]`).first()).toContainText("하위 폴더");

  // 고르면 오른쪽 미리 보기에 글과 정보가 나온다.
  await row(page, "보고서.txt").click();
  await expect(row(page, "보고서.txt")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".files-preview-text pre")).toHaveText("첫 줄 내용\n둘째 줄\n");
  await expect(page.locator(".files-preview")).toContainText("텍스트 문서");
  await expect(page.locator(".files-preview")).toContainText(path.join(disk, "보고서.txt"));
  await row(page, "그림.png").click();
  await expect(page.locator(".files-preview-art img")).toHaveJSProperty("naturalWidth", 1);

  // 숨김 항목 보기
  await page.getByRole("button", { name: "숨김 항목 보기" }).click();
  await expect(row(page, ".숨김")).toBeVisible();
  await page.getByRole("button", { name: "숨김 항목 보기" }).click();
  await expect(row(page, ".숨김")).toHaveCount(0);

  // 이 폴더에서 찾기
  await page.getByRole("textbox", { name: "이 폴더에서 찾기" }).fill("보고");
  await expect(page.locator(`${win("files")} [role=option]`)).toHaveCount(1);
  await page.getByRole("textbox", { name: "이 폴더에서 찾기" }).press("Escape");
  await expect(page.locator(`${win("files")} [role=option]`)).toHaveCount(4);

  // 폴더를 두 번 눌러 들어가고, 뒤로 오면 들어갔던 폴더가 골라져 있다.
  await row(page, "하위 폴더").dblclick();
  await expect(row(page, "안쪽.md")).toBeVisible();
  await expect(page.locator(".files-crumb[aria-current=location]")).toHaveText("하위 폴더");
  await page.getByRole("button", { name: "뒤로" }).click();
  await expect(row(page, "하위 폴더")).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "앞으로" }).click();
  await expect(row(page, "안쪽.md")).toBeVisible();

  // 키보드: Backspace로 위로, 화살표로 고르고 Enter로 폴더 열기, 글자를 치면 그 이름으로
  await page.locator(".files-list").focus();
  await page.keyboard.press("Backspace");
  await expect(row(page, "하위 폴더")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(row(page, "zeta.log")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(row(page, "하위 폴더")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(row(page, "그림.png")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(row(page, "보고서.txt")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("z");
  await expect(row(page, "zeta.log")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(row(page, "안쪽.md")).toBeVisible();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(row(page, "보고서.txt")).toBeVisible();

  // 열 머리를 누르면 정렬이 바뀐다(폴더는 늘 먼저).
  await page.getByRole("columnheader", { name: "이름" }).click();
  await expect(page.getByRole("columnheader", { name: "이름" })).toHaveAttribute("aria-sort", "descending");
  await expect(page.locator(`${win("files")} [role=option]`).nth(1)).toContainText("zeta.log");

  // 아이콘 보기: 그림은 섬네일로 보인다. 보기는 다시 열어도 남는다.
  await page.getByRole("radio", { name: "아이콘 보기" }).click();
  await expect(page.locator(".files-list")).toHaveAttribute("data-view", "grid");
  await expect(page.locator(".files-tile", { hasText: "그림.png" }).locator("img")).toHaveJSProperty("naturalWidth", 1);
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator(dock("파일 탐색기")).click();
  await expect(page.locator(".files-list")).toHaveAttribute("data-view", "grid");
  await expect(page.locator(".files-tile", { hasText: "보고서.txt" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("파일 탐색기: 탐색기에서 보기·기본 앱으로 열기는 서버에 맡기고, 없는 경로는 알린다", async ({ page }) => {
  const opened: unknown[] = [];
  // 실제 탐색기 창이 뜨지 않도록 열기 요청은 가로챈다.
  await page.route("**/api/v1/files/open", async (route) => {
    const body = route.request().postDataJSON() as { path: string; action: string };
    opened.push(body);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ schemaVersion: 1, path: body.path, action: body.action }) });
  });
  const disk = await openFolder(page);
  await row(page, "보고서.txt").click();
  await page.locator(".files-preview").getByRole("button", { name: "탐색기에서 보기" }).click();
  await expect(page.locator(".files-toast")).toContainText("탐색기에서 보여 줍니다.");
  // 글·그림은 두 번 누르면 뷰어로 열리므로, 기본 앱은 오른쪽 클릭 메뉴로 연다.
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
  await page.getByRole("menuitem", { name: "기본 앱으로 열기" }).click();
  await expect(page.locator(".files-toast")).toContainText("기본 앱으로 엽니다.");
  // 오른쪽 클릭 메뉴
  await row(page, "하위 폴더").click({ button: "right" });
  await page.getByRole("menuitem", { name: "탐색기에서 보기" }).click();
  expect(opened).toEqual([
    { path: path.join(disk, "보고서.txt"), action: "reveal" },
    { path: path.join(disk, "보고서.txt"), action: "open" },
    { path: path.join(disk, "하위 폴더"), action: "reveal" },
  ]);

  // 없는 경로를 치면 내용 자리에 알리고 상위 폴더로 돌아갈 수 있다.
  await page.getByRole("button", { name: "경로 직접 입력 (Ctrl+L)" }).click();
  await page.getByRole("textbox", { name: "경로" }).fill(path.join(disk, "없는 폴더"));
  await page.keyboard.press("Enter");
  await expect(page.locator(".files-empty")).toContainText("파일이나 폴더가 없습니다.");
  await page.getByRole("button", { name: "상위 폴더" }).click();
  await expect(row(page, "보고서.txt")).toBeVisible();

  // 다른 꼴로 친 경로(슬래시·끝 구분자)도 서버가 정리한 경로로 바꿔 연다.
  await page.getByRole("button", { name: "경로 직접 입력 (Ctrl+L)" }).click();
  await page.getByRole("textbox", { name: "경로" }).fill(`${path.join(disk, "하위 폴더").replaceAll("\\", "/")}/`);
  await page.keyboard.press("Enter");
  await expect(row(page, "안쪽.md")).toBeVisible();
  await expect(page.locator(".files-crumb[aria-current=location]")).toHaveText("하위 폴더");
  await page.getByRole("button", { name: "뒤로" }).click();
  await expect(row(page, "보고서.txt")).toBeVisible();

  // 이 PC로 돌아가기
  await page.getByRole("button", { name: "이 PC", exact: true }).first().click();
  await expect(page.locator(".files-home")).toBeVisible();
});

test("파일 탐색기: 왼쪽 트리가 지금 폴더까지 펼쳐지고, 오른쪽 클릭으로 즐겨찾기를 고친다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const disk = await openFolder(page);
  const tree = page.locator(".files-tree");
  const node = (name: string) => tree.locator(`[role=treeitem][aria-label="${name}"]`);
  // 이 PC 아래가 지금 폴더까지 펼쳐지고 지금 폴더가 골라져 있다.
  await expect(node("이 PC")).toHaveAttribute("aria-expanded", "true");
  await expect(node("둘러보기")).toHaveAttribute("aria-selected", "true");
  await expect(node("둘러보기")).toBeInViewport();
  // 펼침 단추로 하위 폴더를 읽어 오고, 하위 폴더가 없는 폴더는 펼침 단추가 사라진다.
  await node("둘러보기").locator(":scope > .tree-row .tree-chevron").click();
  await expect(node("하위 폴더")).toBeVisible();
  await node("하위 폴더").locator(":scope > .tree-row .tree-chevron").click();
  await expect(node("하위 폴더")).not.toHaveAttribute("aria-expanded");
  // 트리 항목을 누르면 그 폴더로 간다.
  await node("하위 폴더").locator(":scope > .tree-row").click();
  await expect(row(page, "안쪽.md")).toBeVisible();
  await expect(node("하위 폴더")).toHaveAttribute("aria-selected", "true");

  // 키보드: ←로 상위 항목, ←로 접기, →로 펼치기, Enter로 열기
  await node("하위 폴더").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(node("둘러보기")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(node("둘러보기")).toHaveAttribute("aria-expanded", "false");
  await expect(node("하위 폴더")).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect(node("하위 폴더")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(row(page, "보고서.txt")).toBeVisible();

  // 오른쪽 클릭 → 즐겨찾기에 추가하면 즐겨찾기 묶음과 이 PC 시작 화면에 나온다.
  const favorites = node("즐겨찾기").locator(":scope > [role=group] > [role=treeitem]");
  const before = await favorites.count();
  await node("하위 폴더").locator(":scope > .tree-row").click({ button: "right" });
  await page.getByRole("menuitem", { name: "즐겨찾기에 추가" }).click();
  await expect(page.locator(".files-toast")).toContainText("즐겨찾기에 추가했습니다.");
  await expect(favorites).toHaveCount(before + 1);
  await expect(favorites.last()).toHaveAttribute("aria-label", "하위 폴더");
  // 본문 목록의 폴더 메뉴에도 같은 항목이 있고, 이미 즐겨찾기면 제거로 바뀐다.
  await row(page, "하위 폴더").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "즐겨찾기에서 제거" })).toBeVisible();
  await page.keyboard.press("Escape");
  // 위로 이동하고, 다시 열어도 남는다.
  await favorites.last().locator(":scope > .tree-row").click({ button: "right" });
  await page.getByRole("menuitem", { name: "위로 이동" }).click();
  await expect(favorites.nth(before - 1)).toHaveAttribute("aria-label", "하위 폴더");
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator(dock("파일 탐색기")).click();
  await expect(favorites.nth(before - 1)).toHaveAttribute("aria-label", "하위 폴더");
  await page.getByRole("button", { name: "이 PC", exact: true }).first().click();
  await expect(page.locator(".files-place", { hasText: "하위 폴더" })).toBeVisible();
  // 제거
  await favorites.nth(before - 1).locator(":scope > .tree-row").click({ button: "right" });
  await page.getByRole("menuitem", { name: "즐겨찾기에서 제거" }).click();
  await expect(favorites).toHaveCount(before);
  expect(path.basename(disk)).toBe("둘러보기");
  expect(errors).toEqual([]);
});

/** 한 쪽짜리 최소 PDF. xref 오프셋을 계산해 pdf.js가 복구 없이 읽는다. */
function tinyPdf(): Buffer {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] >>"];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(body)); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

test("스케치: 탐색기에서 연 PDF·문서·이미지를 배경으로 사용한다", async ({ page }) => {
  const disk = await openFolder(page);
  writeFileSync(path.join(disk, "문서.pdf"), tinyPdf());
  await page.getByRole("button", { name: "새로 고침" }).click();
  const viewer = page.locator(win("viewer")), canvas = page.locator(".sketch canvas");
  for (const name of ["문서.pdf", "보고서.txt", "그림.png"]) {
    await row(page, name).dblclick();
    await viewer.getByRole("button", { name: "스케치", exact: true }).click();
    await expect(canvas).toBeVisible();
    if (name.endsWith(".pdf")) await expect(canvas).toHaveAttribute("data-output-width", "400");
    if (name.endsWith(".txt")) await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => {
      const pixels = el.getContext("2d")!.getImageData(0, 0, el.width, el.height).data;
      return pixels.some((value, i) => i % 4 === 0 && value !== pixels[0]);
    })).toBe(true);
    if (name.endsWith(".png")) await expect(canvas).toHaveAttribute("data-output-width", "1200");
    await page.getByRole("button", { name: "스케치 창 닫기" }).click();
    await expect(canvas).toBeHidden();
    await viewer.locator("[data-window-action=close]").click();
  }
});

test("파일 탐색기: 미리 보기 창 폭을 끌어 바꾸고, PDF 첫 쪽을 그리며, 그림·글을 두 번 누르면 뷰어가 연다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const disk = await openFolder(page);
  writeFileSync(path.join(disk, "문서.pdf"), tinyPdf());
  writeFileSync(path.join(disk, "안내.md"), "# 안내\n\n**굵게** 쓴 글\n");
  writeFileSync(path.join(disk, "그림2.png"), PNG);
  writeFileSync(path.join(disk, "예제.ts"), "const greet = (name: string) => `안녕, ${name}`;\n/* 여러 줄\n   주석 */\nexport default greet;\n");
  await page.getByRole("button", { name: "새로 고침" }).click();
  await expect(row(page, "문서.pdf")).toBeVisible();

  // 미리 보기 창 경계를 끌면 폭이 바뀌고, 다시 열어도 남는다.
  await row(page, "그림.png").click();
  await expect(page.locator(".files-preview-art img")).toHaveJSProperty("naturalWidth", 1);
  const preview = page.locator(".files-preview");
  const before = (await preview.boundingBox())!.width;
  expect(Math.round(before)).toBe(272);
  const handle = page.locator(".files-preview-split > .split-handle");
  await expect(handle).toHaveAttribute("aria-label", "미리 보기 창 너비 조절");
  const edge = (await handle.boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x - 80, edge.y + edge.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await preview.boundingBox())!.width - 352) <= 3).toBe(true);
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator(dock("파일 탐색기")).click();
  await expect(row(page, "문서.pdf")).toBeVisible();
  await expect.poll(async () => Math.abs((await preview.boundingBox())!.width - 352) <= 3).toBe(true);

  // PDF는 첫 쪽을 그리고 쪽수를 보인다.
  await row(page, "문서.pdf").click();
  await expect(page.locator(".files-preview-pdf")).toHaveAttribute("data-status", "ready");
  await expect(page.locator(".files-preview-pages")).toHaveText("1쪽");
  expect(await page.locator(".files-preview-pdf canvas").evaluate((canvas) => (canvas as HTMLCanvasElement).width > 0)).toBe(true);
  await expect(page.locator(".files-preview")).toContainText("PDF 문서");

  // 그림을 두 번 누르면 뷰어 창이 열리고, 같은 폴더의 그림을 오간다.
  await row(page, "그림.png").dblclick();
  const viewer = page.locator(win("viewer"));
  await expect(viewer).toHaveAttribute("data-focused", "");
  await expect(viewer.locator(".window-title")).toHaveText("그림.png");
  await expect(viewer.locator(".viewer-image-box")).toHaveAttribute("data-ready", "");
  await expect(viewer.locator(".viewer-status")).toContainText("1 × 1");
  await expect(viewer.locator(".viewer-count")).toHaveText("1 / 2");
  await expect(viewer.locator(".viewer-zoom")).toHaveText("100%");
  await viewer.getByRole("button", { name: "확대" }).click();
  await expect(viewer.locator(".viewer-zoom")).toHaveText("125%");
  await viewer.getByRole("button", { name: "배율. 누르면 창에 맞춤" }).click();
  await expect(viewer.locator(".viewer-zoom")).toHaveText("100%");
  await page.keyboard.press("ArrowRight");
  await expect(viewer.locator(".window-title")).toHaveText("그림2.png");
  await expect(viewer.locator(".viewer-count")).toHaveText("2 / 2");
  await expect(viewer.getByRole("button", { name: "다음 파일" })).toBeDisabled();

  // Markdown은 서식으로 보이고 원문으로 바꿀 수 있다. Esc는 뷰어를 닫는다.
  await page.locator(dock("파일 탐색기")).click();
  await row(page, "안내.md").dblclick();
  await expect(viewer.locator(".window-title")).toHaveText("안내.md");
  await expect(viewer.locator(".viewer-prose h1")).toHaveText("안내");
  await expect(viewer.locator(".viewer-prose strong")).toHaveText("굵게");
  await expect(viewer.locator(".viewer-status")).toContainText("줄 4");
  // 본문은 고정 폭이 아니라 창을 넓히면 함께 넓어진다.
  const proseWidth = async () => (await viewer.locator(".viewer-prose").boundingBox())!.width;
  const narrow = await proseWidth();
  await viewer.locator(".window-title").dblclick();
  await expect.poll(proseWidth).toBeGreaterThan(narrow + 100);
  // 최대화 애니메이션 중에는 두 폭을 잰 사이에도 창이 커지므로, 애니메이션이 멎어 맞아질 때까지 다시 잰다.
  await expect.poll(async () => Math.abs((await proseWidth()) - (await viewer.locator(".viewer-document").evaluate((node) => node.clientWidth)))).toBeLessThanOrEqual(1);
  await viewer.locator(".window-title").dblclick();
  await viewer.getByRole("radio", { name: "원문" }).click();
  await expect(viewer.locator(".viewer-source")).toContainText("# 안내");
  await viewer.locator(".viewer-stage").focus();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  // 미리 보기의 `뷰어로 열기`도 같은 창을 연다.
  await row(page, "보고서.txt").click();
  await page.locator(".files-preview").getByRole("button", { name: "뷰어로 열기" }).click();
  await expect(viewer.locator(".window-title")).toHaveText("보고서.txt");
  await expect(viewer.locator(".viewer-source")).toContainText("첫 줄 내용");
  // 소스 코드는 줄 번호와 구문 색이 붙고, 여러 줄 주석도 줄마다 색이 이어진다.
  await page.locator(dock("파일 탐색기")).click();
  await row(page, "예제.ts").dblclick();
  await expect(viewer.locator(".window-title")).toHaveText("예제.ts");
  const code = viewer.locator(".viewer-code");
  await expect(code).toHaveAttribute("data-language", "typescript");
  await expect(code.locator(".viewer-line")).toHaveCount(5);
  await expect(code.locator(".viewer-line").first().locator(".hljs-keyword").first()).toHaveText("const");
  await expect(code.locator(".viewer-line").nth(1).locator(".hljs-comment")).toHaveText("/* 여러 줄");
  await expect(code.locator(".viewer-line").nth(2).locator(".hljs-comment")).toHaveText("   주석 */");
  await expect(viewer.locator(".viewer-status")).toContainText("TypeScript · 줄 5");
  await expect(code).toHaveAttribute("style", /--gutter: 2ch/);
  expect(await code.locator(".viewer-line .hljs-keyword").first().evaluate((el) => getComputedStyle(el).color)).not.toBe(await code.locator(".viewer-line .hljs-comment").first().evaluate((el) => getComputedStyle(el).color));
  await viewer.getByRole("button", { name: "줄 바꿈" }).click();
  await expect(code).not.toHaveAttribute("data-wrap", "");
  expect(errors).toEqual([]);
});

test("파일 탐색기: 미리 보기 창을 연 채 항목이 창보다 많으면 목록 안에서 스크롤되고 열 머리·상태 줄은 제자리에 있다", async ({ page }) => {
  const disk = await openFolder(page);
  for (let index = 1; index <= 120; index += 1) writeFileSync(path.join(disk, `보고 ${String(index).padStart(3, "0")}.html`), "<p>x</p>");
  await page.getByRole("button", { name: "새로 고침" }).click();
  await expect(page.locator(".files-status")).toContainText("항목 124개");
  await expect(page.locator(".files-preview-split")).toBeVisible();
  const files = page.locator(win("files"));
  const list = files.locator(".files-list");
  const columns = files.locator(".files-columns");
  const content = files.locator(".files-preview-split .files-main");
  // 내용 영역이 목록 높이만큼 분할 패널 밖으로 늘어나지 않고, 목록 자체가 넘친다.
  const [split, main] = await Promise.all([files.locator(".files-preview-split").boundingBox(), content.boundingBox()]);
  expect(main!.y + main!.height).toBeLessThanOrEqual(split!.y + split!.height + 1);
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight + 200)).toBe(true);
  const header = (await columns.boundingBox())!.y;
  // 휠로 목록 끝까지 내려가고, 열 머리는 그 자리에 남는다.
  await list.hover();
  await page.mouse.wheel(0, 20000);
  await expect.poll(() => list.evaluate((el) => Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight - 1)).toBe(true);
  expect((await columns.boundingBox())!.y).toBe(header);
  // 마지막 항목을 골라도 패널이 밀려 열 머리·상태 줄이 가려지지 않는다.
  await row(page, "보고 120.html").click();
  await expect(row(page, "보고 120.html")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(4);
  await page.keyboard.press("End");
  await expect.poll(() => list.evaluate((el) => el.scrollTop > 200)).toBe(true);
  expect((await columns.boundingBox())!.y).toBe(header);
  expect(await files.locator(".files-preview-split .split-pane").first().evaluate((el) => el.scrollTop)).toBe(0);
  await expect(files.locator(".files-status")).toBeInViewport();
});

test("뷰어: 글·코드를 고쳐 원래 인코딩·줄 끝으로 저장하고, 바뀐 파일·저장 안 한 변경은 묻는다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const disk = await openFolder(page);
  const source = path.join(disk, "예제.ts");
  writeFileSync(source, "const a = 1;\r\nexport default a;\r\n");
  await page.getByRole("button", { name: "새로 고침" }).click();
  await row(page, "예제.ts").dblclick();
  const viewer = page.locator(win("viewer"));
  await expect(viewer.locator(".viewer-code")).toContainText("export default a;");
  await viewer.getByRole("button", { name: "편집" }).click();
  const input = viewer.getByRole("textbox", { name: "내용 편집" });
  await expect(input).toBeFocused();
  await expect(viewer.locator(".viewer-status")).toContainText("편집 중");
  await expect(viewer.locator(".viewer-status")).toContainText("UTF-8 · CRLF");
  // 투명한 입력칸의 글자 자리가 아래 색 입힌 코드의 글자 자리와 겹친다.
  const offset = await viewer.locator(".viewer-edit").evaluate((edit) => {
    const area = edit.querySelector("textarea")!, text = edit.querySelector<HTMLElement>(".viewer-text")!;
    const areaStyle = getComputedStyle(area), textStyle = getComputedStyle(text);
    return { x: area.getBoundingClientRect().left + parseFloat(areaStyle.paddingLeft) - (text.getBoundingClientRect().left + parseFloat(textStyle.paddingLeft)),
      y: area.getBoundingClientRect().top + parseFloat(areaStyle.paddingTop) - text.getBoundingClientRect().top, height: area.offsetHeight - (edit as HTMLElement).offsetHeight };
  });
  expect(Math.abs(offset.x)).toBeLessThanOrEqual(0.5); expect(Math.abs(offset.y)).toBeLessThanOrEqual(0.5); expect(offset.height).toBe(0);
  // 고치고 Ctrl+S로 저장하면 CRLF가 그대로 남는다.
  await page.keyboard.press("Control+End");
  await page.keyboard.type("// 끝\n");
  await page.keyboard.press("Tab");
  await expect(viewer.locator(".viewer-status")).toContainText("수정됨");
  await expect(viewer.locator(".viewer-edit .viewer-line")).toHaveCount(4);
  await page.keyboard.press("Control+s");
  await expect(viewer.locator(".files-toast")).toContainText("저장했습니다.");
  expect(readFileSync(source, "utf8")).toBe("const a = 1;\r\nexport default a;\r\n// 끝\r\n\t");
  await expect(viewer.getByRole("button", { name: "저장" })).toBeDisabled();
  // 다른 곳에서 바뀐 파일은 덮어쓰기 전에 묻는다.
  writeFileSync(source, "밖에서 고침\r\n");
  await input.press("Backspace");
  await viewer.getByRole("button", { name: "저장" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("다른 곳에서 파일이 바뀌었습니다");
  await dialog.getByRole("button", { name: "취소" }).click();
  expect(readFileSync(source, "utf8")).toBe("밖에서 고침\r\n");
  await viewer.getByRole("button", { name: "저장" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "덮어쓰기" }).click();
  await expect(viewer.locator(".files-toast")).toContainText("저장했습니다.");
  expect(readFileSync(source, "utf8")).toBe("const a = 1;\r\nexport default a;\r\n// 끝\r\n");
  // 저장하지 않은 채 닫으려 하면 묻고, 취소하면 고친 글이 남으며, 버리면 닫힌다.
  await input.press("x");
  await viewer.locator("[data-window-action=close]").click();
  await expect(page.getByRole("alertdialog")).toContainText("저장하지 않은 변경 사항이 있습니다");
  await page.getByRole("alertdialog").getByRole("button", { name: "취소" }).click();
  await expect(input).toHaveValue(/\nx$/);
  await viewer.locator("[data-window-action=close]").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "버리기" }).click();
  await expect(viewer).toHaveCount(0);
  expect(readFileSync(source, "utf8")).toBe("const a = 1;\r\nexport default a;\r\n// 끝\r\n");
  // 편집을 끝내면 서식 보기로 돌아가고, CP949 글도 그 인코딩으로 저장한다.
  const legacy = path.join(disk, "옛 글.txt");
  writeFileSync(legacy, Buffer.from([0xc7, 0xd1, 0xb1, 0xdb, 0x0a]));
  await page.locator(dock("파일 탐색기")).click();
  await page.getByRole("button", { name: "새로 고침" }).click();
  await row(page, "옛 글.txt").dblclick();
  await expect(viewer.locator(".viewer-source")).toContainText("한글");
  await viewer.getByRole("button", { name: "편집" }).click();
  await expect(viewer.locator(".viewer-status")).toContainText("CP949 · LF");
  await page.keyboard.press("Control+End");
  await page.keyboard.type("똠");
  await page.keyboard.press("Control+s");
  await expect(viewer.locator(".files-toast")).toContainText("저장했습니다.");
  expect([...readFileSync(legacy)]).toEqual([0xc7, 0xd1, 0xb1, 0xdb, 0x0a, 0x8c, 0x63]);
  await viewer.getByRole("button", { name: "편집" }).click();
  await expect(viewer.getByRole("textbox", { name: "내용 편집" })).toHaveCount(0);
  await expect(viewer.locator(".viewer-source")).toContainText("한글\n똠");
  expect(errors).toEqual([]);
});

test("파일 탐색기: 목록 머리글 경계를 끌어 열 너비를 바꾸고, 두 번 누르면 기본 너비로 돌아간다", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openFolder(page);
  const header = (key: string) => page.locator(`${win("files")} .files-columns [data-column="${key}"]`);
  const cell = (key: string) => row(page, "보고서.txt").locator(`[data-column="${key}"]`);
  const width = async (locator: ReturnType<typeof header>) => Math.round((await locator.boundingBox())!.width);
  // 포인터 이동은 화면 프레임에 맞춰 전달되므로, 끈 뒤의 너비는 반영될 때까지 기다려 본다.
  const widthOf = (locator: ReturnType<typeof header>) => expect.poll(() => width(locator));
  const start = { modified: await width(header("modified")), kind: await width(header("kind")), name: await width(header("name")) };
  expect(start.modified).toBe(152); expect(start.kind).toBe(136);
  const drag = async (key: string, dx: number) => {
    const handle = header(key).locator(".files-col-resize");
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx / 2, box.y + box.height / 2);
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2);
    await page.mouse.up();
  };
  // 날짜|종류 경계를 오른쪽으로 40px 끌면 날짜 열이 넓어지고 종류 열이 좁아진다. 행 칸도 같이 움직인다.
  await drag("kind", 40);
  await widthOf(header("modified")).toBe(192); await widthOf(header("kind")).toBe(96);
  await widthOf(cell("modified")).toBe(192);
  // 끌기는 정렬을 바꾸지 않는다.
  await expect(header("kind")).not.toHaveAttribute("aria-sort", /.+/);
  // 이름|날짜 경계를 왼쪽으로 끌면 날짜 열이 넓어지고 이름 열이 좁아진다. 종류 열은 그대로다. 이름 열은 120px 아래로는 줄지 않는다.
  await drag("modified", -10);
  await widthOf(header("modified")).toBe(202); await widthOf(header("kind")).toBe(96);
  await widthOf(header("name")).toBe(start.name - 10);
  await drag("modified", -400);
  await widthOf(header("name")).toBe(120);
  const widest = await width(header("modified"));
  expect(widest).toBeGreaterThan(202);
  // 다시 열어도 남는다.
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator(dock("파일 탐색기")).click();
  await expect(row(page, "보고서.txt")).toBeVisible();
  await widthOf(header("modified")).toBe(widest);
  // 경계를 두 번 누르면 모든 열이 기본 너비로 돌아간다.
  await header("kind").locator(".files-col-resize").dblclick();
  await widthOf(header("modified")).toBe(152); await widthOf(header("kind")).toBe(136);
  await expect(header("kind")).not.toHaveAttribute("aria-sort", /.+/);
});

test("파일 탐색기: 오른쪽 클릭으로 복사·잘라내기·붙여넣기·삭제·속성을 한다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const disk = await openFolder(page);
  // 복사한 파일을 폴더 메뉴의 붙여넣기로 그 폴더에 넣는다.
  await row(page, "보고서.txt").click({ button: "right" });
  await page.getByRole("menuitem", { name: "복사", exact: true }).click();
  await expect(page.locator(".files-toast")).toContainText("복사했습니다");
  await row(page, "하위 폴더").click({ button: "right" });
  await page.getByRole("menuitem", { name: "붙여넣기" }).click();
  await expect(page.locator(".files-toast")).toContainText("1개를 붙여 넣었습니다.");
  expect(existsSync(path.join(disk, "하위 폴더", "보고서.txt"))).toBe(true);
  // 같은 폴더에 또 붙여 넣으면 `- 복사본`이 되고 그 항목이 골라진다.
  await page.locator(".files-list").click({ button: "right", position: { x: 200, y: 300 } });
  await page.getByRole("menuitem", { name: "붙여넣기" }).click();
  await expect(row(page, "보고서 - 복사본.txt")).toHaveAttribute("aria-selected", "true");
  // 잘라내기: 흐려지고, 다른 폴더에 붙여 넣으면 옮겨진다.
  await row(page, "보고서 - 복사본.txt").click({ button: "right" });
  await page.getByRole("menuitem", { name: "잘라내기" }).click();
  await expect(row(page, "보고서 - 복사본.txt")).toHaveAttribute("data-cut", "");
  await row(page, "하위 폴더").dblclick();
  await expect(row(page, "안쪽.md")).toBeVisible();
  await page.locator(".files-list").focus();
  await page.keyboard.press("Control+v");
  await expect(page.locator(".files-toast")).toContainText("1개를 옮겼습니다.");
  await expect(row(page, "보고서 - 복사본.txt")).toHaveAttribute("aria-selected", "true");
  expect(existsSync(path.join(disk, "보고서 - 복사본.txt"))).toBe(false);
  // 이름이 겹치는 잘라내기는 그 항목만 건너뛰고 알린다.
  await row(page, "보고서.txt").click();
  await page.keyboard.press("Control+x");
  await page.getByRole("button", { name: "뒤로" }).click();
  await expect(row(page, "그림.png")).toBeVisible();
  await page.locator(".files-list").focus();
  await page.keyboard.press("Control+v");
  await expect(page.locator(".files-toast")).toContainText("같은 이름의 항목이 이미 있습니다.");
  expect(existsSync(path.join(disk, "하위 폴더", "보고서.txt"))).toBe(true);
  // 키보드 복사·붙여넣기
  await row(page, "zeta.log").click();
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect(row(page, "zeta - 복사본.log")).toHaveAttribute("aria-selected", "true");
  // 삭제는 확인 창을 거친다. 취소하면 그대로다.
  await row(page, "zeta - 복사본.log").click({ button: "right" });
  await page.getByRole("menuitem", { name: "삭제" }).click();
  const confirm = page.locator(".confirm-dialog");
  await expect(confirm).toContainText("zeta - 복사본.log");
  await confirm.getByRole("button", { name: "취소" }).click();
  await expect(confirm).toHaveCount(0);
  expect(existsSync(path.join(disk, "zeta - 복사본.log"))).toBe(true);
  await page.locator(".files-list").focus();
  await page.keyboard.press("Delete");
  await confirm.locator("[data-variant=destructive]").click();
  await expect(page.locator(".files-toast")).toContainText(process.platform === "win32" ? "휴지통으로 옮겼습니다." : "삭제했습니다.");
  await expect(row(page, "zeta - 복사본.log")).toHaveCount(0);
  expect(existsSync(path.join(disk, "zeta - 복사본.log"))).toBe(false);
  // 속성 창: 종류·위치·크기·날짜. 폴더는 안에 든 항목을 센다.
  await row(page, "그림.png").click({ button: "right" });
  await page.getByRole("menuitem", { name: "속성" }).click();
  const properties = page.locator(".properties-dialog");
  await expect(properties.locator(".properties-title")).toHaveText("그림.png");
  await expect(properties).toContainText("PNG 이미지");
  await expect(properties).toContainText(disk);
  await expect(properties).toContainText(`${PNG.length} 바이트`);
  await expect(properties).toContainText("수정한 날짜");
  await properties.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(properties).toHaveCount(0);
  await row(page, "하위 폴더").click();
  await page.locator(".files-list").focus();
  await page.keyboard.press("Alt+Enter");
  await expect(properties.locator(".properties-title")).toHaveText("하위 폴더");
  await expect(properties).toContainText("파일 3개, 폴더 0개");
  await page.keyboard.press("Escape");
  await expect(properties).toHaveCount(0);
  // 미리 보기 단추로도 속성이 열린다.
  await page.locator(".files-preview").getByRole("button", { name: "속성" }).click();
  await expect(properties.locator(".properties-title")).toHaveText("하위 폴더");
  expect(errors).toEqual([]);
});

test("파일 탐색기: 여럿을 고르면 체크 모드가 되어 맨 왼쪽 체크 상자 열이 열리고, 그냥 눌러도 넣고 빼며, 고른 묶음을 복사·삭제한다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const disk = await openFolder(page);
  const main = page.locator(`${win("files")} .files-main`);
  const picked = page.locator(`${win("files")} [role=option][aria-selected=true]`);
  const checkOf = (name: string) => row(page, name).locator(".files-check");
  const headerCheck = page.locator(`${win("files")} .files-columns .files-check`);
  const nameX = async () => Math.round((await row(page, "보고서.txt").locator(".files-cell-name").boundingBox())!.x);
  await expect(page.locator(".files-list")).toHaveAttribute("aria-multiselectable", "true");
  // 하나만 고르면 체크 상자 열이 닫혀 있다.
  await row(page, "하위 폴더").click();
  await expect(picked).toHaveCount(1);
  await expect(main).not.toHaveAttribute("data-checking", /.*/);
  await expect(checkOf("하위 폴더")).toBeHidden();
  await expect(headerCheck).toBeHidden();
  const closed = await nameX();
  // Ctrl+클릭으로 더하면 체크 모드: 열이 벌어지며 칸들이 오른쪽으로 26px 밀리고, 고른 행만 체크된다.
  await row(page, "그림.png").click({ modifiers: ["Control"] });
  await expect(picked).toHaveCount(2);
  await expect(main).toHaveAttribute("data-checking", "");
  await expect(checkOf("보고서.txt")).toBeVisible();
  await expect(headerCheck).toBeVisible();
  await expect.poll(nameX).toBe(closed + 26);
  await expect(checkOf("그림.png")).toHaveAttribute("data-checked", "");
  await expect(checkOf("보고서.txt")).not.toHaveAttribute("data-checked", /.*/);
  const box = (await checkOf("보고서.txt").boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(await nameX());
  // 머리글 열도 체크 상자 열만큼 밀려 행 칸과 맞는다.
  const header = (await page.locator(`${win("files")} .files-columns [data-column="name"]`).boundingBox())!;
  expect(Math.round(header.x)).toBe(await nameX());
  await expect(page.locator(".files-status")).toContainText("2개 선택됨");
  await expect(page.locator(".files-preview")).toContainText("항목 2개");
  await expect(page.locator(".files-preview")).toContainText("폴더 1개 · 파일 1개");
  // 체크 모드에서는 그냥 눌러도 그 항목만 넣고 뺀다. 고른 항목을 다시 누르면 체크만 풀리고 모드는 남는다.
  await row(page, "보고서.txt").click();
  await expect(picked).toHaveCount(3);
  await row(page, "그림.png").click();
  await expect(picked).toHaveCount(2);
  await expect(row(page, "그림.png")).toHaveAttribute("aria-selected", "false");
  await checkOf("하위 폴더").click();
  await expect(picked).toHaveCount(1);
  await expect(main).toHaveAttribute("data-checking", "");
  // 체크 상자를 두 번 눌러도 열리지 않고 체크도 그대로다.
  await checkOf("하위 폴더").dblclick();
  await expect(row(page, "그림.png")).toBeVisible();
  await expect(row(page, "하위 폴더")).toHaveAttribute("aria-selected", "false");
  // 남은 체크를 풀면 체크 모드가 끝나고 열이 닫힌다.
  await row(page, "보고서.txt").click();
  await expect(picked).toHaveCount(0);
  await expect(main).not.toHaveAttribute("data-checking", /.*/);
  await expect(checkOf("보고서.txt")).toBeHidden();
  await expect.poll(nameX).toBe(closed);
  // 빈 곳을 누르면 모두 풀리고 체크 모드가 끝난다.
  await row(page, "하위 폴더").click();
  await row(page, "zeta.log").click({ modifiers: ["Control"] });
  await expect(main).toHaveAttribute("data-checking", "");
  await page.locator(".files-list").click({ position: { x: 200, y: 300 } });
  await expect(picked).toHaveCount(0);
  await expect(main).not.toHaveAttribute("data-checking", /.*/);

  // Shift+클릭은 기준 항목부터 범위다. 체크 모드에서는 Shift 범위도 더해 기존 체크를 풀지 않는다.
  await row(page, "하위 폴더").click();
  await row(page, "보고서.txt").click({ modifiers: ["Shift"] });
  await expect(picked).toHaveCount(3);
  await expect(row(page, "zeta.log")).toHaveAttribute("aria-selected", "false");
  await row(page, "하위 폴더").click();
  await expect(picked).toHaveCount(2);
  await row(page, "그림.png").click({ modifiers: ["Shift"] });
  await expect(picked).toHaveCount(3);
  await expect(row(page, "보고서.txt")).toHaveAttribute("aria-selected", "true");
  // 키보드: Shift+화살표·End로 범위, Esc로 모두 풀기, Ctrl+A로 모두 선택
  await page.keyboard.press("Escape");
  await expect(main).not.toHaveAttribute("data-checking", /.*/);
  await row(page, "그림.png").click();
  await page.keyboard.press("Shift+ArrowDown");
  await expect(picked).toHaveCount(2);
  await page.keyboard.press("Shift+End");
  await expect(picked).toHaveCount(3);
  await expect(row(page, "하위 폴더")).toHaveAttribute("aria-selected", "false");
  await expect(page.locator(".files-list")).toHaveAttribute("aria-activedescendant", (await row(page, "zeta.log").getAttribute("id"))!);
  await page.keyboard.press("Escape");
  await expect(picked).toHaveCount(0);
  await expect(checkOf("zeta.log")).toBeHidden();
  await page.keyboard.press("Control+a");
  await expect(picked).toHaveCount(4);
  // 머리글의 체크 상자는 모두 고르면 체크, 일부면 가로줄이다. 누르면 모두 풀고, 일부일 때 누르면 모두 고른다.
  const all = page.getByRole("checkbox", { name: "모두 선택" });
  await expect(all).toHaveAttribute("aria-checked", "true");
  await all.click();
  await expect(picked).toHaveCount(0);
  await row(page, "그림.png").click();
  await row(page, "zeta.log").click({ modifiers: ["Control"] });
  await expect(all).toHaveAttribute("aria-checked", "mixed");

  // 고른 둘을 복사해 폴더 메뉴로 붙여 넣는다.
  await page.keyboard.press("Control+c");
  await expect(page.locator(".files-toast")).toContainText("항목 2개를 복사했습니다.");
  await row(page, "하위 폴더").click({ button: "right" });
  await expect(picked).toHaveCount(1);
  await page.getByRole("menuitem", { name: "붙여넣기" }).click();
  await expect(page.locator(".files-toast")).toContainText("2개를 붙여 넣었습니다.");
  expect(existsSync(path.join(disk, "하위 폴더", "그림.png"))).toBe(true);
  expect(existsSync(path.join(disk, "하위 폴더", "zeta.log"))).toBe(true);
  // 지금 폴더에 붙여 넣으면 붙여 넣은 항목이 모두 골라진다.
  await page.locator(".files-list").focus();
  await page.keyboard.press("Control+v");
  await expect(row(page, "그림 - 복사본.png")).toHaveAttribute("aria-selected", "true");
  await expect(row(page, "zeta - 복사본.log")).toHaveAttribute("aria-selected", "true");
  await expect(picked).toHaveCount(2);
  // 고른 묶음 안에서 오른쪽 클릭하면 묶음을 그대로 두고 묶음 메뉴가 열린다.
  await row(page, "zeta - 복사본.log").click({ button: "right" });
  await expect(picked).toHaveCount(2);
  await expect(page.getByRole("menu")).toContainText("항목 2개");
  await page.getByRole("menuitem", { name: "삭제" }).click();
  const confirm = page.locator(".confirm-dialog");
  await expect(confirm).toContainText("항목 2개를");
  await confirm.locator("[data-variant=destructive]").click();
  await expect(page.locator(".files-toast")).toContainText(process.platform === "win32" ? "항목 2개를 휴지통으로 옮겼습니다." : "항목 2개를 삭제했습니다.");
  await expect(row(page, "그림 - 복사본.png")).toHaveCount(0);
  await expect(row(page, "zeta - 복사본.log")).toHaveCount(0);
  expect(existsSync(path.join(disk, "그림 - 복사본.png"))).toBe(false);
  expect(existsSync(path.join(disk, "zeta - 복사본.log"))).toBe(false);

  // 아이콘 보기에서도 여럿을 고르면 그림 왼쪽 위에 체크 상자가 나온다.
  await page.getByRole("radio", { name: "아이콘 보기" }).click();
  const tile = (name: string) => page.locator(".files-tile", { hasText: name });
  await tile("그림.png").click();
  await expect(tile("zeta.log").locator(".files-check")).toBeHidden();
  await tile("보고서.txt").click({ modifiers: ["Control"] });
  await expect(tile("zeta.log").locator(".files-check")).toBeVisible();
  await expect(tile("보고서.txt").locator(".files-check")).toHaveAttribute("data-checked", "");
  expect(errors).toEqual([]);
});

test("파일 탐색기: 오른쪽 클릭으로 새 폴더를 만들어 바로 이름을 짓고, 파일·폴더 이름을 바꾼다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const disk = await openFolder(page);
  const list = page.locator(".files-list");
  const rename = page.locator(`${win("files")} .files-rename`);
  const selection = () => rename.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]);
  // 빈 곳 메뉴의 새 폴더: `새 폴더`가 생기고, 이름이 모두 골라진 입력으로 바뀐다. 치고 Enter면 그 이름이 된다.
  await list.click({ button: "right", position: { x: 200, y: 300 } });
  await page.getByRole("menuitem", { name: "새 폴더" }).click();
  await expect(rename).toBeFocused();
  await expect(rename).toHaveValue("새 폴더");
  expect(await selection()).toEqual([0, 4]);
  expect(existsSync(path.join(disk, "새 폴더"))).toBe(true);
  await page.keyboard.type("자료");
  await page.keyboard.press("Enter");
  await expect(rename).toHaveCount(0);
  await expect(row(page, "자료")).toHaveAttribute("aria-selected", "true");
  await expect(list).toBeFocused();
  expect(existsSync(path.join(disk, "자료"))).toBe(true);
  expect(existsSync(path.join(disk, "새 폴더"))).toBe(false);
  // Esc로 그만두면 `새 폴더`로 남고, 또 만들면 `새 폴더 (2)`다.
  for (const name of ["새 폴더", "새 폴더 (2)"]) {
    await list.click({ button: "right", position: { x: 200, y: 300 } });
    await page.getByRole("menuitem", { name: "새 폴더" }).click();
    await expect(rename).toHaveValue(name);
    await page.keyboard.press("Escape");
    await expect(rename).toHaveCount(0);
    await expect(row(page, name).first()).toHaveAttribute("aria-selected", "true");
  }
  expect(existsSync(path.join(disk, "새 폴더 (2)"))).toBe(true);

  // 파일: 확장자 앞까지만 골라져 있어 바로 치면 확장자가 남는다. Backspace·글자는 목록으로 새지 않는다(상위 폴더·이름 찾기 없음).
  await row(page, "보고서.txt").click({ button: "right" });
  await page.getByRole("menuitem", { name: "이름 바꾸기" }).click();
  await expect(rename).toBeFocused();
  expect(await selection()).toEqual([0, 3]);
  await page.keyboard.type("주간 보고");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("고서");
  await page.keyboard.press("Enter");
  await expect(row(page, "주간 보고서.txt")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".files-crumb[aria-current=location]")).toHaveText("둘러보기");
  expect(readFileSync(path.join(disk, "주간 보고서.txt"), "utf8")).toBe("첫 줄 내용\n둘째 줄\n");
  // F2로도 바꾼다. 같은 이름·못 쓰는 글자는 알리고 입력이 남으며, Esc면 원래 이름 그대로다.
  await page.keyboard.press("F2");
  await expect(rename).toHaveValue("주간 보고서.txt");
  await rename.fill("zeta.log");
  await page.keyboard.press("Enter");
  await expect(page.locator(".files-toast")).toContainText("같은 이름의 항목이 이미 있습니다.");
  await expect(rename).toBeFocused();
  await rename.fill("a:b.txt");
  await page.keyboard.press("Enter");
  await expect(page.locator(".files-toast")).toContainText("다음 문자는 쓸 수 없습니다");
  await page.keyboard.press("Escape");
  await expect(rename).toHaveCount(0);
  await expect(row(page, "주간 보고서.txt")).toBeVisible();
  expect(existsSync(path.join(disk, "zeta.log"))).toBe(true);

  // 폴더: 이름 전체가 골라져 있고, 다른 항목을 누르면 그대로 바뀌며 누른 항목이 골라진다. 즐겨찾기도 새 경로를 따라간다.
  await row(page, "하위 폴더").click({ button: "right" });
  await page.getByRole("menuitem", { name: "즐겨찾기에 추가" }).click();
  await row(page, "하위 폴더").click({ button: "right" });
  await page.getByRole("menuitem", { name: "이름 바꾸기" }).click();
  expect(await selection()).toEqual([0, 5]);
  await page.keyboard.type("묶음");
  await row(page, "그림.png").click();
  await expect(row(page, "묶음")).toBeVisible();
  await expect(row(page, "그림.png")).toHaveAttribute("aria-selected", "true");
  expect(existsSync(path.join(disk, "묶음", "안쪽.md"))).toBe(true);
  const favorites = await page.evaluate(() => JSON.parse(localStorage.getItem("relay-files-v1")!).favorites as string[]);
  expect(favorites).toContain(path.join(disk, "묶음"));
  expect(favorites).not.toContain(path.join(disk, "하위 폴더"));

  // 아이콘 보기에서도 이름 자리에 입력이 뜬다.
  await page.getByRole("radio", { name: "아이콘 보기" }).click();
  await page.locator(".files-tile", { hasText: "zeta.log" }).click();
  await page.keyboard.press("F2");
  await expect(page.locator(".files-tile .files-rename")).toHaveValue("zeta.log");
  await page.keyboard.press("Escape");
  await expect(rename).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("파일 탐색기: 트리의 우클릭·F2로 폴더 이름을 바꾸고 현재 위치·이력·즐겨찾기·클립보드가 따라간다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const disk = await openFolder(page);
  const tree = page.locator(".files-tree");
  const node = (name: string) => tree.locator(`[role=treeitem][data-node=folder][aria-label="${name}"]`);
  const treeRow = (name: string) => node(name).locator(":scope > .tree-row");
  const rename = tree.locator(".files-rename");
  const prefs = () => page.evaluate(() => JSON.parse(localStorage.getItem("relay-files-v1")!));
  await node("둘러보기").locator(":scope > .tree-row .tree-chevron").click();
  await expect(node("하위 폴더")).toBeVisible();
  await row(page, "하위 폴더").click();
  await page.keyboard.press("Control+c");
  await treeRow("하위 폴더").click({ button: "right" });
  await page.getByRole("menuitem", { name: "즐겨찾기에 추가" }).click();

  // 트리 메뉴에서 이름 입력. 폴더 이름 전체가 선택되며 Enter 뒤 같은 트리 항목으로 초점이 돌아온다.
  await treeRow("하위 폴더").click({ button: "right" });
  await page.getByRole("menuitem", { name: "이름 바꾸기" }).click();
  await expect(rename).toBeFocused();
  expect(await rename.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 5]);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await shot(page, "tree-rename");
  await rename.fill("하위 변경");
  await page.keyboard.press("Enter");
  await expect(rename).toHaveCount(0);
  await expect(node("하위 변경")).toBeFocused();
  await expect(row(page, "하위 변경")).toBeVisible();
  expect(existsSync(path.join(disk, "하위 변경", "안쪽.md"))).toBe(true);
  expect((await prefs()).favorites).toContain(path.join(disk, "하위 변경"));
  // 이름 바꾸기 전에 복사해 둔 폴더도 새 경로에서 복사된다.
  await page.locator(".files-list").focus();
  await page.keyboard.press("Control+v");
  await expect(row(page, "하위 변경 - 복사본")).toBeVisible();
  expect(existsSync(path.join(disk, "하위 변경 - 복사본", "안쪽.md"))).toBe(true);

  // 트리에서 폴더를 클릭해 열고 F2. 현재 폴더가 바뀌어도 본문은 그대로 이어지고 트리에 초점이 남는다.
  await treeRow("하위 변경").click();
  await expect(row(page, "안쪽.md")).toBeVisible();
  await expect(node("하위 변경")).toBeFocused();
  await page.keyboard.press("F2");
  await expect(rename).toHaveValue("하위 변경");
  // 한글 조합 중의 Enter는 이름 변경을 확정하지 않는다.
  await rename.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
  await expect(rename).toBeFocused();
  await rename.fill("열린 폴더");
  // 백신처럼 다른 프로그램이 방금 만든 폴더를 잠깐 쥐고 있으면 Windows가 거절하고, 이름 칸은 적은 그대로 열려 있다. 사람처럼 다시 누른다.
  await expect(async () => {
    if (await rename.isVisible()) await rename.press("Enter");
    await expect(page.locator(".files-crumb[aria-current=location]")).toHaveText("열린 폴더", { timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
  await expect(row(page, "안쪽.md")).toBeVisible();
  await expect(node("열린 폴더")).toBeFocused();

  // 상위 폴더를 바꾸면 현재 하위 경로·펼친 트리·뒤로/앞으로 이력까지 새 경로를 따른다.
  await treeRow("둘러보기").click({ button: "right" });
  await page.getByRole("menuitem", { name: "이름 바꾸기" }).click();
  await rename.fill("자료함");
  await page.keyboard.press("Enter");
  const moved = path.join(path.dirname(disk), "자료함");
  await expect.poll(async () => (await prefs()).location).toBe(path.join(moved, "열린 폴더"));
  await expect(node("자료함")).toBeFocused();
  await expect(row(page, "안쪽.md")).toBeVisible();
  expect(existsSync(path.join(moved, "열린 폴더", "안쪽.md"))).toBe(true);
  expect(existsSync(disk)).toBe(false);
  expect((await prefs()).favorites).toContain(path.join(moved, "열린 폴더"));
  await page.getByRole("button", { name: "뒤로", exact: true }).click();
  await expect(page.locator(".files-crumb[aria-current=location]")).toHaveText("자료함");
  await expect(row(page, "열린 폴더")).toBeVisible();
  await page.getByRole("button", { name: "앞으로", exact: true }).click();
  await expect(row(page, "안쪽.md")).toBeVisible();

  // 즐겨찾기 쪽에서도 F2. 중복·잘못된 이름은 입력을 유지하고, Esc면 취소한다.
  const favorite = tree.locator('[data-node=favorite][aria-label="열린 폴더"]');
  await favorite.focus();
  await page.keyboard.press("F2");
  await rename.fill("하위 변경 - 복사본");
  await page.keyboard.press("Enter");
  await expect(page.locator(".files-toast")).toContainText("같은 이름의 항목이 이미 있습니다");
  await expect(rename).toBeFocused();
  await rename.fill("a:b");
  await page.keyboard.press("Enter");
  await expect(page.locator(".files-toast")).toContainText("다음 문자는 쓸 수 없습니다");
  await page.keyboard.press("Escape");
  await expect(rename).toHaveCount(0);
  await expect(favorite).toBeFocused();
  expect(existsSync(path.join(moved, "열린 폴더"))).toBe(true);
  await page.keyboard.press("F2");
  await rename.fill("즐겨찾기 변경");
  await page.keyboard.press("Enter");
  await expect(tree.locator('[data-node=favorite][aria-label="즐겨찾기 변경"]')).toBeFocused();
  await expect(page.locator(".files-crumb[aria-current=location]")).toHaveText("즐겨찾기 변경");
  expect(existsSync(path.join(moved, "즐겨찾기 변경", "안쪽.md"))).toBe(true);

  // 드라이브와 트리 묶음은 이름 바꾸기를 제공하지 않는다.
  const drive = tree.locator('[data-node=drive]').first();
  await drive.focus();
  await page.keyboard.press("F2");
  await expect(rename).toHaveCount(0);
  await drive.locator(":scope > .tree-row").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "이름 바꾸기" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await tree.locator('[data-node=pc-root]').focus();
  await page.keyboard.press("F2");
  await expect(rename).toHaveCount(0);
  expect(errors).toEqual([]);
});


test("파일 탐색기: 복사·Ctrl+C가 Windows 파일 클립보드를 채워 Shell에 단일·다중 파일을 붙여넣는다", async ({ page, context }) => {
  test.skip(process.platform !== "win32", "Windows 파일 클립보드 통합 검증");
  await realClipboard(context);
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const disk = await openFolder(page);
  await page.unroute("**/api/v1/files/clipboard");
  const toast = page.locator(".files-toast");
  // PowerShell이 뜨는 데 걸리는 시간이다. 제품이 기다리는 한도(src/files의 10초)까지는 함께 기다린다.
  const published = { timeout: 12_000 };
  const copiedText = (target: string) => { try { return readFileSync(target, "utf8"); } catch { return null; } };
  await row(page, "보고서.txt").click({ button: "right" });
  await page.getByRole("menuitem", { name: "복사", exact: true }).click();
  await expect(toast).toContainText("Windows 탐색기에서도 붙여넣을 수 있습니다", published);
  const single = path.join(realpathSync(env.dir), "외부 붙여넣기 한 개");
  mkdirSync(single);
  expect(shellPaste(single)).toEqual({ paths: [path.join(disk, "보고서.txt")], effect: 1 });
  await expect.poll(() => copiedText(path.join(single, "보고서.txt"))).toBe("첫 줄 내용\n둘째 줄\n");

  // 한글·공백·따옴표·달러 문자가 있는 파일과 폴더를 함께 복사한다. 경로는 명령으로 해석되지 않는다.
  const name = "한글 '인용' $().txt";
  writeFileSync(path.join(disk, name), "특수 문자 경로\n");
  await page.getByRole("button", { name: "새로 고침", exact: true }).click();
  await row(page, name).click();
  await row(page, "하위 폴더").click({ modifiers: ["Control"] });
  await page.keyboard.press("Control+c");
  await expect(toast).toContainText("항목 2개를 복사했습니다. Windows 탐색기에서도 붙여넣을 수 있습니다", published);
  const multiple = path.join(realpathSync(env.dir), "외부 붙여넣기 여러 개");
  mkdirSync(multiple);
  const data = shellPaste(multiple);
  expect(data.effect).toBe(1);
  expect(data.paths.sort()).toEqual([path.join(disk, name), path.join(disk, "하위 폴더")].sort());
  await expect.poll(() => copiedText(path.join(multiple, name))).toBe("특수 문자 경로\n");
  await expect.poll(() => copiedText(path.join(multiple, "하위 폴더", "안쪽.md"))).toBe("# 안쪽\n");
  expect(existsSync(path.join(disk, name))).toBe(true);
  expect(existsSync(path.join(disk, "하위 폴더", "안쪽.md"))).toBe(true);

  // 시스템 클립보드 오류는 안내하고, Relay 안의 붙여넣기는 계속 쓸 수 있다.
  await page.route("**/api/v1/files/clipboard", (route) => route.fulfill({ status: 503, json: { error: { message: "Windows 클립보드 사용 중" } } }));
  await page.locator(".files-list").click({ position: { x: 200, y: 320 } });
  await row(page, "zeta.log").click();
  await page.keyboard.press("Control+c");
  await expect(toast).toContainText("Windows 클립보드 사용 중 Relay 안에서는 붙여넣을 수 있습니다");
  await page.keyboard.press("Control+v");
  await expect(row(page, "zeta - 복사본.log")).toBeVisible();
  expect(errors).toEqual([]);
});

test("뷰어: Markdown의 상대 경로 그림은 그 파일 옆에서 읽고, 상대 링크는 뷰어로 열며, GitHub 양식을 그린다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const missing: string[] = []; page.on("response", (response) => { if (response.status() === 404) missing.push(response.url()); });
  const disk = await openFolder(page);
  mkdirSync(path.join(disk, "img"), { recursive: true });
  mkdirSync(path.join(disk, "docs"), { recursive: true });
  writeFileSync(path.join(disk, "img", "dot.png"), PNG);
  writeFileSync(path.join(disk, "README.md"), "# 저장소\n\n![점](img/dot.png)\n\n> [!TIP]\n> 상대 경로 그림\n\n[안내](docs/guide.md)\n\n| 명령 | 설명 |\n| --- | :---: |\n| `build` | 빌드 |\n\n<p align=\"center\"><a href=\"docs/guide.md\">HTML 링크</a></p>\n");
  writeFileSync(path.join(disk, "docs", "guide.md"), "# 안내\n\n[처음으로](../README.md)\n");
  await page.getByRole("button", { name: "새로 고침" }).click();
  await row(page, "README.md").dblclick();
  const viewer = page.locator(win("viewer"));
  await expect(viewer.locator(".viewer-prose h1")).toHaveText("저장소");
  await expect.poll(() => viewer.locator(".viewer-prose img.note-image").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await expect(viewer.locator('.viewer-prose .md-alert[data-alert="tip"]')).toContainText("상대 경로 그림");
  await expect(viewer.locator('.viewer-prose td[align="center"]')).toHaveText("빌드");
  // 상대 링크는 새 창이 아니라 이 뷰어에서 그 파일을 연다.
  await viewer.locator(".viewer-prose a", { hasText: "안내" }).click();
  await expect(viewer.locator(".window-title")).toHaveText("guide.md");
  await viewer.locator(".viewer-prose a", { hasText: "처음으로" }).click();
  await expect(viewer.locator(".window-title")).toHaveText("README.md");
  // 원문 HTML 안의 상대 링크도 같다.
  await viewer.locator('.viewer-prose .md-html p[align="center"] a', { hasText: "HTML 링크" }).click();
  await expect(viewer.locator(".window-title")).toHaveText("guide.md");
  expect(page.context().pages()).toHaveLength(1);
  expect(missing).toEqual([]);
  expect(errors).toEqual([]);
});

test("파일 탐색기: 창 크기를 줄이면 미리 보기 패널·경계가 함께 감춰져 빈 틈이 생기지 않고, 상단바도 겹치지 않는다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await openFolder(page);
  const files = page.locator(win("files"));
  const handle = files.locator('[data-window-resize-handle="e"]');
  const previewPanel = files.locator("#files-preview-side");
  const previewHandle = files.locator(".files-preview-split > .split-handle");
  const sidePanel = files.locator("#files-side");
  await expect(previewPanel).toBeVisible();

  const resizeBy = async (dx: number) => {
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
  };
  const checkLayout = () => files.evaluate((el) => {
    const rect = (sel: string) => {
      const node = el.querySelector<HTMLElement>(sel);
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
    };
    const frame = rect(".window-frame")!;
    const content = rect(".files-content")!;
    const main = rect(".files-main")!;
    const preview = rect("#files-preview-side");
    const pathBar = rect(".files-path");
    const filter = rect(".files-filter");
    const close = rect('[data-window-action="close"]')!;
    const overlap = Boolean(pathBar && filter && filter.width > 0 && pathBar.left < filter.right && filter.left < pathBar.right && pathBar.top < filter.bottom && filter.top < pathBar.bottom);
    const previewVisible = Boolean(preview && preview.width > 0);
    return {
      frameWidth: Math.round(frame.width),
      gapRight: Math.round(previewVisible ? preview!.left - 1 - main.right : content.right - main.right),
      overlap,
      closeClipped: close.right > frame.right + 1,
    };
  });

  // 미리 보기 기준(54em) 아래로 줄이면 패널과 경계가 함께 사라지고 본문이 내용 폭을 끝까지 채운다.
  await resizeBy(-140);
  await expect(previewPanel).toBeHidden();
  await expect(previewHandle).toBeHidden();
  await expect(sidePanel).toBeVisible();
  expect(await checkLayout()).toMatchObject({ gapRight: 0, overlap: false, closeClipped: false });

  // 창을 중간 폭으로 줄여도 경로 줄과 찾기 칸이 겹치지 않고 빈 틈이 없다.
  await resizeBy(-200);
  await expect(previewPanel).toBeHidden();
  await expect(sidePanel).toBeVisible();
  expect(await checkLayout()).toMatchObject({ gapRight: 0, overlap: false, closeClipped: false });

  // 탐색 창 기준(46em) 아래(최소 너비)까지 줄이면 탐색 창도 숨고 본문이 창 전체 폭을 채운다.
  await resizeBy(-240);
  await expect(sidePanel).toBeHidden();
  await expect(previewPanel).toBeHidden();
  expect(await checkLayout()).toMatchObject({ gapRight: 0, overlap: false, closeClipped: false });

  // 창을 다시 넓히면 탐색 창과 미리 보기가 빈 틈 없이 되돌아온다.
  await resizeBy(580);
  await expect(sidePanel).toBeVisible();
  await expect(previewPanel).toBeVisible();
  await expect(previewHandle).toBeVisible();
  expect(await checkLayout()).toMatchObject({ gapRight: 0, overlap: false, closeClipped: false });

  // 탐색 창 경계를 넓혀 내용 자리가 54em 아래가 되어도 미리 보기 패널이 빈 틈을 남기지 않는다.
  const treeHandle = (await files.locator(".files-layout > .split-handle").boundingBox())!;
  await page.mouse.move(treeHandle.x + treeHandle.width / 2, treeHandle.y + treeHandle.height / 2);
  await page.mouse.down();
  await page.mouse.move(treeHandle.x + 160, treeHandle.y + treeHandle.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(previewPanel).toBeHidden();
  await expect(previewHandle).toBeHidden();
  expect(await checkLayout()).toMatchObject({ gapRight: 0, overlap: false, closeClipped: false });
  expect(errors).toEqual([]);
});

