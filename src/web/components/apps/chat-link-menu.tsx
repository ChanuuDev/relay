import { useState, type MouseEvent as ReactMouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import type { MenuEntry } from "../desktop/menu";
import { draftKeyOf, useChat } from "../../lib/chat";
import { pictureName, useImageMenu, useLightbox, type Picture } from "../../lib/chat-lightbox";
import { localPathOfUrl, memoLinkOf, reservedMemoLink } from "../../lib/chat-markdown";
import { copyText } from "../../lib/feedback";
import { resource, type HealthData } from "../../lib/queries";
import { directoryMenuItems, fileMenuItems, fileSource, imageMenuItems } from "./chat-attachment-menu";
import { ChatContextMenu } from "./chat-context-menu";
import { PropertiesDialog } from "./files-properties";

type Target = {
  anchor: HTMLElement; left: number; top: number; selected: string;
  url?: string; path?: string; directory?: boolean; picture?: Picture; code?: string; cell?: string; table?: string;
};

function pictureAt(image: HTMLImageElement, deviceId?: string): Picture {
  return { src: image.currentSrc || image.src, name: image.alt.trim() || pictureName(image.src),
    path: localPathOfUrl(image.getAttribute("src") ?? ""), deviceId, draft: draftKeyOf(useChat.getState().view) };
}

/** 메뉴가 초점을 가져가기 전에 이 말풍선 안에서 선택한 글과 우클릭한 대상을 읽는다. */
export function useMessageMenu(text: string, deviceId?: string, follow?: (url: string) => void) {
  const [target, setTarget] = useState<Target | null>(null);
  const [properties, setProperties] = useState<string | null>(null);
  function openAt(event: MouseEvent | ReactMouseEvent<HTMLElement>, root: HTMLElement) {
    if (event.defaultPrevented || document.documentElement.hasAttribute("data-mobile-shell")) return;
    const el = event.target as HTMLElement;
    if (el.closest("input, textarea")) return;
    event.preventDefault();
    event.stopPropagation();
    const link = el.closest<HTMLAnchorElement>("a[href]");
    const token = el.closest<HTMLElement>(".chat-path");
    const anchor = link ?? token ?? root;
    const url = link?.dataset.internalLink ?? link?.getAttribute("href") ?? "";
    const path = token?.dataset.tooltip ?? (reservedMemoLink(url) ? undefined : localPathOfUrl(url) ?? undefined);
    const picture = el instanceof HTMLImageElement && el.naturalWidth ? pictureAt(el, deviceId) : undefined;
    const box = anchor.getBoundingClientRect();
    const left = event.clientX || box.left, top = event.clientY || box.bottom;
    if (picture && !link) {
      useImageMenu.getState().open({ picture, x: left, y: top });
      return;
    }
    const selection = window.getSelection();
    const selected = selection && !selection.isCollapsed && root.contains(selection.anchorNode)
      && root.contains(selection.focusNode) ? selection.toString() : "";
    const cell = el.closest<HTMLElement>("td,th");
    setTarget({ anchor, left, top, selected, url, path, picture, directory: token?.dataset.kind === "directory" || /[\\/]$/.test(path ?? ""),
      code: el.closest("pre,code")?.textContent ?? undefined, cell: cell?.innerText, table: cell?.closest("table")?.innerText });
  }
  function enlarge(event: ReactMouseEvent<HTMLElement>) {
    const image = event.target;
    if (image instanceof HTMLImageElement && image.naturalWidth && !image.closest("a")) useLightbox.getState().show(pictureAt(image, deviceId));
  }
  const menu = <>
    {target && <MessageMenu target={target} text={text} deviceId={deviceId} follow={follow} properties={setProperties} close={() => setTarget(null)} />}
    {properties && <PropertiesDialog path={properties} onClose={() => setProperties(null)} onCopy={copyText} />}
  </>;
  return { openAt, enlarge, menu };
}

function MessageMenu({ target, text, deviceId, follow, properties, close }: {
  target: Target; text: string; deviceId?: string; follow?: (url: string) => void; properties: (path: string) => void; close: () => void;
}) {
  const { data: health } = useQuery(resource<HealthData>("/api/v1/health", false));
  const { anchor, path, url, picture, selected, code, cell, table } = target;
  const items: MenuEntry[] = [];
  function add(label: string, onSelect: () => void) {
    items.push({ kind: "item", id: label, label, onSelect });
  }
  if (selected) add("선택 영역 복사", () => copyText(selected));
  if (picture) items.push(...imageMenuItems(picture, false, health));
  if (path) {
    const source = fileSource(deviceId, health);
    if (picture) {
      // 링크가 걸린 그림의 파일과 링크가 가리키는 파일은 다를 수 있다.
      add("연결된 경로 복사", () => copyText(path));
    } else items.push(...target.directory ? directoryMenuItems(path, source) : fileMenuItems(path, { source, properties }));
  } else if (url && ((follow && memoLinkOf(url)) || /^https?:\/\//i.test(url))) {
    if (follow && memoLinkOf(url)) add(picture ? "연결된 자료 열기" : "Relay로 열기", () => follow(url));
    else add(picture ? "연결된 링크 열기" : "브라우저에서 보기", () => window.open(url, "_blank", "noopener,noreferrer"));
    add("링크 복사", () => copyText(url));
  } else if (!picture) {
    if (code) add("코드 복사", () => copyText(code));
    if (cell) add("셀 복사", () => copyText(cell));
    if (table) add("표 복사", () => copyText(table));
    add("메시지 복사", () => copyText(text));
  }
  return <ChatContextMenu items={items} position={target} anchor={anchor} close={close} />;
}
