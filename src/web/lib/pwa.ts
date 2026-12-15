import { MENU_BAR_HEIGHT } from "./app-config";
import { BROWSER_SW, browserMode } from "./browser-mode";
import { followInstall } from "./install";

/** 설치한 앱이 제목 표시줄 자리를 쓰는 Window Controls Overlay. 표준 DOM 타입에는 아직 없다. */
interface TitlebarOverlay extends EventTarget {
  readonly visible: boolean;
  getTitlebarAreaRect(): DOMRect;
}

const titlebarOverlay = () => (navigator as Navigator & { windowControlsOverlay?: TitlebarOverlay }).windowControlsOverlay;

/** 메뉴바 높이. 설치한 앱이 제목 표시줄 자리를 쓰면 창 조작 버튼 높이에 맞춘다. */
export function menuBarHeight() {
  if (document.documentElement.dataset.titlebar === "tauri") return 32;
  const overlay = titlebarOverlay();
  return overlay?.visible ? Math.max(MENU_BAR_HEIGHT, Math.round(overlay.getTitlebarAreaRect().height)) : MENU_BAR_HEIGHT;
}

/** 제목 표시줄 영역을 CSS 변수로 옮긴다. 메뉴바는 이 값으로 높이를 맞추고 창 조작 버튼 자리를 비운다. */
function applyTitlebar() {
  const root = document.documentElement;
  if (root.dataset.titlebar === "tauri") return;
  const overlay = titlebarOverlay();
  if (!overlay?.visible) {
    delete root.dataset.titlebar;
    for (const name of ["--menubar-height", "--titlebar-left", "--titlebar-right"]) root.style.removeProperty(name);
    return;
  }
  const area = overlay.getTitlebarAreaRect();
  root.dataset.titlebar = "overlay";
  root.style.setProperty("--menubar-height", `${menuBarHeight()}px`);
  root.style.setProperty("--titlebar-left", `${Math.max(0, Math.round(area.x))}px`);
  root.style.setProperty("--titlebar-right", `${Math.max(0, Math.round(window.innerWidth - area.x - area.width))}px`);
}

type Rgba = [number, number, number, number];
let scratch: CanvasRenderingContext2D | null = null;

/** CSS 색을 [r, g, b, a]로 읽는다. 캔버스가 hex·rgb() 표기를 한 가지로 맞춰 준다. */
function rgba(value: string): Rgba | null {
  scratch ??= document.createElement("canvas").getContext("2d");
  if (!scratch || !value.trim()) return null;
  scratch.fillStyle = value.trim();
  const style = String(scratch.fillStyle);
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(style);
  if (hex) return [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16), parseInt(hex[3]!, 16), 1];
  const parts = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(style);
  return parts ? [Number(parts[1]), Number(parts[2]), Number(parts[3]), parts[4] === undefined ? 1 : Number(parts[4])] : null;
}

/** CSS saturate() 필터 행렬. */
function saturate([r, g, b]: Rgba, s: number) {
  return [
    (0.213 + 0.787 * s) * r + (0.715 - 0.715 * s) * g + (0.072 - 0.072 * s) * b,
    (0.213 - 0.213 * s) * r + (0.715 + 0.285 * s) * g + (0.072 - 0.072 * s) * b,
    (0.213 - 0.213 * s) * r + (0.715 - 0.715 * s) * g + (0.072 + 0.928 * s) * b,
  ].map((value) => Math.min(255, Math.max(0, value)));
}

