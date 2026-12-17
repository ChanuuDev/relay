import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { version } from "../../package.json";
import { compiled, isBuild, productionPaths } from "../environment";
import { isVersion } from "../release/offer";

/* 이 PC에 깔린 Relay의 버전. 지금 답하는 서버의 버전이 아니라 설치된 파일을 본다(서버를 띄운 뒤 파일만 바뀌었을 수 있다). */

export interface DeviceInstall { cli: string | null; app: string | null }

/** 실행 파일에 적힌 파일 버전(X.Y.Z). 없거나 읽지 못하면 null */
export function fileVersion(file: string): string | null {
  if (process.platform !== "win32" || !existsSync(file)) return null;
  const library = dlopen("version.dll", {
    GetFileVersionInfoSizeW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u32 },
    GetFileVersionInfoW: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
  });
  try {
    const name = Buffer.from(`${file}\0`, "utf16le"), size = library.symbols.GetFileVersionInfoSizeW(ptr(name), null);
    if (!size) return null;
    const block = Buffer.alloc(size);
    if (!library.symbols.GetFileVersionInfoW(ptr(name), 0, size, ptr(block))) return null;
    // VS_FIXEDFILEINFO는 정해진 서명으로 시작하고, 8바이트 뒤에 주.부.수정.빌드 번호가 있다.
    const at = block.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe]));
    if (at < 0) return null;
    const high = block.readUInt32LE(at + 8), low = block.readUInt32LE(at + 12);
    return `${high >>> 16}.${high & 0xffff}.${low >>> 16}`;
  } finally { library.close(); }
}

const asked = new Map<string, { stamp: string; version: string | null }>();
/** 설치된 relay의 버전. 지금 도는 것이 그 파일이면 묻지 않고, 아니면 파일이 바뀔 때만 한 번 물어본다. */
async function cliVersion(file: string): Promise<string | null> {
  let stamp: string;
  try { const { mtimeMs, size } = statSync(file); stamp = `${mtimeMs}:${size}`; } catch { return null; }
  const known = asked.get(file);
  if (known?.stamp === stamp) return known.version;
  let found: string | null = null;
  try {
    const run = Bun.spawn([file, "version", "--json"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", windowsHide: true, timeout: 20_000 });
    const answer = JSON.parse(await new Response(run.stdout).text()) as { version?: unknown };
    found = isVersion(answer.version) ? answer.version : null;
  } catch { /* 물어볼 수 없는 파일 */ }
  asked.set(file, { stamp, version: found });
  return found;
}

const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
export async function deviceInstalled(): Promise<DeviceInstall> {
  const test = isBuild() ? process.env.RELAY_TEST_INSTALLED : undefined;
  if (test) return { cli: null, app: null, ...JSON.parse(test) as Partial<DeviceInstall> };
  const { bin, app } = productionPaths(), file = path.join(bin, process.platform === "win32" ? "relay.exe" : "relay");
  let cli = existsSync(file) ? await cliVersion(file) : null;
  if (!cli && compiled() && samePath(process.execPath, file)) cli = version;
  return { cli, app: fileVersion(path.join(app, "Relay.exe")) };
}
