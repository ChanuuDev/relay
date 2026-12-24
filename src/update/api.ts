import { RelayError } from "../errors";
import { EVERY_CHOICES } from "./schedule";
import type { UpdateAction, WindowReport } from "./types";
import type { Updater } from "./updater";

/* 화면이 업데이트를 묻고 시키는 자리(GET·POST /api/v1/update). 원격 모드에서도 이 PC가 답한다. */

const ID = /^[A-Za-z0-9_-]{6,64}$/, APP = /^[a-z-]{1,32}$/, RELEASE = /^[A-Za-z0-9._-]{1,120}$/;
const invalid = (message: string): never => { throw new RelayError("INVALID_ARGUMENT", message); };

function readWindow(value: unknown): WindowReport {
  const item = value as Partial<WindowReport> | null;
  if (!item || typeof item !== "object" || !ID.test(String(item.id)) || !["desktop", "mobile", "popout"].includes(String(item.shell)) || typeof item.visible !== "boolean"
    || !Number.isFinite(item.focusedAt) || !(item.app === null || APP.test(String(item.app))) || !(item.held === null || (typeof item.held === "string" && item.held.length <= 80))) return invalid("창의 상태를 읽을 수 없습니다.");
  return { id: item.id!, shell: item.shell!, app: item.app!, visible: item.visible, focusedAt: item.focusedAt!, held: item.held! };
}
export function parseUpdateAction(value: unknown): UpdateAction {
  const body = value as { action?: unknown; window?: unknown; id?: unknown; release?: unknown; minutes?: unknown } | null;
  if (!body || typeof body !== "object") return invalid("동작을 정해 주세요.");
  switch (body.action) {
    case "beat": return { action: "beat", window: readWindow(body.window) };
    case "leave": return ID.test(String(body.id)) ? { action: "leave", id: String(body.id) } : invalid("창을 알 수 없습니다.");
    case "check": case "online": return { action: body.action };
    case "every": return EVERY_CHOICES.includes(body.minutes as number) ? { action: "every", minutes: body.minutes as number } : invalid("고를 수 없는 확인 간격입니다.");
    case "close": case "fold": return RELEASE.test(String(body.release)) ? { action: body.action, release: String(body.release) } : invalid("릴리스를 알 수 없습니다.");
    default: return invalid("모르는 동작입니다.");
  }
}

export async function runUpdateAction(updater: Updater, action: UpdateAction): Promise<unknown> {
  switch (action.action) {
    case "beat":
      await updater.refreshInstalled();
      return updater.beat(action.window);
    case "leave": updater.leave(action.id); break;
    case "check": await updater.check(); break;
    case "online": updater.poke(); break;
    case "every": updater.setEvery(action.minutes); break;
    case "close": updater.close(action.release); break;
    case "fold": updater.fold(action.release); break;
  }
  return updater.view();
}