/** 화면에 깔린 모양(object-fit: cover, 가운데 맞춤) 그대로 사진의 [x, x+w) × [0, h) 영역 평균색을 잰다. */
function photoTone(image: HTMLImageElement, x: number, w: number, h: number): Rgba | null {
  const W = window.innerWidth, H = window.innerHeight, iw = image.naturalWidth, ih = image.naturalHeight;
  if (!iw || !ih || w <= 0 || h <= 0) return null;
  const scale = Math.max(W / iw, H / ih);
  const left = (W - iw * scale) / 2, top = (H - ih * scale) / 2;
  const context = Object.assign(document.createElement("canvas"), { width: 32, height: 2 }).getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.imageSmoothingQuality = "high";
  try {
    context.drawImage(image, (x - left) / scale, -top / scale, w / scale, h / scale, 0, 0, 32, 2);
    const data = context.getImageData(0, 0, 32, 2).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) { sum[0]! += data[i]!; sum[1]! += data[i + 1]!; sum[2]! += data[i + 2]!; }
    const count = data.length / 4;
    return [sum[0]! / count, sum[1]! / count, sum[2]! / count, 1];
  } catch { return null; }
}

const clampChannel = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const blendColor = (over: Rgba, under: Rgba, alpha = over[3]): Rgba => [
  over[0] * alpha + under[0] * (1 - alpha),
  over[1] * alpha + under[1] * (1 - alpha),
  over[2] * alpha + under[2] * (1 - alpha),
  1,
];

/** 모바일 화면 상단(배경화면 + 밝기 + 배경 투명도 + 반투명 베일)의 실제 색을 계산해 OS 상태 표시줄에 맞춘다. */
function mobileStatusColor(mobile: HTMLElement): string | null {
  const style = getComputedStyle(mobile);
  const base = rgba(style.getPropertyValue("--m-base"));
  if (!base) return style.getPropertyValue("--m-top").trim() || null;
  const solid = document.documentElement.hasAttribute("data-solid") || window.matchMedia("(prefers-reduced-transparency: reduce)").matches;
  if (solid) return `rgb(${base.slice(0, 3).map(Math.round).join(", ")})`;

  const root = getComputedStyle(document.documentElement);
  const bg = parseFloat(root.getPropertyValue("--m-bg-transparency"));
  const bgAlpha = Number.isFinite(bg) ? bg : 0.5;
  const darkSetting = parseFloat(root.getPropertyValue("--m-darkness"));
  const brightness = 1.28 - (Number.isFinite(darkSetting) ? darkSetting : 0.35) * 0.8;
  const wallOpacity = Math.min(1, bgAlpha * 2);
  const veilOpacity = clampChannel(2 - bgAlpha * 2, 0, 1);

  const dark = document.documentElement.classList.contains("dark");
  const isHome = mobile.dataset.app === "home";
  const wallpaper = mobile.querySelector<HTMLElement>(":scope > .wallpaper");
  const photo = wallpaper ? Array.from(wallpaper.querySelectorAll<HTMLImageElement>(".wallpaper-image[data-active]")).at(-1) : undefined;
  const dynamicHome = isHome && Boolean(wallpaper?.querySelector("[data-layer][data-active]"));

  let behind: Rgba = (photo?.complete ? photoTone(photo, 0, window.innerWidth, 48) : null)
    ?? (wallpaper ? rgba(getComputedStyle(wallpaper).getPropertyValue("--wallpaper-top")) : null)
    ?? base;
  if (dynamicHome) {
    const curveTop: Rgba = dark ? [35, 50, 74, 1] : [220, 230, 238, 1];
    behind = blendColor(curveTop, behind, 0.92 * veilOpacity);
  }
  const lit: Rgba = [clampChannel(behind[0] * brightness, 0, 255), clampChannel(behind[1] * brightness, 0, 255), clampChannel(behind[2] * brightness, 0, 255), 1];
  let surface = blendColor(lit, base, wallOpacity);

  // .mobile::after의 상단 반투명 베일을 겹쳐 상태 표시줄과 본문 경계가 튀지 않게 한다.
  const veil: Rgba = dynamicHome
    ? (dark ? [0, 0, 0, 0.14] : [255, 255, 255, 0.07])
    : dark
      ? (isHome ? [12, 12, 12, 0.22] : [12, 12, 12, 0.34])
      : [248, 248, 248, 0.72];
  surface = blendColor(veil, surface, veil[3] * veilOpacity);
  return `rgb(${surface.slice(0, 3).map(Math.round).join(", ")})`;
}

