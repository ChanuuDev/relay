import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog, Popover } from "radix-ui";
import { Copy, Download, ExternalLink, FolderOpen, X, ZoomIn } from "lucide-react";
import { Button } from "../ui/button";
import { downloadPicture, useImageMenu, useLightbox, type Picture } from "../../lib/chat-lightbox";
import { resource, type HealthData } from "../../lib/queries";
import { exitMenu } from "../../lib/motion";
import { useSoleHost } from "../../lib/sole-host";
import { useMobileApp } from "../../mobile/slots";
import { useComposer } from "./chat-composer";
import { imageMenuItems } from "./chat-attachment-menu";
import { ImageView } from "./image-view";

/** 맞춤일 때 그림 둘레에 비우는 자리. 위의 이름·닫기와 아래의 배율 단추가 그림을 가리지 않는다. */
const GAP = 128;

/** 채팅 이미지를 오른쪽 클릭했을 때 마우스 위치에 띄우는 팝오버. */
export function ChatImageMenu({ inLightbox = false, container }: { inLightbox?: boolean; container?: HTMLElement | null }) {
  const menu = useImageMenu((state) => state.menu);
  const lightboxOpen = useLightbox((state) => state.picture !== null);
  const { data: health } = useQuery(resource<HealthData>("/api/v1/health", false));
  const panel = useRef<HTMLDivElement>(null);
  const close = () => useImageMenu.getState().close();
  const active = Boolean(menu) && (inLightbox ? lightboxOpen : !lightboxOpen);
  if (!active || !menu) return null;

  const items = imageMenuItems(menu.picture, inLightbox, health);
  function dismiss() {
    const el = panel.current;
    if (!el || el.hasAttribute("data-leaving")) return;
    el.setAttribute("data-leaving", "");
    el.style.pointerEvents = "none";
    void exitMenu(el).then(() => { if (useImageMenu.getState().menu === menu) close(); });
  }

  return <Popover.Root key={`${menu.x}:${menu.y}:${menu.picture.src}`} open onOpenChange={(next) => { if (!next) dismiss(); }}>
    <Popover.Anchor asChild>
      <span className="chat-image-anchor" style={{ left: menu.x, top: menu.y }} aria-hidden="true" />
    </Popover.Anchor>
    <Popover.Portal container={container ?? undefined}>
      <Popover.Content ref={panel} className="chat-image-popover material-menu" role="menu" aria-label="이미지 작업"
        side="bottom" align="start" sideOffset={4} collisionPadding={8}
        style={{ maxHeight: "var(--radix-popover-content-available-height)", overflowY: "auto" }}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => { if (event.detail.originalEvent.button === 2) close(); }}
        onKeyDown={(event) => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation();
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]"));
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : index + (event.key === "ArrowUp" ? -1 : 1);
          buttons[(next + buttons.length) % buttons.length]?.focus();
        }}
        onContextMenu={(event) => { event.preventDefault(); close(); }}>
        {items.map((item) => {
          if (item.kind === "label") return null;
          if (item.kind === "separator") return <div key={item.id} role="separator" className="menu-separator" />;
          const Icon = item.id === "다운로드" ? Download : item.id === "이미지 크게 보기" ? ZoomIn
            : item.id.includes("복사") ? Copy : item.id.includes("탐색기") ? FolderOpen : ExternalLink;
          return <button key={item.id} type="button" className="chat-image-popover-item" role="menuitem" onClick={() => { close(); item.onSelect(); }}>
            <Icon aria-hidden="true" /><span>{item.label}</span>
          </button>;
        })}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

