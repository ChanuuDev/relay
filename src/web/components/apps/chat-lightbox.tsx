import { useRef } from "react";
import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { Button } from "../ui/button";
import { useLightbox, type Picture } from "../../lib/chat-lightbox";
import { ImageView } from "./image-view";

/** 맞춤일 때 그림 둘레에 비우는 자리. 위의 이름·닫기와 아래의 배율 단추가 그림을 가리지 않는다. */
const GAP = 128;

/** 채팅의 그림을 화면 가득 크게 본다. 휠(Ctrl+휠)·오른쪽 아래 단추·두 번 누르기로 확대하고 끌어 옮긴다. Esc나 그림 바깥을 누르면 닫힌다. */
export function ChatLightbox() {
  const picture = useLightbox((state) => state.picture);
  // 사라지는 동안에도 마지막 그림을 보인다.
  const last = useRef<Picture | null>(null);
  if (picture) last.current = picture;
  const shown = picture ?? last.current;
  const close = () => useLightbox.getState().close();

  return <Dialog.Root open={picture !== null} onOpenChange={(next) => { if (!next) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="lightbox-overlay" />
      <Dialog.Content className="lightbox dark" aria-describedby={undefined}
        onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).querySelector<HTMLElement>(".viewer-canvas")?.focus({ preventScroll: true }); }}
        onCloseAutoFocus={(event) => { event.preventDefault(); document.querySelector<HTMLTextAreaElement>(".chat-textarea")?.focus({ preventScroll: true }); }}>
        {shown && <>
          <ImageView key={shown.src} src={shown.src} name={shown.name} simple focusable gap={GAP} onBackdrop={close}
            toolbar={(buttons) => <div className="lightbox-zoom" role="group" aria-label="배율">{buttons}</div>} />
          <div className="lightbox-head">
            <Dialog.Title className="lightbox-name" title={shown.name}>{shown.name}</Dialog.Title>
            <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-sm" className="lightbox-close" aria-label="닫기" title="닫기 (Esc)"><X aria-hidden="true" /></Button></Dialog.Close>
          </div>
        </>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
