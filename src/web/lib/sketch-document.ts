import { paper } from "./sketch";

/** 현재 문서의 보이는 부분만 옮긴다. 원문, 코드, 서식 보기의 실제 줄바꿈과 스크롤을 따른다.
 * 외부 그림이나 iframe은 읽지 않고 원본 DOM도 변경하지 않는다. */
export function documentPaper(root: HTMLElement) {
  const view = root.getBoundingClientRect();
  const ratio = Math.min(2, 4096 / Math.max(view.width, view.height), Math.sqrt(10_000_000 / (view.width * view.height)));
  const canvas = paper(view.width * ratio, view.height * ratio);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(ratio, ratio);
  ctx.fillStyle = getComputedStyle(root).getPropertyValue("--background").trim();
  ctx.fillRect(0, 0, view.width, view.height);
  ctx.translate(-view.left, -view.top);
  ctx.textBaseline = "middle";
  const visible = (r: DOMRect) => r.bottom > view.top && r.top < view.bottom && r.right > view.left && r.left < view.right;
  const range = document.createRange();
  function drawText(text: Text, start: number, end: number) {
    if (end <= start) return;
    range.setStart(text, start);
    range.setEnd(text, end);
    const rect = range.getBoundingClientRect();
    if (!visible(rect) || !rect.width) return;
    // 여러 줄을 가로지르는 구간만 나누면 화면 밖의 긴 문단은 한 번에 건너뛸 수 있다.
    if (end - start > 1 && range.getClientRects().length > 1) {
      let mid = Math.floor((start + end) / 2);
      if (mid < end - 1 && /[\uDC00-\uDFFF]/.test(text.data[mid])) mid++;
      drawText(text, start, mid); drawText(text, mid, end);
    } else ctx.fillText(text.data.slice(start, end), rect.x, rect.y + rect.height / 2, rect.width);
  }
  function draw(element: HTMLElement) {
    const rect = element.getBoundingClientRect();
    if (!visible(rect) || element.matches("button,iframe,script,style,.ProseMirror-separator,.viewer-input,[hidden]")) return;
    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || style.opacity === "0") return;
    if (element instanceof HTMLImageElement) {
      if (element.naturalWidth && new URL(element.src, location.href).origin === location.origin) ctx.drawImage(element, rect.x, rect.y, rect.width, rect.height);
      else { ctx.fillStyle = style.color; ctx.fillText(element.alt || "그림", rect.x, rect.y + 12); }
      return;
    }
    if (element.matches("th,td")) {
      ctx.strokeStyle = style.borderColor;
      ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
    }
    function font() {
      ctx.fillStyle = style.color;
      ctx.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
    }
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      font();
      const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.3;
      const x = rect.x + parseFloat(style.paddingLeft) - element.scrollLeft;
      let y = rect.y + parseFloat(style.paddingTop) + line / 2 - element.scrollTop;
      for (const row of element.value.split("\n")) {
        if (y > view.bottom) break;
        if (y + line > view.top) ctx.fillText(row, x, y, rect.width);
        y += line;
      }
      return;
    }
    for (const node of Array.from(element.childNodes)) {
      if (node instanceof Text && node.length) { font(); drawText(node, 0, node.length); }
      else if (node instanceof HTMLElement) draw(node);
    }
  }
  draw(root);
  return canvas;
}
