import { create } from "zustand";
import { onIntent } from "./app-intent";

/* Bots 앱이 지금 보이는 것. 봇 전부가 보이는 메인(none), 봇 하나의 설정, 새 봇 만들기, 스킬 보관함 가운데 하나다.
   봇과 스킬 자체는 native-bots.ts가 읽고 쓰고, 여기에는 무엇을 골랐는지만 둔다. */

export type BotsTab = "settings" | "soul" | "memory" | "skills" | "materials" | "connectors" | "schedules";
export type BotsView = { kind: "none" } | { kind: "bot"; id: string; tab?: BotsTab } | { kind: "create" } | { kind: "skills"; name?: string };

interface BotsAppState {
  view: BotsView;
  /** 마지막으로 연 봇. 메인으로 돌아오면 그 카드로 초점을 돌려준다. */
  last: string | null;
  guard?: (proceed: () => void) => boolean;
  show(view: BotsView, force?: boolean): void;
}

export const useBotsApp = create<BotsAppState>((set, get) => ({
  view: { kind: "none" }, last: null,
  show(view, force = false) {
    const proceed = () => set(view.kind === "bot" ? { view, last: view.id } : { view });
    if (!force && get().guard?.(proceed)) return;
    proceed();
  },
}));

/** 뒤로 가기가 돌아올 자리의 이름. */
export const botsPlace = (view: BotsView): string | null => (view.kind === "bot" ? `bot:${view.id}` : view.kind === "skills" ? "skills" : view.kind === "create" ? "create" : null);
export function showBotsPlace(item: string | null) {
  const { show } = useBotsApp.getState();
  if (item?.startsWith("bot:")) show({ kind: "bot", id: item.slice(4) });
  else if (item === "skills") show({ kind: "skills" });
  else show({ kind: "none" });
}

// 다른 앱이 봇의 설정이나 스킬 보관함을 열라고 한다(채팅의 봇 설정 창 등).
onIntent("bots", (intent) => useBotsApp.getState().show(intent.act === "skills" ? { kind: "skills", ...(intent.name ? { name: intent.name } : {}) } : { kind: "bot", id: intent.id, ...(intent.tab ? { tab: intent.tab } : {}) }));
