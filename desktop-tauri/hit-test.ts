import { dlopen, FFIType, ptr } from "bun:ffi";
import assert from "node:assert/strict";

const { symbols } = dlopen("user32.dll", {
  WindowFromPoint: { args: [FFIType.u64], returns: FFIType.u64 },
  GetAncestor: { args: [FFIType.u64, FFIType.u32], returns: FFIType.u64 },
  GetWindowThreadProcessId: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u32 },
  GetWindowRgn: { args: [FFIType.u64, FFIType.u64], returns: FFIType.i32 },
  SetThreadDpiAwarenessContext: { args: [FFIType.i64], returns: FFIType.i64 },
});
const { symbols: gdi } = dlopen("gdi32.dll", {
  CreateRectRgn: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.u64 },
  PtInRegion: { args: [FFIType.u64, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  DeleteObject: { args: [FFIType.u64], returns: FFIType.i32 },
});

const [pid, left, top, x, y] = process.argv.slice(2).map(Number);
symbols.SetThreadDpiAwarenessContext(-4n);
function root(x: number, y: number) {
  const point = (BigInt(y >>> 0) << 32n) | BigInt(x >>> 0);
  return symbols.GetAncestor(symbols.WindowFromPoint(point), 2);
}
const dock = root(left + x, top + y);
const owner = new Uint32Array(1);
symbols.GetWindowThreadProcessId(dock, ptr(owner));
assert.equal(owner[0], pid);
const region = gdi.CreateRectRgn(0, 0, 0, 0);
try {
  assert(symbols.GetWindowRgn(dock, region) > 1);
  assert(gdi.PtInRegion(region, x, y));
  assert(!gdi.PtInRegion(region, 2, 2));
  assert.notEqual(root(left + 2, top + 2), dock);
  console.log("Win32 icon hit and transparent corner OK");
} finally {
  gdi.DeleteObject(region);
}
