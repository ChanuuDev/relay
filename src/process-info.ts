import { readlinkSync } from "node:fs";

/** 운영체제가 아는 프로세스의 정체. 응답이 알려 준 PID가 정말 그 서버인지 종료하기 전에 대조한다. */
export interface ProcessInfo { path: string; startedAt: number }

/** 이 프로세스가 시작한 시각(밀리초). health 머리글에 실어 보낸다. */
export const startedAt = Math.round(performance.timeOrigin);

const QUERY_LIMITED = 0x1000;
type Reader = (pid: number) => ProcessInfo | null;
let reader: Reader | null | undefined;

/** FILETIME(1601년부터 100ns)을 밀리초로. */
const fileTime = (value: bigint) => Number(value / 10_000n - 11_644_473_600_000n);

function windowsReader(): Reader {
  const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const { symbols } = dlopen("kernel32.dll", {
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
    CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
    GetProcessTimes: { args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    QueryFullProcessImageNameW: { args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  });
  return (pid) => {
    const handle = symbols.OpenProcess(QUERY_LIMITED, 0, pid);
    if (!handle) return null;
    try {
      const times = new BigUint64Array(4), name = new Uint16Array(32_768), size = new Uint32Array([name.length]);
      if (!symbols.GetProcessTimes(handle, ptr(times), ptr(times, 8), ptr(times, 16), ptr(times, 24))) return null;
      if (!symbols.QueryFullProcessImageNameW(handle, 0, ptr(name), ptr(size))) return null;
      return { path: Buffer.from(name.buffer, 0, size[0]! * 2).toString("utf16le"), startedAt: fileTime(times[0]!) };
    } finally { symbols.CloseHandle(handle); }
  };
}

/** 리눅스에서는 실행 파일의 경로만 안다(시작 시각은 0). 그 밖의 운영체제나 읽지 못하면 null. */
const linuxReader: Reader = (pid) => { try { return { path: readlinkSync(`/proc/${pid}/exe`), startedAt: 0 }; } catch { return null; } };

export function processInfo(pid: number): ProcessInfo | null {
  if (reader === undefined) {
    try { reader = process.platform === "win32" ? windowsReader() : process.platform === "linux" ? linuxReader : null; } catch { reader = null; }
  }
  try { return reader?.(pid) ?? null; } catch { return null; }
}
/** 실행 파일이 그 폴더 안에 있는 프로세스. 시험 환경의 프로세스만 골라 보거나 끝낼 때 쓴다(Windows만). */
export function processesIn(folder: string): { pid: number; path: string }[] {
  if (process.platform !== "win32") return [];
  const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const { symbols, close } = dlopen("kernel32.dll", { K32EnumProcesses: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.i32 } });
  try {
    const ids = new Uint32Array(8192), used = new Uint32Array(1);
    if (!symbols.K32EnumProcesses(ptr(ids), ids.byteLength, ptr(used))) return [];
    const inside = `${folder.replace(/[\\/]+$/, "")}\\`.toLowerCase();
    return Array.from(ids.subarray(0, used[0]! / 4)).flatMap((pid) => { const found = pid ? processInfo(pid) : null; return found?.path.toLowerCase().startsWith(inside) ? [{ pid, path: found.path }] : []; });
  } finally { close(); }
}
/** 이 컴퓨터에서 프로세스의 시작 시각까지 대조할 수 있는가 */
export const canVerifyProcess = () => process.platform === "win32" && processInfo(process.pid) !== null;
