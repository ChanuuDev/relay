import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useBotsApp } from "../../lib/bots-app";
import { guardClose } from "../../lib/desktop-store";
import { ConfirmDialog } from "../desktop/confirm-dialog";

type DraftGuard = { dirty: boolean; saving: boolean; leave: (go: () => void) => void };
const Context = createContext<DraftGuard | null>(null);

/** 한 번에 열리는 편집기는 하나다. 저장 중에는 이동하지 않고 초안을 버리기 전에만 묻는다. */
export function useBotDraft(dirty: boolean, saving = false) {
  const guard = useContext(Context);
  useLayoutEffect(() => {
    if (!guard) return;
    guard.dirty = dirty;
    guard.saving = saving;
    return () => { guard.dirty = guard.saving = false; };
  }, [guard, dirty, saving]);
}
export const useLeaveBot = () => useContext(Context)?.leave ?? ((go: () => void) => go());

export function BotDraftBoundary({ children, pane = false }: { children: ReactNode; pane?: boolean }) {
  const [pending, setPending] = useState<(() => void) | null>(null);
  const focus = useRef<HTMLElement | null>(null);
  const guard = useRef<DraftGuard>({ dirty: false, saving: false, leave: (go) => {
    if (guard.current.saving) return;
    if (!guard.current.dirty) return go();
    focus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPending(() => go);
  } });
  const intercept = useCallback((go: () => void) => {
    if (!guard.current.dirty && !guard.current.saving) return false;
    guard.current.leave(go);
    return true;
  }, []);
  useLayoutEffect(() => {
    if (!pane) return;
    useBotsApp.setState({ guard: intercept });
    const clear = guardClose("bots", intercept);
    return () => { clear(); useBotsApp.setState({ guard: undefined }); };
  }, [intercept, pane]);
  return <Context.Provider value={guard.current}>
    {children}
    <ConfirmDialog open={!!pending} title="저장하지 않은 변경을 버릴까요?" description="취소하면 계속 편집할 수 있습니다." confirmLabel="변경 버리기"
      onConfirm={() => { focus.current = null; pending?.(); }} onClose={() => setPending(null)} onCloseFocus={() => focus.current?.focus()} />
  </Context.Provider>;
}
