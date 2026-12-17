// B4 Azure 06에서 웹·Windows 공용 아이콘과 주황색 시험 아이콘을 출력한다: node scripts/mobile-brand-icons.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const icons = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "web", "public", "icons");
const COBALT = "#143ED7", WHITE = "#FFFFFF", CYAN = "#66D9FF", ORANGE = "#EA580C", SAND = "#FFD9A8";
// 두 말풍선 심볼. 260 × 292 기준 윤곽선(05-symbol.svg와 같다).
const TOP = "M38 165 C13 150 0 127 0 99 C0 57 38 11 72 1 C74.6 0.3 76.8 0 78.6 0 C83.7 0 85.5 2.8 84 8 L79 26 C77 33 80 35 87 35 H190 C219 35 239 53 239 77 C239 99 224 114 200 120 C169 128 108 139 66 152 C54 155.5 46 160 38 165 Z";
const BOTTOM = "M226 127 C249 143 260 164 260 189 C260 229 225 274 190 289 C184.9 291.1 180.7 292 177.5 292 C171.3 292 168.7 288.6 170 284 L176 261 C177.5 255 175 251 168 251 H74 C46 251 28 235 28 212 C28 190 44 175 72 168 C107 159 167 147 199 138 C211 134.5 220 131 226 127 Z";
const W = 260, H = 292;

/** 한 변이 1인 칸에서 심볼의 높이를 height로 맞춰 가운데에 둔다. */
const symbol = (height, top, bottom) => {
  const scale = height / H, width = W * scale;
  return `<g transform="translate(${(1 - width) / 2} ${(1 - height) / 2}) scale(${scale})"><path fill="${top}" fill-rule="evenodd" d="${TOP}"/><path fill="${bottom}" fill-rule="evenodd" d="${BOTTOM}"/></g>`;
};
const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" width="100%" height="100%">${inner}</svg>`;

// 06 앱 아이콘: 184 기준 모서리 반경 42, 심볼 높이 136.
const app = (ground, bottom) => svg(`<rect width="1" height="1" rx="${42 / 184}" fill="${ground}"/>${symbol(136 / 184, WHITE, bottom)}`);
// 마스크용: 바탕을 모서리까지 채우고, 심볼의 바깥 상자가 가운데 지름 80% 원 안에 들게 줄인다. 기기가 어떤 모양으로 잘라도 꼬리가 잘리지 않는다.
const maskable = (ground, bottom) => svg(`<rect width="1" height="1" fill="${ground}"/>${symbol(0.8 * H / Math.hypot(W, H), WHITE, bottom)}`);
// Apple 터치용: iOS가 스스로 모서리를 깎고 투명한 곳을 검게 칠하므로 바탕을 끝까지 채운다.
const apple = (ground, bottom) => svg(`<rect width="1" height="1" fill="${ground}"/>${symbol(136 / 184, WHITE, bottom)}`);
// 알림 배지: Android는 불투명한 곳만 단색으로 쓴다. 심볼만 흰색으로 둔다.
const badge = svg(symbol(0.88, WHITE, WHITE));

const set = (folder, ground, bottom) => [
  [`${folder}/app-192.png`, app(ground, bottom), 192], [`${folder}/app-512.png`, app(ground, bottom), 512],
  [`${folder}/maskable-192.png`, maskable(ground, bottom), 192], [`${folder}/maskable-512.png`, maskable(ground, bottom), 512],
  [`${folder}/apple-touch-180.png`, apple(ground, bottom), 180],
];
const files = [...set("mobile", COBALT, CYAN), ["mobile/badge-96.png", badge, 96], ...set("stage", ORANGE, SAND)];

for (const folder of ["mobile", "stage"]) mkdirSync(path.join(icons, folder), { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  async function render(image, size) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${image}`);
    const png = await page.screenshot({ omitBackground: true });
    await page.close();
    return png;
  }
  for (const [name, image, size] of files) {
    writeFileSync(path.join(icons, name), await render(image, size));
    console.log(`${name} ${size}x${size}`);
  }
  const logo = app(COBALT, CYAN);
  writeFileSync(path.join(icons, "../icon.svg"), logo + "\n");
  // Windows 실행 파일·설치 프로그램과 /favicon.ico에서 같은 크기별 PNG를 사용한다.
  const sizes = [256, 64, 48, 32, 24, 16];
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  const frames = [];
  let offset = header.length;
  for (const size of sizes) {
    const frame = await render(logo, size);
    const entry = 6 + 16 * frames.length;
    header[entry] = header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(frame.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    frames.push(frame);
    offset += frame.length;
  }
  writeFileSync(path.join(icons, "../favicon.ico"), Buffer.concat([header, ...frames]));
} finally { await browser.close(); }
