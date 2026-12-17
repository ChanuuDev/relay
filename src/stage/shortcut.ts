import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { environment } from "../environment";
import icon from "../web/public/icons/stage/app-192.png" with { type: "file" };
import type { Stage } from "./store";

/* 시작 메뉴의 「Relay Staging」 바로가기. 운영의 「Relay」 바로가기와 이름·아이콘·대상이 다르다. */

const NAME = "Relay Staging.lnk";
function startMenu(): string | null {
  if (process.platform !== "win32") return null;
  const { mark } = environment();
  const roaming = mark ? path.join(mark.production.home, "AppData", "Roaming") : process.env.APPDATA;
  return roaming ? path.join(roaming, "Microsoft", "Windows", "Start Menu", "Programs") : null;
}
/** PNG 하나를 Windows 아이콘 그릇에 담는다. */
function ico(png: Uint8Array): Uint8Array {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4); head[6] = 192; head[7] = 192; head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png.length, 14); head.writeUInt32LE(22, 18);
  return Buffer.concat([head, png]);
}

/** 고른 후보의 시험 앱을 가리키게 한다. 앱이 없는 빌드면 바로가기를 만들지 않는다. 실패해도 시험 환경은 쓸 수 있으므로 까닭만 돌려준다. */
export async function placeShortcut(stage: Stage, candidate: string): Promise<string | null> {
  const folder = startMenu(), target = stage.desktop(candidate);
  if (!folder || !existsSync(target)) return null;
  const image = stage.at("stage.ico"), link = path.join(folder, NAME);
  writeFileSync(image, ico(await Bun.file(icon).bytes()));
  mkdirSync(folder, { recursive: true });
  const script = "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:STAGE_LINK);$s.TargetPath=$env:STAGE_TARGET;$s.WorkingDirectory=$env:STAGE_ROOT;$s.IconLocation=\"$env:STAGE_ICON,0\";$s.Description='Relay 시험 환경';$s.Save()";
  const env = { ...process.env, STAGE_LINK: link, STAGE_TARGET: target, STAGE_ROOT: stage.root, STAGE_ICON: image };
  delete (env as NodeJS.ProcessEnv).PSModulePath;
  const run = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { env, stdout: "ignore", stderr: "ignore", windowsHide: true });
  return run.exitCode === 0 && existsSync(link) ? link : null;
}
export function removeShortcut() {
  const folder = startMenu();
  if (folder) rmSync(path.join(folder, NAME), { force: true });
}
