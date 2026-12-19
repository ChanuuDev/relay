import { createContext, useContext, useEffect, useLayoutEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import type { AppId } from "../lib/app-config";
import type { Side } from "./nav";

/* 앱 화면의 곁 칸(목록·속성)을 모바일 패널로 옮기는 자리. 앱은 원래 구성 요소를 그대로 그리고, 모바일에서는 그 칸이 왼쪽·오른쪽 패널 안에 나타난다.
   숨은 데스크톱 창을 조작하는 것이 아니라 같은 구성 요소를 다른 자리에 그리는 것이라, 동작과 상태가 하나뿐이다. */

/** 이 나무를 그리는 앱. 데스크톱 화면에서는 null이다. */
export const MobileApp = createContext<AppId | null>(null);
export const useMobileApp = () => useContext(MobileApp);

/** 앱마다 패널 안에 하나씩 둔 자리(DOM). shell.tsx가 채운다. */
export const useSlots = create<{ places: Record<string, HTMLElement | null>; titles: Record<string, string> }>(() => ({ places: {}, titles: {} }));
const slotKey = (app: AppId, side: Side | "top") => `${app}:${side}`;
export const setPlace = (app: AppId, side: Side | "top", element: HTMLElement | null) =>
  useSlots.setState((state) => (state.places[slotKey(app, side)] === element ? state : { places: { ...state.places, [slotKey(app, side)]: element } }));

/** 곁 칸을 패널에 그린다. 패널이 닫혀 있어도 붙어 있으므로 검색어와 스크롤이 그대로 남는다. title은 패널의 머리말이다. */
export function PanelSlot({ side, title, children }: { side: Side | "top"; title?: string; children: ReactNode }) {
  const app = useMobileApp();
  const key = app ? slotKey(app, side) : "";
  const place = useSlots((state) => state.places[key]);
  useLayoutEffect(() => {
    if (!app || !title) return;
    useSlots.setState((state) => ({ titles: { ...state.titles, [key]: title } }));
    return () => useSlots.setState((state) => { const titles = { ...state.titles }; delete titles[key]; return { titles }; });
  }, [app, key, title]);
  return place ? createPortal(children, place) : null;
}
export const usePanelTitle = (app: AppId, side: Side) => useSlots((state) => state.titles[slotKey(app, side)]);

/** 상단 바 가운데의 이름. 화면(screens)이 지금 항목의 이름을 올린다. 올리지 않으면 앱 이름만 보인다. */
export const useHeading = create<Partial<Record<AppId, { title: string; subtitle?: string }>>>(() => ({}));
export function Heading({ title, subtitle }: { title: string; subtitle?: string }) {
  const app = useMobileApp();
  useEffect(() => { if (app) useHeading.setState({ [app]: { title, ...(subtitle ? { subtitle } : {}) } }); }, [app, title, subtitle]);
  return null;
}

/** 안내(되돌리기·결과). 모바일에서는 패널에 가리지 않도록 화면 맨 위 층에 띄운다. */
export function Floating({ children }: { children: ReactNode }) {
  const place = useMobileApp() ? document.getElementById("m-toasts") : null;
  return place ? createPortal(children, place) : <>{children}</>;
}

/** 모바일에서만 그린다. */
export function MobileOnly({ children }: { children: ReactNode }) { return useMobileApp() ? <>{children}</> : null; }

