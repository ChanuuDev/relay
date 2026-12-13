// 앱마다 SVG 원본 한 장을 모바일 홈·Dock·Windows 작업 표시줄용 투명 PNG로 내보낸다.
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const icons = new URL("../src/web/public/icons/", import.meta.url);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 256, height: 256 } });
  for (const name of await readdir(new URL("mobile/", icons))) {
    if (!name.endsWith(".svg") || name === "all-apps.svg") continue;
    await page.goto(new URL("mobile/" + name, icons).href);
    const path = fileURLToPath(new URL(name.replace(".svg", ".png"), icons));
    await page.screenshot({ path, omitBackground: true });
  }
} finally {
  await browser.close();
}
