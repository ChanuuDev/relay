import { useState, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { DesktopMenu, type MenuEntry } from "../desktop/menu";
import { browserMode, currentCredentials } from "../../lib/browser-mode";
import { useChat } from "../../lib/chat";
import { useLightbox } from "../../lib/chat-lightbox";
import { localPathOfUrl, memoLinkOf, reservedMemoLink } from "../../lib/chat-markdown";
import { openLocalFile } from "../../lib/chat-open";
import { copyText, say } from "../../lib/feedback";
import { contentUrl, downloadPath, fileType, openOnSystem, systemLinked } from "../../lib/files";
import { resource, type HealthData } from "../../lib/queries";

export type ReplyLink = { anchor: HTMLAnchorElement; left: number; top: number; url: string; path: string | null };

export function replyLinkAt(event: MouseEvent<HTMLElement>): ReplyLink | null {
  const anchor = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
  if (!anchor) return null;
  const url = anchor.dataset.internalLink ?? anchor.getAttribute("href") ?? "";
  const path = reservedMemoLink(url) ? null : localPathOfUrl(url);
  if (!path && !memoLinkOf(url) && !/^https?:\/\//i.test(url)) return null;
  const box = anchor.getBoundingClientRect();
  return { anchor, url, path, left: event.clientX || box.left, top: event.clientY || box.bottom };
}

export function ChatLinkMenu({ link, deviceId, follow, properties, close }: {
  link: ReplyLink; deviceId?: string; follow: (url: string) => void; properties: (path: string) => void; close: () => void;
}) {
  const [leaving, setLeaving] = useState(false);
  const { data: health } = useQuery(resource<HealthData>("/api/v1/health", false));
  const { anchor, path, url } = link;
  const items: MenuEntry[] = [];
  function add(label: string, onSelect: () => void) {
    items.push({ kind: "item", id: label, label, onSelect });
  }
  if (path) {
    const name = path.split(/[\\/]/).pop() || path;
    const html = /\.html?$/i.test(name);
    const type = fileType({ name, kind: "file" });
    // 다른 PC의 결과에는 같은 경로의 이 PC 파일을 열지 않는다. 내용 요청만 원본 기기를 지정할 수 있다.
    const pc = browserMode ? currentCredentials()?.pc ?? useChat.getState().pc?.id : health?.remote?.deviceId;
    const source = deviceId && deviceId !== "local" && deviceId !== pc && health?.storage?.chat !== "pc-postgres" ? deviceId : undefined;
    const system = (action: "open" | "reveal") => {
      void openOnSystem(path, action).catch((error: Error) => say(error.message));
    };
    items.push({ kind: "label", id: "name", label: name });
    if (!source) add(html ? "Relay로 열기 (소스)" : "Relay로 열기", () => openLocalFile(path));
    if (type.preview === "image") add("이미지 크게 보기", () => useLightbox.getState().show({
      src: contentUrl(path) + (source ? "&device=" + encodeURIComponent(source) : ""), name,
    }));
    if (!source && systemLinked(path)) {
      if (html) add("브라우저에서 보기", () => system("open"));
      else if (["image", "video", "audio", "doc", "sheet", "slide", "text"].includes(type.tone) || /\.potx$/i.test(name)) {
        add("기본 앱으로 보기", () => system("open"));
      }
      add("파일 탐색기로 열기", () => system("reveal"));
    }
    if (!source) add("파일 정보 보기", () => properties(path));
    if (items.length > 1) items.push({ kind: "separator", id: "actions" });
    add("경로 복사", () => copyText(path));
    add("다운로드", () => downloadPath(path, source).catch((error: Error) => say(error.message)));
  } else {
    if (memoLinkOf(url)) add("Relay로 열기", () => follow(url));
    else add("브라우저에서 보기", () => window.open(url, "_blank", "noopener,noreferrer"));
    add("링크 복사", () => copyText(url));
  }

  const height = items.reduce((sum, item) => sum + (item.kind === "separator" ? 9 : 26), 14);
  return <DesktopMenu items={items} className="chat-link-menu" leaving={leaving} onExited={close}
    position={{ left: link.left, top: Math.max(4, Math.min(link.top, window.innerHeight - height)) }}
    onClose={(restore) => { setLeaving(true); if (restore) anchor.focus({ preventScroll: true }); }} />;
}
