import { useQuery } from "@tanstack/react-query";
import { chatUploadIdOf, DEVICE_PATH, type ChatAttachment } from "@relay/core";
import type { MenuEntry } from "../desktop/menu";
import { browserMode, currentCredentials } from "../../lib/browser-mode";
import { useChat } from "../../lib/chat";
import { downloadPicture, useLightbox, type Picture } from "../../lib/chat-lightbox";
import { openLocalFile, openLocalFolder, revealLocalFile } from "../../lib/chat-open";
import { copyText, say } from "../../lib/feedback";
import { barePath, contentUrl, downloadPath, fileType, openOnSystem, systemLinked, viewerKind } from "../../lib/files";
import { resource, type HealthData } from "../../lib/queries";
import { ChatContextMenu } from "./chat-context-menu";

const action = (label: string, onSelect: () => void): MenuEntry => ({ kind: "item", id: label, label, onSelect });
const title = (label: string): MenuEntry => ({ kind: "label", id: "name", label });
const filename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
const failed = (error: Error) => say(error.message);

/** 다른 PC의 경로를 이 PC의 뷰어나 시스템에 넘기지 않는다. 내용 요청에만 원본 기기를 지정한다. */
export function fileSource(deviceId?: string, health?: HealthData) {
  const pc = browserMode ? currentCredentials()?.pc ?? useChat.getState().pc?.id : health?.remote?.deviceId;
  return deviceId && deviceId !== "local" && deviceId !== pc && health?.storage?.chat !== "pc-postgres" ? deviceId : undefined;
}

export function directoryMenuItems(path: string, source?: string): MenuEntry[] {
  const items = [title(filename(path))];
  if (!source) {
    items.push(action("Relay 파일 탐색기로 열기", () => openLocalFolder(path)));
    if (systemLinked(path)) items.push(action("파일 탐색기로 열기", () => openOnSystem(path, "reveal").catch(failed)));
  }
  items.push(action("경로 복사", () => copyText(barePath(path))));
  return items;
}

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

async function copyImage(src: string) {
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": imagePng(src) })]);
    say("이미지를 복사했습니다.", "done");
  } catch { say("이미지를 복사하지 못했습니다. 다운로드를 이용해 주세요."); }
}

function pictureActions(picture: Picture, inLightbox: boolean): MenuEntry[] {
  const items: MenuEntry[] = [];
  if (!inLightbox) items.push(action("이미지 크게 보기", () => useLightbox.getState().show(picture)));
  const url = new URL(picture.src, location.href);
  if (/^https?:$/.test(url.protocol) && url.origin !== location.origin) {
    items.push(action("브라우저에서 보기", () => window.open(url.href, "_blank", "noopener,noreferrer")));
    items.push(action("이미지 주소 복사", () => copyText(url.href)));
  } else if (typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function") {
    items.push(action("이미지 복사", () => copyImage(picture.src)));
  }
  return items;
}

/** 채팅 업로드의 디스크 이름 앞에는 내용 ID가 붙어 있다. 내려받을 때는 원래 첨부 이름을 쓴다. */
async function downloadUpload(id: string, name: string) {
  const response = await fetch("/api/v1/chats/uploads/" + id, { cache: "no-store" });
  if (!response.ok) throw new Error("첨부 파일을 내려받지 못했습니다.");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await response.blob());
  link.download = name;
  document.body.append(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

type FileOptions = {
  name?: string; size?: number | null; source?: string; draft?: string | null; properties?: (path: string) => void;
  picture?: Picture; inLightbox?: boolean; upload?: boolean;
};

export function fileMenuItems(path: string, options: FileOptions = {}): MenuEntry[] {
  const { source, draft, properties, inLightbox = false } = options;
  const name = options.name || filename(path);
  const entry = { name, kind: "file" as const };
  const viewer = viewerKind(entry);
  const html = /\.html?$/i.test(name);
  const items = [title(name)];
  const picture = options.picture ?? (viewer === "image" ? {
    src: contentUrl(path) + (source ? "&device=" + encodeURIComponent(source) : ""), name, draft, path, deviceId: source,
  } : null);
  if (picture) items.push(...pictureActions(picture, inLightbox));
  if (!source) {
    if (viewer && !inLightbox) items.push(action(html ? "Relay로 열기 (소스)" : "Relay로 열기", () => openLocalFile(path, name, options.size)));
    if (systemLinked(path)) {
      const system = (verb: "open" | "reveal") => openOnSystem(path, verb).catch(failed);
      if (html) items.push(action("브라우저에서 보기", () => system("open")));
      else if (["image", "video", "audio", "doc", "sheet", "slide", "text"].includes(fileType(entry).tone) || /\.potx$/i.test(name)) {
        items.push(action("기본 앱으로 보기", () => system("open")));
      }
      items.push(action("파일 탐색기로 열기", () => system("reveal")));
    }
    items.push(action("Relay 파일 탐색기로 열기", () => {
      if (inLightbox) useLightbox.getState().close();
      revealLocalFile(path);
    }));
    if (properties) items.push(action("파일 정보 보기", () => properties(path)));
  }
  if (items.length > 1) items.push({ kind: "separator", id: "actions" });
  items.push(action("경로 복사", () => copyText(barePath(path))));
  const upload = options.upload && !source && chatUploadIdOf(path);
  items.push(action("다운로드", () => {
    if (options.picture) return downloadPicture(options.picture);
    return (upload ? downloadUpload(upload, name) : downloadPath(path, source)).catch(failed);
  }));
  return items;
}

export function imageMenuItems(picture: Picture, inLightbox = false, health?: HealthData): MenuEntry[] {
  const url = new URL(picture.src, location.href);
  const local = url.origin === location.origin && url.pathname === "/api/v1/files/content";
  const path = picture.path ?? (local ? url.searchParams.get("path") : null);
  if (path && !path.startsWith(DEVICE_PATH)) {
    const device = (local ? url.searchParams.get("device") : null) ?? picture.deviceId;
    return fileMenuItems(path, { picture, source: fileSource(device, health), inLightbox });
  }
  return [...pictureActions(picture, inLightbox), action("다운로드", () => downloadPicture(picture))];
}

/** 메뉴를 연 칩만 기기 정보를 구독한다. 내부 첨부에는 임시 파일 대신 대상의 ID를 쓴다. */
export function AttachmentMenu({ item, deviceId, anchor, position, open, close }: {
  item: ChatAttachment; deviceId?: string; anchor: HTMLElement;
  position: { left: number; top: number }; open: () => void; close: () => void;
}) {
  const { data: health } = useQuery(resource<HealthData>("/api/v1/health", false));
  const { name, id, kind, path } = item;
  const source = fileSource(deviceId, health);
  let items: MenuEntry[];
  if (id) {
    items = [title(name), action("Relay로 열기", open), action("ID 복사", () => copyText(id))];
    if (kind === "note" || kind === "folder") items.push(action("링크 복사", () => copyText("relay/" + (kind === "note" ? "memo" : "folder") + "/" + id)));
  } else if (!path || path.startsWith(DEVICE_PATH)) items = [title(name), action("이름 복사", () => copyText(name))];
  else if (kind === "directory") items = directoryMenuItems(path, source);
  else items = fileMenuItems(path, { name, size: item.size, source, upload: kind === "upload" });
  return <ChatContextMenu items={items} position={position} anchor={anchor} close={close} />;
}
