/* 이 PC에서 전체 화면 앱(영상·게임·발표)이 떠 있는지. Windows 앱의 독바가 그 위를 가리지 않으려고 묻는다(desktop/src/main/dock.ts).
   Electron에는 알아낼 길이 없어 이 서버가 Windows에 묻는다. 이 PC의 일이므로 원격 모드에서도 원격 서버로 넘기지 않는다(/api/v1/ 밖에 둔 까닭). */

export const FULL_SCREEN_PATH = "/api/local/full-screen";

/** SHQueryUserNotificationState의 값. 2: 전체 화면 앱, 3: 전체 화면 게임(Direct3D), 4: 발표 중 */
const BUSY = new Set([2, 3, 4]);
let ask: (() => number) | null = null;

function windowsState(): number {
  if (!ask) {
    ask = () => 0;
    try {
      const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
      const { symbols } = dlopen("shell32.dll", { SHQueryUserNotificationState: { args: [FFIType.ptr], returns: FFIType.i32 } });
      const out = new Int32Array(1);
      ask = () => (symbols.SHQueryUserNotificationState(ptr(out)) === 0 ? out[0]! : 0);
    } catch { /* 물을 수 없으면 전체 화면이 아닌 것으로 본다. */ }
  }
  return ask();
}

export const isFullScreen = () => process.platform === "win32" && BUSY.has(windowsState());
