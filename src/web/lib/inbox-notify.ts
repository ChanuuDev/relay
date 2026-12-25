import { relayIcon } from "./environment";
import type { InboxMessage } from "@relay/core";
import { taskNotifyOn } from "./task-notify";

/* 봇이 일을 마쳤다는 운영체제 알림. 바탕화면(blueprint.ts)과 독바 창(dock.tsx)이 함께 쓴다.
   창마다 알리면 창 수만큼 같은 알림이 뜨므로, 늘 하나만 떠 있는 그 둘만 알린다. */

let permissionPrompted = false;

/** Relay 봇이 끝낸 전달은 작업 상태 알림이 그 결과 한 건으로 알린다. 이 기기에서 그 알림을 받는 중이면 수신함 알림은 건너뛴다. 수신함에만 있는 완료(다른 앱의 봇·웹훅)는 그대로 알린다. */
const covered = (message: InboxMessage) => message.adapterId === "native" && message.deliveryId !== null && taskNotifyOn();

/** 독바가 떠 있는 동안 쥐고 있는 잠금의 이름. 창이 사라지면 브라우저가 푼다. */
const WATCH = "relay-inbox-watch";
/** 늘 보이는 독바 창이 뜰 때 한 번 부른다. 받은 편지함을 이 창이 맡는다고 다른 창에 알린다. */
export function watchInbox() {
  void navigator.locks?.request(WATCH, () => new Promise<void>(() => {})).catch(() => { /* 알리지 못하면 숨은 창도 함께 묻는다. 앱은 같은 알림을 한 번만 띄운다. */ });
}
/** 숨은 바탕화면 창이 받은 편지함을 이어서 물어야 하는가. Windows 앱에 맡아 줄 독바가 없을 때만이고, 브라우저의 가려진 탭은 쉰다. */
export async function inboxUnwatched(): Promise<boolean> {
  if (document.documentElement.dataset.previewInbox !== "1") return false;
  const locks = await navigator.locks?.query().catch(() => null);
  return !locks?.held?.some((lock) => lock.name === WATCH);
}

/** 브라우저에서 운영체제 알림 권한을 사용자가 누른 때에 묻는다(Windows 앱은 앱이 알림을 띄운다). */
export function requestOsNotificationPermission() {
  if (typeof document === "undefined" || document.documentElement.dataset.desktopNotify === "1") return;
  if (typeof Notification === "undefined" || Notification.permission !== "default" || permissionPrompted) return;
  permissionPrompted = true;
  try { void Notification.requestPermission().catch(() => {}); } catch { /* 묻지 못하면 알리지 않는다. */ }
}

/** 수신함을 받을 때마다 부르면 그사이 새로 끝난 일만 골라 준다. 처음 받은 목록은 이미 있던 일이라 고르지 않는다. */
export function finishedWatcher() {
  const seen = new Set<string>();
  let seeded = false;
  return (items: InboxMessage[]): InboxMessage[] => {
    if (typeof document !== "undefined" && document.documentElement.dataset.previewInbox === "1") {
      const completed = items.filter((m) => (m.state === "finished" || m.readAt !== null) && !covered(m)).slice(0, 100);
      window.dispatchEvent(new CustomEvent("relay:preview-inbox", { detail: completed.map((m) =>
        m.readAt === null ? notification(m) : { id: m.id, read: true }) }));
    }
    if (!seeded) {
      seeded = true;
      for (const item of items) if (item.state === "finished" || item.readAt !== null) seen.add(item.id);
      return [];
    }
    const fresh = items.filter((item) => item.state === "finished" && item.readAt === null && !seen.has(item.id));
    for (const item of fresh) seen.add(item.id);
    return fresh;
  };
}

function snippet(body: string, max: number) {
  const flat = body
    .replace(/^#+\s*/gm, "")
    .replace(/```[\s\S]*?```/g, "[코드]")
    .replace(/[`*_~>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function notification(message: InboxMessage) {
  const subject = message.subject || message.blueprintTitle || "작업 완료";
  const text = snippet(message.body, 120);
  const title = `[Relay] ${message.senderName || "봇"} 작업 완료`;
  const body = text && text !== subject ? `${subject} — ${text}` : subject;
  return { id: message.id, title, body };
}

/** 운영체제 알림을 띄운다. open은 브라우저의 알림을 눌렀을 때 부른다(Windows 앱에서는 앱이 relay:open-inbox로 알려 준다). */
export function notifyFinished(message: InboxMessage, open?: () => void) {
  if (covered(message)) return;
  const { title, body } = notification(message);

  // Windows 앱(desktop-tauri/src/bridge.js)은 이 이벤트를 가로채 preventDefault()를 부르고 Windows 알림을 띄운다.
  const event = new CustomEvent("relay:os-notify", { cancelable: true, detail: { id: message.id, title, body } });
  window.dispatchEvent(event);
  if (event.defaultPrevented) return;

  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const note = new Notification(title, { body, tag: `relay-inbox-${message.id}`, icon: relayIcon });
    note.onclick = () => { window.focus(); open?.(); note.close(); };
  } catch { /* 알리지 못해도 수신함에는 남는다. */ }
}
