/* 독바에 올려 둔 것. Windows 앱이 알려 준다(desktop/src/main/dock-shelf.ts). 파일의 경로는 오지 않는다. */

export type DockLeaf = { id: string; kind: "app"; app: string } | { id: string; kind: "file" | "folder"; name: string; icon?: string };
export type DockPin = DockLeaf | { id: string; kind: "group"; name: string; items: DockLeaf[] };

/** 앱이 보낸 목록에서 그릴 수 있는 것만 남긴다. */
export function readPins(value: unknown): DockPin[] {
  if (!Array.isArray(value)) return [];
  const leaf = (part: Partial<Record<"id" | "kind" | "app" | "name" | "icon", unknown>> | null): DockLeaf[] => {
    if (!part || typeof part.id !== "string") return [];
    if (part.kind === "app" && typeof part.app === "string") return [{ id: part.id, kind: "app", app: part.app }];
    if ((part.kind === "file" || part.kind === "folder") && typeof part.name === "string") return [{ id: part.id, kind: part.kind, name: part.name, ...(typeof part.icon === "string" ? { icon: part.icon } : {}) }];
    return [];
  };
  return value.flatMap((part): DockPin[] => (part?.kind === "group" && typeof part.id === "string" && typeof part.name === "string"
    ? [{ id: part.id, kind: "group", name: part.name, items: Array.isArray(part.items) ? part.items.flatMap(leaf) : [] }] : leaf(part)));
}

/** 폴더에 담겨 독바 줄에서 빠진 앱 */
export const groupedApps = (pins: readonly DockPin[]) => pins.flatMap((pin) => (pin.kind === "group" ? pin.items.flatMap((leaf) => (leaf.kind === "app" ? [leaf.app] : [])) : []));

const urls = new Map<string, string>();
/** 앱이 보낸 PNG(base64)의 주소. CSP가 data: 그림을 막으므로 blob: 주소를 만든다. */
export function iconUrl(png: string): string {
  let url = urls.get(png);
  if (!url) {
    const text = atob(png), bytes = new Uint8Array(text.length);
    for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
    url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    urls.set(png, url);
  }
  return url;
}
