import { useState } from "react";
import type { Editor } from "@tiptap/react";
import { closeHistory } from "@tiptap/pm/history";
import { Dialog } from "radix-ui";
import { ImageIcon, Minus, Plus, X } from "lucide-react";
import { copyImage, downloadPicture, pictureName } from "../../lib/chat-lightbox";
import { DesktopMenu, type MenuEntry } from "../desktop/menu";
import { Button } from "../ui/button";
import { sizable } from "../desktop/panel-size";

export type ImageTarget = { image: HTMLImageElement; left: number; top: number };

function widthPercent(image: HTMLImageElement) {
  const width = image.getAttribute("width");
  if (width && /^\d+(?:\.\d+)?%$/.test(width)) return Math.min(100, Math.round(parseFloat(width)));
  const block = image.closest("p, li, td, th, h1, h2, h3, h4, h5, h6, .note-prose");
  return block?.clientWidth ? Math.min(100, Math.round(100 * image.offsetWidth / block.clientWidth)) : 100;
}

export function NoteImageMenu({ editor, target, close, properties }: {
  editor: Editor; target: ImageTarget; close: () => void; properties: (image: HTMLImageElement) => void;
}) {
  const { image, left, top } = target;
  const [leaving, setLeaving] = useState(false);
  const [width, setWidth] = useState(() => widthPercent(image));
  const src = image.currentSrc || image.src;

  // 같은 그림이 여러 번 등장해도 우클릭한 노드만 고친다. 메뉴를 연 사이 본문이 바뀌면 위치를 다시 찾는다.
  function edit(percent: number | null) {
    if (editor.isDestroyed || !editor.view.dom.contains(image)) return close();
    const pos = editor.view.posAtDOM(image, 0);
    const { doc, tr } = editor.state;
    const node = doc.nodeAt(pos);
    if (node?.type.name !== "image" || editor.view.nodeDOM(pos) !== image) return close();
    if (percent === null) {
      editor.view.dispatch(closeHistory(tr).delete(pos, pos + node.nodeSize));
    } else {
      editor.view.dispatch(tr.setNodeMarkup(pos, undefined, { ...node.attrs, width: percent + "%", height: null }));
      // 한계에 닿아 단추가 비활성화돼도 Esc와 방향키는 메뉴에서 계속 받는다.
      if (percent === 10 || percent === 100) document.activeElement?.closest<HTMLElement>(".note-image-menu")?.focus({ preventScroll: true });
      setWidth(percent);
    }
  }

  const items: MenuEntry[] = [
    { kind: "item", id: "download", label: "다운로드", disabled: !src, onSelect: () => downloadPicture({ src, name: image.alt.trim() || pictureName(src), origin: "note" }) },
    { kind: "item", id: "copy", label: "복사", disabled: !image.naturalWidth, onSelect: () => copyImage(src) },
    { kind: "separator", id: "size" },
    { kind: "label", id: "width", label: "크기", controls: <span className="note-image-width">
      <button type="button" className="menu-item" role="menuitem" aria-label="가로폭 줄이기" disabled={width <= 10}
        onClick={() => edit(Math.max(10, width - 10))}><Minus aria-hidden="true" /></button>
      <span aria-live="polite">{width}%</span>
      <button type="button" className="menu-item" role="menuitem" aria-label="가로폭 늘리기" disabled={width >= 100}
        onClick={() => edit(Math.min(100, width + 10))}><Plus aria-hidden="true" /></button>
    </span> },
    { kind: "item", id: "properties", label: "속성", onSelect: () => properties(image) },
    { kind: "separator", id: "remove" },
    { kind: "item", id: "delete", label: "삭제", danger: true, onSelect: () => edit(null) },
  ];
  return <DesktopMenu contextMenu className="note-image-menu" items={items} leaving={leaving} onExited={close}
    position={{ left, top: Math.max(4, Math.min(top, window.innerHeight - 190)) }}
    onClose={(restore) => {
      setLeaving(true);
      if (restore && !editor.isDestroyed) editor.view.dom.focus({ preventScroll: true });
    }} />;
}

export function NoteImageProperties({ image, close }: { image: HTMLImageElement | null; close: () => void }) {
  return <Dialog.Root open={!!image} onOpenChange={(open) => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="confirm-overlay" />
      <Dialog.Content {...sizable("image-properties")} className="properties-dialog material-menu" aria-describedby={undefined}>
        <div className="properties-head">
          <ImageIcon aria-hidden="true" className="files-icon properties-icon" data-tone="image" />
          <Dialog.Title className="properties-title">이미지 속성</Dialog.Title>
          <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="속성 닫기"><X aria-hidden="true" /></Button></Dialog.Close>
        </div>
        {image && <dl className="properties-grid">
          <dt>원본 크기</dt><dd>{image.naturalWidth ? `${image.naturalWidth} × ${image.naturalHeight} px` : "알 수 없음"}</dd>
          <dt>표시 크기</dt><dd>{image.offsetWidth} × {image.offsetHeight} px</dd>
          <dt>가로폭</dt><dd>{widthPercent(image)}%</dd>
          <dt>대체 텍스트</dt><dd>{image.alt || "없음"}</dd>
          <dt>주소</dt><dd>{image.getAttribute("src")}</dd>
        </dl>}
        <div className="properties-actions">
          <Dialog.Close asChild><Button type="button" size="sm">닫기</Button></Dialog.Close>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
