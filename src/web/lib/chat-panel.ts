import { create } from "zustand";

/* 채팅 왼쪽 패널(봇 목록과 지난 채팅). 대화를 읽을 때는 접어 두고, 대화 제목 왼쪽의 단추로 펼친다. 펼친 채로 두면 다음에도 펼쳐 연다.
   좁은 창에서는 대화 위로 미끄러져 나오는 서랍이 되고, 고르거나 바깥을 누르면 들어간다. 서랍을 열었던 것은 기억하지 않는다. */

const KEY = "relay-chat-panel-v1";
const remembered = () => { try { return localStorage.getItem(KEY) === "open"; } catch { return false; } };

interface ChatPanelState {
  /** 넓은 창에서 펼쳐 두었나 */
  open: boolean;
  /** 창이 좁아 서랍으로 쓴다(styles.css의 컨테이너 쿼리가 정한다) */
  narrow: boolean;
  drawer: boolean;
  toggle(): void;
  /** 서랍을 넣는다. 넓은 창의 패널은 그대로 둔다. */
  tuck(): void;
  measure(narrow: boolean): void;
}
export const useChatPanel = create<ChatPanelState>((set, get) => ({
  open: remembered(), narrow: false, drawer: false,
  toggle: () => {
    if (get().narrow) { set((state) => ({ drawer: !state.drawer })); return; }
    const open = !get().open;
    set({ open });
    try { localStorage.setItem(KEY, open ? "open" : "closed"); } catch { /* 기억하지 못해도 접고 펼칠 수 있다. */ }
  },
  tuck: () => { if (get().drawer) set({ drawer: false }); },
  measure: (narrow) => { if (get().narrow !== narrow) set({ narrow, drawer: false }); },
}));
