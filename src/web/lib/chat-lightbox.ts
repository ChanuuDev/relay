import { create } from "zustand";
import { say } from "./feedback";

/** 크게 볼 그림 한 장. */
export type Picture = { src: string; name: string; draft?: string | null; origin?: "note"; path?: string | null; deviceId?: string };
/** 채팅에서 이미지를 오른쪽 클릭했을 때 띄우는 팝오버 정보. */
export type PictureMenu = { picture: Picture; x: number; y: number };

/** 채팅과 메모에서 크게 보는 그림. */
export const useLightbox = create<{ picture: Picture | null; show(picture: Picture): void; close(): void }>((set) => ({
  picture: null,
  show(picture) { useImageMenu.getState().close(); set({ picture }); },
  close() { useImageMenu.getState().close(); set({ picture: null }); },
}));

/** 채팅 이미지 오른쪽 클릭 팝오버. */
export const useImageMenu = create<{ menu: PictureMenu | null; open(menu: PictureMenu): void; close(): void }>((set) => ({
  menu: null,
  open(menu) { set({ menu }); },
  close() { set({ menu: null }); },
}));

/** 파일의 형식과 무관하게 클립보드에는 PNG를 넣는다. */
async function imagePng(src: string) {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(), "image/png"));
}

export async function copyImage(src: string) {
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": imagePng(src) })]);
    say("이미지를 복사했습니다.", "done");
  } catch { say("이미지를 복사하지 못했습니다. 다운로드를 이용해 주세요."); }
}

const EXT_BY_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/bmp": ".bmp",
  "image/avif": ".avif",
  "image/x-icon": ".ico",
  "image/vnd.microsoft.icon": ".ico",
};

const safeBaseName = (value: string) => value.trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^\.+/, "").trim();
const hasExt = (value: string) => /\.[a-z0-9]{2,5}$/i.test(value);
const mimeExt = (mime?: string | null) => {
  if (!mime) return "";
  const clean = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  return EXT_BY_MIME[clean] ?? "";
};

/** 주소에서 그림 이름을 얻는다. 글자 그대로 담긴 그림(data:)이나 이름이 없는 주소면 「그림」이다. */
export function pictureName(src: string): string {
  try {
    const url = new URL(src, "http://relay.invalid");
    if (!/^https?:$/.test(url.protocol)) return "그림";
    // 이 PC의 파일은 경로가 값으로 들어 있다(/api/v1/files/content?path=…).
    const target = url.searchParams.get("path") ?? decodeURIComponent(url.pathname);
    const name = target.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
    return hasExt(name) ? name : "그림";
  } catch { return "그림"; }
}

/** 저장할 파일 이름. 확장자가 없으면 MIME 형식이나 원본 주소에서 보탠다. */
export function downloadFileName(src: string, name?: string, mime?: string | null): string {
  const fromSrc = pictureName(src);
  const raw = safeBaseName(name ?? "");
  const base = raw && raw !== "그림" ? raw : safeBaseName(fromSrc) || "image";
  if (hasExt(base)) return base;
  const srcExt = hasExt(fromSrc) ? fromSrc.slice(fromSrc.lastIndexOf(".")) : "";
  return `${base}${mimeExt(mime) || srcExt || ".png"}`;
}

function triggerDownload(href: string, filename: string, external = false) {
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  if (external) { link.target = "_blank"; link.rel = "noopener noreferrer"; }
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
}

/** 채팅 그림을 기기에 저장한다. 같은 출처 API 그림도 fetch로 인증과 응답 형식을 확인한 뒤 Blob으로 저장해, 모바일 브라우저가 오류 JSON을 내려받는 일을 막는다. */
export async function downloadPicture(picture: Picture): Promise<void> {
  const src = picture.src;
  if (!src) return;
  const dataMatch = /^data:([^;,]+)/i.exec(src);
  if (dataMatch || src.startsWith("blob:")) {
    triggerDownload(src, downloadFileName(src, picture.name, dataMatch?.[1]));
    return;
  }
  const base = typeof window !== "undefined" ? window.location.origin : "http://relay.invalid";
  let parsed: URL | null = null;
  try { parsed = new URL(src, base); } catch { /* 주소 해석 실패 */ }
  const sameOriginApi = Boolean(parsed && parsed.origin === base && parsed.pathname.startsWith("/api/"));
  try {
    const response = await fetch(src, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const headerMime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (headerMime === "application/json" || headerMime === "text/html") {
      throw new Error(`예상하지 못한 응답 형식(${headerMime})`);
    }
    const blob = await response.blob();
    const mime = (blob.type || headerMime).split(";")[0]?.trim().toLowerCase() ?? "";
    if (mime === "application/json" || mime === "text/html") {
      throw new Error(`예상하지 못한 파일 형식(${mime})`);
    }
    const objectUrl = URL.createObjectURL(blob);
    triggerDownload(objectUrl, downloadFileName(src, picture.name, mime));
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  } catch {
    if (sameOriginApi) {
      say("이미지를 내려받지 못했습니다.", "note");
      return;
    }
    // CORS로 직접 읽을 수 없는 외부 주소는 브라우저 다운로드/열기로 넘긴다.
    triggerDownload(src, downloadFileName(src, picture.name), true);
  }
}
