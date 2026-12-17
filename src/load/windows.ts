/*
 * Windows의 작업 묶음(Job Object). 명령을 멈춘 채로 만들어 묶음에 넣은 뒤 풀어 주므로, 그 아래에서 생기는 프로세스가 하나도 새지 않는다.
 * 묶음의 손잡이는 실행기만 쥔다. 실행기가 끝나거나 죽으면 Windows가 묶음 안의 프로세스를 모두 끝낸다.
 * 창을 띄우는 시험은 보이지 않는 데스크톱에서 돌려 쓰던 화면에 뜨거나 초점을 가져가지 않게 한다.
 */
import type { Room } from "./policy";

const GENERIC_ALL = 0x1000_0000;
const STD_HANDLES = [0xffff_fff6, 0xffff_fff5, 0xffff_fff4]; // STD_INPUT·OUTPUT·ERROR
const HANDLE_INHERIT = 1, STARTF_USESTDHANDLES = 0x100, STILL_ACTIVE = 259;
const CREATE_SUSPENDED = 0x4, CREATE_UNICODE_ENVIRONMENT = 0x400;
const INVALID_HANDLE = 0xffff_ffff_ffff_ffffn;
/** STARTUPINFOW(x64): lpDesktop 16, dwFlags 60, hStdInput 80·hStdOutput 88·hStdError 96. PROCESS_INFORMATION: hProcess 0, hThread 8, dwProcessId 16. */
const STARTUP_SIZE = 104, PROCESS_SIZE = 24;
/** JOBOBJECTINFOCLASS */
const ACCOUNTING = 1, PROCESS_IDS = 3, EXTENDED_LIMIT = 9, CPU_RATE = 15;
const LIMIT_JOB_MEMORY = 0x200, LIMIT_PRIORITY = 0x20, KILL_ON_CLOSE = 0x2000, BELOW_NORMAL = 0x4000;
const SUSPEND_RESUME = 0x800;

