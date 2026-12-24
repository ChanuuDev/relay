import { useEffect, useState } from "react";
import type * as Bundle from "../diff-entry";

/* 비교·병합 화면 묶음(/diff.js, 약 460KB)을 처음 쓸 때 받는다. 받지 못하면 다음에 다시 시도한다. */
export type DiffBundle = typeof Bundle;
const DIFF_URL = "/diff.js";
let loading: Promise<DiffBundle> | null = null;

export function loadDiff(): Promise<DiffBundle> {
  loading ??= (import(/* 런타임 주소라 묶지 않는다 */ DIFF_URL) as Promise<DiffBundle>).catch((error: unknown) => { loading = null; throw error; });
  return loading;
}
/** 화면에서 쓸 묶음. 아직 받지 못했으면 null이고, 실패했으면 retry로 다시 받는다. */
export function useDiffBundle() {
  const [bundle, setBundle] = useState<DiffBundle | null>(null), [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false);
    loadDiff().then((found) => { if (live) setBundle(found); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [attempt]);
  return { bundle, failed, retry: () => setAttempt((n) => n + 1) };
}
