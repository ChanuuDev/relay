import { dlopen, FFIType, ptr } from "bun:ffi";

// 검증이 띄우는 창(데스크톱 앱 시험의 Electron 창, 콘솔 창)이 사용자 화면에 뜨거나 초점을 가져가지 않게,
// 명령을 보이지 않는 Windows 데스크톱에서 돌린다. 그 아래에 생기는 프로세스는 같은 데스크톱을 물려받는다.

/** 이미 보이지 않는 데스크톱 안이면 다시 만들지 않는다. */
const INSIDE = "RELAY_HIDDEN_DESKTOP";
const NAME = "RelayTest";

const GENERIC_ALL = 0x1000_0000;
const STD_HANDLES = [0xffff_fff6, 0xffff_fff5, 0xffff_fff4]; // STD_INPUT·OUTPUT·ERROR
const HANDLE_INHERIT = 1, STARTF_USESTDHANDLES = 0x100, STILL_ACTIVE = 259;
const INVALID_HANDLE = 0xffff_ffff_ffff_ffffn;
/** STARTUPINFOW(x64): lpDesktop 16, dwFlags 60, hStdInput 80·hStdOutput 88·hStdError 96. PROCESS_INFORMATION: hProcess 0, hThread 8. */
const STARTUP_SIZE = 104, PROCESS_SIZE = 24;

/** 글을 끝이 0인 UTF-16으로. */
const utf16 = (text: string) => Uint16Array.from({ length: text.length + 1 }, (_, index) => (index < text.length ? text.charCodeAt(index) : 0));
/** 인자 하나를 CommandLineToArgvW 규칙으로 묶는다. */
const quote = (value: string) => (value && !/[\s"]/.test(value) ? value : `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`);

/** 명령을 보이지 않는 데스크톱에서 돌리고 종료 코드를 돌려준다. 그럴 수 없거나 그럴 까닭이 없으면 null이다. */
export async function runHidden(command: string[]): Promise<number | null> {
  if (process.platform !== "win32" || process.env[INSIDE]) return null;
  try {
    const { symbols: user } = dlopen("user32.dll", {
      CreateDesktopW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr], returns: FFIType.u64 },
    });
    const { symbols: kernel } = dlopen("kernel32.dll", {
      GetStdHandle: { args: [FFIType.u32], returns: FFIType.u64 },
      SetHandleInformation: { args: [FFIType.u64, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
      SetEnvironmentVariableW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      CreateProcessW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.i32, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      GetExitCodeProcess: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
      CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
    });
    // 데스크톱은 쓰는 프로세스가 모두 끝나면 Windows가 없앤다. 같은 이름이 있으면 그것을 연다.
    const name = utf16(NAME);
    if (!user.CreateDesktopW(ptr(name), null, null, 0, GENERIC_ALL, null)) return null;

    const startup = new Uint8Array(STARTUP_SIZE), view = new DataView(startup.buffer);
    const desktop = utf16(NAME);
    view.setUint32(0, STARTUP_SIZE, true);
    view.setBigUint64(16, BigInt(ptr(desktop)), true);
    view.setUint32(60, STARTF_USESTDHANDLES, true);
    for (const [index, id] of STD_HANDLES.entries()) {
      const handle = kernel.GetStdHandle(id);
      if (!handle || handle === INVALID_HANDLE) continue;
      kernel.SetHandleInformation(handle, HANDLE_INHERIT, HANDLE_INHERIT);
      view.setBigUint64(80 + index * 8, handle, true);
    }
    const key = utf16(INSIDE), on = utf16("1"), line = utf16(command.map(quote).join(" "));
    kernel.SetEnvironmentVariableW(ptr(key), ptr(on));
    const made = new Uint8Array(PROCESS_SIZE), info = new DataView(made.buffer);
    if (!kernel.CreateProcessW(null, ptr(line), null, null, 1, 0, null, null, ptr(startup), ptr(made))) return null;
    const handle = info.getBigUint64(0, true);
    kernel.CloseHandle(info.getBigUint64(8, true));
    const code = new Uint32Array(1);
    for (;;) {
      if (!kernel.GetExitCodeProcess(handle, ptr(code))) return 1;
      if (code[0] !== STILL_ACTIVE) return code[0]! > 255 ? 1 : code[0]!;
      await Bun.sleep(100);
    }
  } catch {
    // 데스크톱을 만들지 못해도 검증은 돌린다.
    return null;
  }
}