/** 설치한 앱의 제목 표시줄 색(theme-color)을 메뉴바 유리의 겉보기 색에 맞춘다. 유리 뒤 바탕화면의 평균색에 메뉴바의 채도 필터와
 *  반투명 채움을 겹쳐 계산한다. 제목 표시줄을 숨긴 앱에서는 창 조작 버튼이 놓이는 오른쪽 끝을, 아니면 메뉴바 전체 폭을 잰다.
 *  메뉴바가 없는 별도 창(앱 하나만 띄운 창)은 그 앱의 상단바가 제목 표시줄을 대신하므로 그 막대를 잰다. */
export function syncTitlebarColor() {
  const top = document.querySelector<HTMLElement>(".mobile");
  if (top) {
    const color = mobileStatusColor(top);
    if (color) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
    return;
  }
  const menubar = document.querySelector<HTMLElement>(".menubar") ?? document.querySelector<HTMLElement>("[data-popout-titlebar]");
  const wallpaper = document.querySelector<HTMLElement>(".wallpaper");
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!menubar || !wallpaper || !meta) return;
  const style = getComputedStyle(menubar);
  const fill = rgba(style.backgroundColor);
  if (!fill) return;
  const W = window.innerWidth;
  const controls = document.documentElement.dataset.titlebar ? parseFloat(document.documentElement.style.getPropertyValue("--titlebar-right")) || 0 : 0;
  const photo = Array.from(wallpaper.querySelectorAll<HTMLImageElement>(".wallpaper-image[data-active]")).at(-1);
  const behind = (photo?.complete ? photoTone(photo, controls ? W - controls : 0, controls || W, menubar.offsetHeight) : null)
    ?? rgba(getComputedStyle(wallpaper).getPropertyValue(controls ? "--wallpaper-top-end" : "--wallpaper-top"));
  if (!behind) return;
  const amount = /saturate\(([\d.]+)(%?)\)/.exec(style.backdropFilter);
  const seen = saturate(behind, amount ? Number(amount[1]) / (amount[2] ? 100 : 1) : 1);
  const [r, g, b, a] = fill;
  meta.setAttribute("content", `rgb(${[r, g, b].map((value, i) => Math.round(value * a + seen[i]! * (1 - a))).join(", ")})`);
}

/** 서비스 워커를 등록하고, 설치 제안·설치 완료·앱 창 여부와 제목 표시줄 영역을 따라간다.
 *  onTitlebar는 제목 표시줄 영역이 바뀐 뒤 불린다. 창 크기 변경은 화면이 따로 처리한다. */
export function setupPwa(onTitlebar: () => void) {
  followInstall();

  applyTitlebar();
  titlebarOverlay()?.addEventListener("geometrychange", () => { applyTitlebar(); onTitlebar(); syncTitlebarColor(); });
  // 창 크기가 바뀌면 사진이 깔리는 범위도 바뀌므로, 크기 조절이 멈춘 뒤 제목 표시줄 색을 다시 잰다.
  let settle: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener("resize", () => { applyTitlebar(); clearTimeout(settle); settle = setTimeout(syncTitlebarColor, 150); });
  window.matchMedia("(prefers-reduced-transparency: reduce)").addEventListener("change", syncTitlebarColor);

  if (!("serviceWorker" in navigator)) return;
  const register = () => {
    // 브라우저 모드는 그림·영상 요청에도 토큰을 붙이는 워커를 쓴다(lib/browser-mode.ts).
    navigator.serviceWorker.register(browserMode ? BROWSER_SW : "/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(() => { /* 등록하지 못해도 화면은 그대로 동작한다. 서버가 꺼졌을 때 화면을 열지 못할 뿐이다. */ });
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
