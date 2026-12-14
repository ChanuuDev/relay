import { closeSync, fstatSync, lstatSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";

/**
 * Electron끼리는 requestSingleInstanceLock이 조율한다. Windows에서 이 파일을
 * 열어 두면 같은 데이터 폴더를 사용하는 Tauri의 share_mode(0)와 서로 배타적이다.
 * 파일 자체는 남겨 두고 프로세스가 끝날 때 OS가 핸들을 회수하게 한다.
 */
export function holdDesktopLock(directory: string): boolean {
  if (process.platform !== "win32") return true;
  let fd: number | undefined;
  try {
    mkdirSync(directory, { recursive: true });
    const file = path.join(directory, "relay-desktop.lock");
    const previous = lstatSync(file, { throwIfNoEntry: false });
    if (previous && !previous.isFile()) return false;
    fd = openSync(file, "a+");
    const opened = fstatSync(fd, { bigint: true });
    const current = lstatSync(file, { bigint: true });
    if (current.isFile() && opened.dev === current.dev && opened.ino === current.ino) return true;
  } catch { /* 다른 앱의 잠금과 접근 오류 모두 시작을 보류한다. */ }
  if (fd !== undefined) closeSync(fd);
  return false;
}
