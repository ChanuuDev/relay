import { useEffect, useId } from "react";
import { create } from "zustand";

/* 여러 앱 창이 같은 스토어의 창(스페이스 창·봇 설정·그림 크게 보기)을 그릴 때, 먼저 놓인 한 곳에만 뜨게 한다.
   채팅과 Messenger가 함께 열려 있어도 창이 둘 겹치지 않고, 하나만 열려 있어도 그 창이 뜬다. */

const useHosts = create<Record<string, string[]>>(() => ({}));

/** kind의 창을 이 자리가 그려야 하는지. 먼저 놓인 자리가 사라지면 다음 자리가 이어받는다. */
export function useSoleHost(kind: string): boolean {
  const id = useId();
  useEffect(() => {
    useHosts.setState((state) => ({ [kind]: [...(state[kind] ?? []), id] }));
    return () => useHosts.setState((state) => ({ [kind]: (state[kind] ?? []).filter((item) => item !== id) }));
  }, [kind, id]);
  return useHosts((state) => state[kind]?.[0] === id);
}
