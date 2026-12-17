// 숨김 데스크톱에 뜬 창의 주인(PID)과 제목을 JSON으로 적는다.
import { dlopen, FFIType, ptr } from "bun:ffi";
if (process.env.RELAY_HIDDEN_DESKTOP !== "1") throw Error("Run via scripts/full-speed.ts");
const { symbols } = dlopen("user32.dll", {
  FindWindowExW: { args: [FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  GetWindowThreadProcessId: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u32 },
  GetWindowTextW: { args: [FFIType.u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
});
const found: { pid: number; title: string; visible: boolean }[] = [];
for (let hwnd = symbols.FindWindowExW(0, 0, 0, 0); hwnd; hwnd = symbols.FindWindowExW(0, hwnd, 0, 0)) {
  const owner = new Uint32Array(1), text = new Uint16Array(512);
  symbols.GetWindowThreadProcessId(hwnd, ptr(owner));
  const length = symbols.GetWindowTextW(hwnd, ptr(text), text.length);
  if (length) found.push({ pid: owner[0]!, title: Buffer.from(text.buffer, 0, length * 2).toString("utf16le"), visible: !!symbols.IsWindowVisible(hwnd) });
}
console.log(JSON.stringify(found));