/** 글을 끝이 0인 UTF-16으로. */
const utf16 = (text: string) => { const out = new Uint16Array(text.length + 1); for (let index = 0; index < text.length; index++) out[index] = text.charCodeAt(index); return out; };
/** 인자 하나를 CommandLineToArgvW 규칙으로 묶는다. */
const quote = (value: string) => (value && !/[\s"]/.test(value) ? value : `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`);

function load() {
  const { dlopen, FFIType: t, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const { symbols: user } = dlopen("user32.dll", { CreateDesktopW: { args: [t.ptr, t.ptr, t.ptr, t.u32, t.u32, t.ptr], returns: t.u64 } });
  const { symbols: kernel } = dlopen("kernel32.dll", {
    GetStdHandle: { args: [t.u32], returns: t.u64 },
    SetHandleInformation: { args: [t.u64, t.u32, t.u32], returns: t.i32 },
    CreateProcessW: { args: [t.ptr, t.ptr, t.ptr, t.ptr, t.i32, t.u32, t.ptr, t.ptr, t.ptr, t.ptr], returns: t.i32 },
    ResumeThread: { args: [t.u64], returns: t.u32 },
    TerminateProcess: { args: [t.u64, t.u32], returns: t.i32 },
    GetExitCodeProcess: { args: [t.u64, t.ptr], returns: t.i32 },
    OpenProcess: { args: [t.u32, t.i32, t.u32], returns: t.u64 },
    CloseHandle: { args: [t.u64], returns: t.i32 },
    CreateJobObjectW: { args: [t.ptr, t.ptr], returns: t.u64 },
    AssignProcessToJobObject: { args: [t.u64, t.u64], returns: t.i32 },
    SetInformationJobObject: { args: [t.u64, t.i32, t.ptr, t.u32], returns: t.i32 },
    QueryInformationJobObject: { args: [t.u64, t.i32, t.ptr, t.u32, t.ptr], returns: t.i32 },
    TerminateJobObject: { args: [t.u64, t.u32], returns: t.i32 },
    GlobalMemoryStatusEx: { args: [t.ptr], returns: t.i32 },
  });
  const { symbols: nt } = dlopen("ntdll.dll", { NtSuspendProcess: { args: [t.u64], returns: t.i32 }, NtResumeProcess: { args: [t.u64], returns: t.i32 } });
  return { user, kernel, nt, ptr };
}
let loaded: ReturnType<typeof load> | undefined;
const api = () => (loaded ??= load());

/** 전체 메모리와 지금 쓸 수 있는 메모리(바이트) */
export function memory(): Pick<Room, "memoryTotal" | "memoryFree"> {
  const { kernel, ptr } = api(), status = new Uint8Array(64), view = new DataView(status.buffer);
  view.setUint32(0, status.length, true);
  if (!kernel.GlobalMemoryStatusEx(ptr(status))) throw new Error("메모리 상태를 읽지 못했습니다.");
  return { memoryTotal: Number(view.getBigUint64(8, true)), memoryFree: Number(view.getBigUint64(16, true)) };
}

/** CPU(%)와 메모리(바이트)의 상한이 있는 작업 묶음 */
export class Job {
  private readonly handle: bigint;
  constructor(cpu: number, readonly memoryLimit: number) {
    const { kernel, ptr } = api();
    this.handle = kernel.CreateJobObjectW(null, null);
    if (!this.handle) throw new Error("작업 묶음을 만들지 못했습니다.");
    const limit = new Uint8Array(144), view = new DataView(limit.buffer);
    view.setUint32(16, LIMIT_JOB_MEMORY | LIMIT_PRIORITY | KILL_ON_CLOSE, true);
    view.setUint32(56, BELOW_NORMAL, true);
    view.setBigUint64(120, BigInt(Math.floor(memoryLimit)), true);
    if (!kernel.SetInformationJobObject(this.handle, EXTENDED_LIMIT, ptr(limit), limit.length)) throw new Error("작업 묶음의 메모리 상한을 정하지 못했습니다.");
    this.cpu(cpu);
  }
  /** 이 묶음이 쓸 수 있는 CPU의 상한(전체 코어의 %) */
  cpu(percent: number) {
    const { kernel, ptr } = api(), rate = new Uint32Array([1 | 4, Math.round(percent * 100)]); // ENABLE | HARD_CAP
    if (!kernel.SetInformationJobObject(this.handle, CPU_RATE, ptr(rate), rate.byteLength)) throw new Error("작업 묶음의 CPU 상한을 정하지 못했습니다.");
  }
  add(processHandle: bigint) { return api().kernel.AssignProcessToJobObject(this.handle, processHandle) !== 0; }
  /** 지금까지 쓴 CPU 시간(밀리초)과 살아 있는 프로세스 수, 가장 많이 쓴 메모리(바이트) */
  usage() {
    const { kernel, ptr } = api(), spent = new Uint8Array(48), limit = new Uint8Array(144);
    kernel.QueryInformationJobObject(this.handle, ACCOUNTING, ptr(spent), spent.length, null);
    kernel.QueryInformationJobObject(this.handle, EXTENDED_LIMIT, ptr(limit), limit.length, null);
    const view = new DataView(spent.buffer);
    return { cpu: Number((view.getBigInt64(0, true) + view.getBigInt64(8, true)) / 10_000n), processes: view.getUint32(40, true), memory: Number(new DataView(limit.buffer).getBigUint64(136, true)) };
  }
  private pids(): number[] {
    const { kernel, ptr } = api(), list = new Uint8Array(8 + 8 * 4096), view = new DataView(list.buffer);
    if (!kernel.QueryInformationJobObject(this.handle, PROCESS_IDS, ptr(list), list.length, null)) return [];
    return Array.from({ length: view.getUint32(4, true) }, (_, index) => Number(view.getBigUint64(8 + index * 8, true)));
  }
  private stopped = new Set<number>();
  /** 묶음 전체를 세워 둔다. 세우는 사이에 생긴 프로세스까지 잡으려고 새로 나타나지 않을 때까지 되풀이한다. */
  pause() {
    const { kernel, nt } = api();
    for (let again = true; again;) {
      again = false;
      for (const pid of this.pids()) {
        if (this.stopped.has(pid)) continue;
        const handle = kernel.OpenProcess(SUSPEND_RESUME, 0, pid);
        if (!handle) continue;
        if (nt.NtSuspendProcess(handle) >= 0) { this.stopped.add(pid); again = true; }
        kernel.CloseHandle(handle);
      }
    }
  }
  resume() {
    const { kernel, nt } = api();
    for (const pid of this.stopped) {
      const handle = kernel.OpenProcess(SUSPEND_RESUME, 0, pid);
      if (!handle) continue;
      nt.NtResumeProcess(handle); kernel.CloseHandle(handle);
    }
    this.stopped.clear();
  }
  /** 묶음 안의 프로세스를 모두 끝낸다. */
  stop(code = 1) { api().kernel.TerminateJobObject(this.handle, code); }
  close() { api().kernel.CloseHandle(this.handle); }
}

/** 명령을 묶음 안에서(있으면), 보이지 않는 데스크톱에서(이름을 주면) 돌린다. 표준 입출력은 그대로 물려준다. */
export function launch(command: string[], options: { job?: Job; desktop?: string; env: Record<string, string | undefined> }): { pid: number; exited: Promise<number> } {
  const { user, kernel, ptr } = api();
  const startup = new Uint8Array(STARTUP_SIZE), view = new DataView(startup.buffer);
  view.setUint32(0, STARTUP_SIZE, true);
  // 데스크톱은 쓰는 프로세스가 모두 끝나면 Windows가 없앤다. 같은 이름이 있으면 그것을 연다.
  const desktop = options.desktop ? utf16(options.desktop) : null;
  if (desktop) {
    if (!user.CreateDesktopW(ptr(desktop), null, null, 0, GENERIC_ALL, null)) throw new Error("보이지 않는 데스크톱을 만들지 못했습니다.");
    view.setBigUint64(16, BigInt(ptr(desktop)), true);
  }
  view.setUint32(60, STARTF_USESTDHANDLES, true);
  for (const [index, id] of STD_HANDLES.entries()) {
    const handle = kernel.GetStdHandle(id);
    if (!handle || handle === INVALID_HANDLE) continue;
    kernel.SetHandleInformation(handle, HANDLE_INHERIT, HANDLE_INHERIT);
    view.setBigUint64(80 + index * 8, handle, true);
  }
  const env = utf16(Object.entries(options.env).filter((item): item is [string, string] => item[1] !== undefined)
    .sort(([a], [b]) => (a.toUpperCase() < b.toUpperCase() ? -1 : 1)).map(([key, value]) => `${key}=${value}\0`).join(""));
  const line = utf16(command.map(quote).join(" ")), made = new Uint8Array(PROCESS_SIZE), info = new DataView(made.buffer);
  if (!kernel.CreateProcessW(null, ptr(line), null, null, 1, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, ptr(env), null, ptr(startup), ptr(made))) throw new Error(`명령을 띄우지 못했습니다: ${command[0]}`);
  const handle = info.getBigUint64(0, true), thread = info.getBigUint64(8, true);
  if (options.job && !options.job.add(handle)) {
    kernel.TerminateProcess(handle, 1); kernel.CloseHandle(thread); kernel.CloseHandle(handle);
    throw new Error("명령을 작업 묶음에 넣지 못했습니다.");
  }
  kernel.ResumeThread(thread); kernel.CloseHandle(thread);
  const exited = (async () => {
    const code = new Uint32Array(1);
    try {
      for (;;) {
        if (!kernel.GetExitCodeProcess(handle, ptr(code))) return 1;
        if (code[0] !== STILL_ACTIVE) return code[0]! > 255 ? 1 : code[0]!;
        await Bun.sleep(100);
      }
    } finally { kernel.CloseHandle(handle); }
  })();
  return { pid: info.getUint32(16, true), exited };
}
