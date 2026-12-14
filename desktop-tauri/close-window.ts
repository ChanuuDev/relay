// 숨김 데스크톱에서 시험 앱의 지정한 창 하나에만 OS 닫기 요청을 보낸다.
import { dlopen, FFIType, ptr } from "bun:ffi";
import assert from "node:assert/strict";
const { symbols } = dlopen("user32.dll", {
  FindWindowExW: { args: [FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  GetWindowThreadProcessId: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u32 },
  PostMessageW: { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.u64], returns: FFIType.i32 },
});
assert.equal(process.env.RELAY_HIDDEN_DESKTOP, "1");
const [pid, title] = process.argv.slice(2);
const name = Buffer.from(title + " · Relay Preview\0", "utf16le");
const owner = new Uint32Array(1);
let hwnd = 0;
do {
  hwnd = Number(symbols.FindWindowExW(0, hwnd, 0, ptr(name)));
  assert(hwnd, "window missing");
  symbols.GetWindowThreadProcessId(hwnd, ptr(owner));
} while (owner[0] !== Number(pid));
assert(symbols.PostMessageW(hwnd, 0x10, 0, 0));
