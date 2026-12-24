import type * as Bundle from "../diff-entry";

/* 비교·병합 화면 묶음(/diff.js, 약 460KB)을 처음 쓸 때 받는다. 받지 못하면 다음에 다시 시도한다. */
export type DiffBundle = typeof Bundle;
const DIFF_URL = "/diff.js";
let loading: Promise<DiffBundle> | null = null;

export function loadDiff(): Promise<DiffBundle> {
  loading ??= (import(/* 런타임 주소라 묶지 않는다 */ DIFF_URL) as Promise<DiffBundle>).catch((error: unknown) => { loading = null; throw error; });
  return loading;
}