/** 채팅의 그림을 화면 가득 크게 본다. 휠(Ctrl+휠)·오른쪽 아래 단추·두 번 누르기로 확대하고 끌어 옮긴다. Esc나 그림 바깥을 누르면 닫힌다. */
/** 그림 크게 보기와 그림 메뉴. 채팅·Messenger·메모가 함께 열려 있어도 한 곳에만 뜬다. */
export function ChatPictures({ menu }: { /** 그림을 오른쪽으로 눌러 여는 메뉴도 둔다(넓은 화면). */ menu: boolean }) {
  const mine = useSoleHost("chat-pictures");
  if (!mine) return null;
  return <><ChatLightbox />{menu && <ChatImageMenu />}</>;
}

export function ChatLightbox() {
  const picture = useLightbox((state) => state.picture);
  const mobile = useMobileApp() !== null;
  const [contentEl, setContentEl] = useState<HTMLDivElement | null>(null);
  // 이미 확대한 페이지에서도 도구가 보이는 화면 안에 남도록 한다. 페이지 배율은 바꾸지 않고, 도구만 그만큼 줄여 본래 크기로 보인다(mobile/apps.css).
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!mobile || !contentEl || !viewport) return;
    const sync = () => {
      Object.assign(contentEl.style, {
        left: viewport.offsetLeft + "px", top: viewport.offsetTop + "px",
        width: viewport.width + "px", height: viewport.height + "px",
      });
      contentEl.style.setProperty("--page-scale", String(viewport.scale));
    };
    sync();
    viewport.addEventListener("resize", sync);
    viewport.addEventListener("scroll", sync);
    return () => { viewport.removeEventListener("resize", sync); viewport.removeEventListener("scroll", sync); };
  }, [mobile, contentEl]);
  // 사라지는 동안에도 마지막 그림을 보인다.
  const last = useRef<Picture | null>(null);
  if (picture) last.current = picture;
  const shown = picture ?? last.current;
  const close = () => useLightbox.getState().close();

  function onContextMenu(event: MouseEvent<HTMLDivElement>) {
    if (mobile || !shown) return;
    const target = event.target as HTMLElement;
    if (!(target instanceof HTMLImageElement) || !target.naturalWidth) return;
    event.preventDefault();
    event.stopPropagation();
    useImageMenu.getState().open({ picture: shown, x: event.clientX, y: event.clientY });
  }

  return <Dialog.Root open={picture !== null} onOpenChange={(next) => { if (!next) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="lightbox-overlay" />
      <Dialog.Content ref={setContentEl} className="lightbox dark" aria-describedby={undefined}
        onContextMenu={onContextMenu}
        onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).querySelector<HTMLElement>(".viewer-canvas")?.focus({ preventScroll: true }); }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (mobile || document.querySelector('[data-window="sketch"][data-focused]')) return;
          document.querySelector<HTMLElement>(shown?.origin === "note" ? "#note-body.note-prose" : ".chat-editor")?.focus({ preventScroll: true });
        }}>
        {shown && <>
          <ImageView key={shown.src} src={shown.src} name={shown.name} simple focusable gap={GAP} onBackdrop={close}
            attach={shown.draft ? async (file) => {
              if (!await useComposer.getState().upload(shown.draft!, [file])) throw new Error("스케치를 첨부하지 못했습니다. 첨부 한도와 연결을 확인하세요.");
            } : undefined}
            toolbar={(buttons) => <div className="lightbox-zoom" role="group" aria-label="배율">{buttons}</div>} />
          <div className="lightbox-head">
            <Dialog.Title className="lightbox-name" data-tooltip={shown.name}>{shown.name}</Dialog.Title>
            <div className="lightbox-actions">
              {mobile && <Button type="button" variant="ghost" size="sm" className="lightbox-download" aria-label="다운로드" title="다운로드"
                onClick={() => void downloadPicture(shown)}><Download aria-hidden="true" /><span>다운로드</span></Button>}
              <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-sm" className="lightbox-close" aria-label="닫기" title="닫기 (Esc)"><X aria-hidden="true" /></Button></Dialog.Close>
            </div>
          </div>
          {!mobile && <ChatImageMenu inLightbox container={contentEl} />}
        </>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
