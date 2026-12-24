import { killTree } from "../bots/native/shim";

/* git과 그것이 띄운 훅을 통째로 끝내기. Windows의 taskkill /T는 부모가 먼저 끝난 프로세스를 놓치는데 Git Bash가 돌리는 훅이 그렇다. 그래서 작업 묶음(Job Object)에 넣어 둔다. */
function load() {
  if (process.platform !== "win32") return null;
  try {
    const { dlopen, FFIType: t } = require("bun:ffi") as typeof import("bun:ffi");
    return dlopen("kernel32.dll", {
      OpenProcess: { args: [t.u32, t.i32, t.u32], returns: t.u64 }, CloseHandle: { args: [t.u64], returns: t.i32 },
      CreateJobObjectW: { args: [t.ptr, t.ptr], returns: t.u64 }, AssignProcessToJobObject: { args: [t.u64, t.u64], returns: t.i32 }, TerminateJobObject: { args: [t.u64, t.u32], returns: t.i32 },
    }).symbols;
  } catch { return null; }
}
let kernel: ReturnType<typeof load> | undefined;
const SET_QUOTA_AND_TERMINATE = 0x101;

/** 방금 띄운 프로세스를 묶는다. kill은 그 아래에서 생긴 것까지 모두 끝낸다. release는 묶음만 풀고, 훅이 일부러 남긴 프로세스는 그대로 둔다. */
export function leash(pid: number): { kill(): void; release(): void } {
  const api = (kernel ??= load());
  let job = 0n;
  if (api) {
    const made = api.CreateJobObjectW(null, null), handle = made ? api.OpenProcess(SET_QUOTA_AND_TERMINATE, 0, pid) : 0n;
    if (handle && api.AssignProcessToJobObject(made, handle)) job = made; else if (made) api.CloseHandle(made);
    if (handle) api.CloseHandle(handle);
  }
  const release = () => { if (job) { api!.CloseHandle(job); job = 0n; } };
  return { kill() { if (job) api!.TerminateJobObject(job, 1); else killTree(pid); release(); }, release };
}
