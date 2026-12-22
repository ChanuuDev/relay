// 숨김 데스크톱에서 시험 앱 창의 표시·배치와 OS 닫기 동작을 확인한다.
import { dlopen, FFIType, ptr } from "bun:ffi";
import assert from "node:assert/strict";
const { symbols } = dlopen("user32.dll", {
  FindWindowExW: { args: [FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  GetWindowThreadProcessId: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u32 },
  GetWindowLongW: { args: [FFIType.u64, FFIType.i32], returns: FFIType.u32 },
  IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
  IsZoomed: { args: [FFIType.u64], returns: FFIType.i32 },
  IsIconic: { args: [FFIType.u64], returns: FFIType.i32 },
  GetClientRect: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
  ShowWindow: { args: [FFIType.u64, FFIType.i32], returns: FFIType.i32 },
  GetWindowRect: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
  SetWindowPos: {
    args: [FFIType.u64, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u32],
    returns: FFIType.i32,
  },
  PostMessageW: { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.u64], returns: FFIType.i32 },
});
assert.equal(process.env.RELAY_HIDDEN_DESKTOP, "1");
const [pid, title, action] = process.argv.slice(2);
const owner = new Uint32Array(1);
if (action === "cancel-dialog") {
  const cls = Buffer.from("#32770\0", "utf16le");
  let dlg = 0;
  while ((dlg = Number(symbols.FindWindowExW(0, dlg, ptr(cls), 0)))) {
    symbols.GetWindowThreadProcessId(dlg, ptr(owner));
    if (owner[0] === Number(pid) && symbols.IsWindowVisible(dlg)) {
      assert(symbols.PostMessageW(dlg, 0x10, 0, 0));
      console.log("1");
      process.exit(0);
    }
  }
  console.log("0");
  process.exit(0);
}
const tray = action === "display-change" || action === "resume" || action === "dismiss";
const name = Buffer.from((tray ? "RelayPreviewTray" : action === "visible" || action === "bounds" || action === "frame"
  ? "Relay Preview · " + title : title + " · Relay Preview") + "\0", "utf16le");
let hwnd = 0;
do {
  hwnd = Number(symbols.FindWindowExW(0, hwnd, 0, ptr(name)));
  assert(hwnd, "window missing");
  symbols.GetWindowThreadProcessId(hwnd, ptr(owner));
} while (owner[0] !== Number(pid));
if (action === "dismiss") {
  assert(symbols.PostMessageW(hwnd, 0x1f, 0, 0));
} else if (action === "frame") {
  const menuClass = Buffer.from("#32768\0", "utf16le");
  let popup = 0;
  while ((popup = Number(symbols.FindWindowExW(0, popup, ptr(menuClass), 0)))) {
    symbols.GetWindowThreadProcessId(popup, ptr(owner));
    if (owner[0] === Number(pid) && symbols.IsWindowVisible(popup)) break;
  }
  console.log(JSON.stringify({ menu: !!popup, caption: !!(symbols.GetWindowLongW(hwnd, -16) & 0xc00000),
    direct: !!(symbols.GetWindowLongW(hwnd, -20) & 0x200000) }));
} else if (tray) {
  assert(symbols.PostMessageW(hwnd, action === "resume" ? 0x218 : 0x7e, action === "resume" ? 18 : 32, 0));
} else if (action === "caption") {
  const rect = new Int32Array(4), client = new Int32Array(4);
  assert(symbols.GetWindowRect(hwnd, ptr(rect)));
  assert(symbols.GetClientRect(hwnd, ptr(client)));
  console.log(JSON.stringify({ extra: rect[3] - rect[1] - client[3], max: !!symbols.IsZoomed(hwnd), min: !!symbols.IsIconic(hwnd) }));
} else if (action === "unminimize") {
  assert(symbols.IsIconic(hwnd));
  symbols.ShowWindow(hwnd, 9);
} else if (action === "bounds") {
  const rect = new Int32Array(4);
  assert(symbols.GetWindowRect(hwnd, ptr(rect)));
  console.log(JSON.stringify([rect[0], rect[1], rect[2] - rect[0], rect[3] - rect[1]]));
} else if (action === "visible") console.log(Number(!!symbols.IsWindowVisible(hwnd)));
else if (action === "move") {
  // 크기·차례·초점은 두고 자리만 옮긴다.
  assert(symbols.SetWindowPos(hwnd, 0, Number(process.argv[5]), Number(process.argv[6]), 0, 0, 0x15));
} else if (action === "move-max-close") {
  assert(symbols.SetWindowPos(hwnd, 0, 90, 85, 760, 580, 4));
  symbols.ShowWindow(hwnd, 3);
  assert(symbols.IsZoomed(hwnd));
  assert(symbols.PostMessageW(hwnd, 0x10, 0, 0));
} else if (action === "restore") {
  assert(symbols.IsZoomed(hwnd));
  symbols.ShowWindow(hwnd, 9);
  const rect = new Int32Array(4);
  assert(symbols.GetWindowRect(hwnd, ptr(rect)));
  assert.deepEqual([...rect], [90, 85, 850, 665]);
} else if (!action) assert(symbols.PostMessageW(hwnd, 0x10, 0, 0));
else throw Error("unknown window operation");
