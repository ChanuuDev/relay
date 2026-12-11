import { create } from "zustand";

/** 크게 볼 그림 한 장. */
export type Picture = { src: string; name: string };

/** 채팅에서 크게 보는 그림. 답 속의 그림과 올린 그림이 함께 쓴다. */
export const useLightbox = create<{ picture: Picture | null; show(picture: Picture): void; close(): void }>((set) => ({
  picture: null,
  show(picture) { set({ picture }); },
  close() { set({ picture: null }); },
}));

/** 주소에서 그림 이름을 얻는다. 글자 그대로 담긴 그림(data:)이나 이름이 없는 주소면 「그림」이다. */
export function pictureName(src: string): string {
  try {
    const url = new URL(src, "http://relay.invalid");
    if (!/^https?:$/.test(url.protocol)) return "그림";
    // 이 PC의 파일은 경로가 값으로 들어 있다(/api/v1/files/content?path=…).
    const target = url.searchParams.get("path") ?? decodeURIComponent(url.pathname);
    const name = target.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
    return /\.[a-z0-9]{2,5}$/i.test(name) ? name : "그림";
  } catch { return "그림"; }
}
