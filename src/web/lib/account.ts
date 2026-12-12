import { dropDrafts } from "./chat-drafts";
import type { Credentials } from "./remote-api";

/* 브라우저 모드에서 계정이 바뀔 때 앞사람의 자취를 남기지 않는다. 화면 모양과 창 배치처럼 이 기기의 것은 그대로 둔다. */

const ACCOUNT_KEY = "relay-web-account";
/** 보던 자리. 로그아웃하면 지운다. */
const PLACES = ["relay-chat-v1", "relay-mobile-app", "relay-mobile-visits", "relay-bp-view", "relay-notes-view-v1"];
/** 보내지 못한 변경. 같은 사람이 다시 로그인하면 이어 보내야 하므로 다른 사람이 들어올 때만 지운다. */
const UNSENT = ["relay-notes-pending-v1", "relay-planner-pending-v1", "relay-blueprints-pending-v1", "relay-calculator-pending-v1"];

/** 보던 자리와 쓰다 만 글을 지운다. 바로 뒤에 화면을 새로 연다. */
export function forgetPlaces(keys: readonly string[] = PLACES) {
  dropDrafts();
  try { for (const key of keys) localStorage.removeItem(key); } catch { /* 저장소가 없으면 남은 것도 없다. */ }
}

/** 이 브라우저를 마지막으로 쓴 계정인지 본다. 다르면 앞 계정의 것을 지우고 true를 돌려준다(화면을 새로 열어야 한다). 주소와 이름은 남기지 않고 해시만 둔다. */
export async function claimBrowser({ url, user }: Credentials): Promise<boolean> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${url}\n${user ?? ""}`));
  const mark = Array.from(new Uint8Array(digest).slice(0, 12), (byte) => byte.toString(16).padStart(2, "0")).join("");
  try {
    const before = localStorage.getItem(ACCOUNT_KEY);
    localStorage.setItem(ACCOUNT_KEY, mark);
    if (!before || before === mark) return false;
  } catch { return false; }
  forgetPlaces([...PLACES, ...UNSENT]);
  return true;
}
