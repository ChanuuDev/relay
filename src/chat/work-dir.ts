import { opendirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { spaceFolderName, type NativeBot, type NativeBotEngine, type WorkDirProblem } from "@relay/core";
import { checkTrialPath } from "../staging";
import type { DeviceFiles } from "./device-files";

/*
 * 스페이스의 작업 디렉토리를 이 PC에서 쓸 수 있는지 본다. 쓸 수 없으면 까닭을 가려 알리고, 다른 폴더에서는 절대 실행하지 않는다.
 * 알리는 글에는 폴더 이름만 적는다. 이 글은 채팅 저장소에 남으므로 절대 경로를 싣지 않는다.
 */

export type WorkDirCheck = { ok: true; path: string } | { ok: false; kind: WorkDirProblem; message: string };

const NOT_ELSEWHERE = "다른 폴더에서는 실행하지 않았습니다.";
const bad = (kind: WorkDirProblem, message: string): WorkDirCheck => ({ ok: false, kind, message });
const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/** inner가 outer이거나 그 아래인지. 둘 다 실제 경로여야 한다. */
function within(inner: string, outer: string): boolean {
  if (same(inner, outer)) return true;
  const relative = path.relative(outer, inner);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** 폴더가 지금 있고 열 수 있는지 본다. 링크를 풀어 쓴 실제 경로를 돌려준다. */
export function probeWorkDir(target: string): WorkDirCheck {
  const name = spaceFolderName(target);
  if (!path.isAbsolute(target)) return bad("unknown", "작업 디렉토리는 이 PC의 절대 경로여야 합니다.");
  let real: string;
  try {
    real = realpathSync(target);
    if (!statSync(real).isDirectory()) return bad("missing", `작업 디렉토리 「${name}」는 폴더가 아닙니다. 스페이스 설정에서 폴더를 다시 골라 주세요. ${NOT_ELSEWHERE}`);
    opendirSync(real).closeSync();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return bad("missing", `작업 디렉토리 「${name}」를 찾을 수 없습니다. 지워졌거나 옮겨졌습니다. 폴더를 되돌리거나 스페이스 설정에서 다시 골라 주세요. ${NOT_ELSEWHERE}`);
    return bad("denied", `작업 디렉토리 「${name}」를 열 권한이 없습니다. 폴더의 권한을 확인하거나 스페이스 설정에서 다른 폴더를 골라 주세요. ${NOT_ELSEWHERE}`);
  }
  try { checkTrialPath(real); } catch (error) { return bad("denied", `${(error as Error).message} ${NOT_ELSEWHERE}`); }
  return { ok: true, path: real };
}

/** 저장소가 준 작업 디렉토리(`relay-device://` 참조나 경로)를 이 PC의 폴더로 풀고 살핀다. */
export function openWorkDir(files: Pick<DeviceFiles, "resolvePath">, stored: string): WorkDirCheck {
  const target = files.resolvePath(stored);
  if (target === null) return bad("unknown", `이 PC에서 스페이스의 작업 디렉토리를 알 수 없습니다(다른 PC에서 정했거나 이 PC의 기록이 지워졌습니다). 스페이스 설정에서 폴더를 다시 골라 주세요. ${NOT_ELSEWHERE}`);
  return probeWorkDir(target);
}

/**
 * 이 봇이 이 에이전트로 그 폴더에서 시작해도 되는지. 스페이스는 봇의 권한을 넓히지 않는다:
 * 전체 액세스가 아닌 봇은 봇 설정의 프로젝트 폴더 안에서만 시작한다. Antigravity는 지침과 말 더하기가 집 폴더에 묶여 있어 다른 폴더에서 띄우지 않는다.
 */
export function fitWorkDir(bot: Pick<NativeBot, "name" | "level" | "projectPaths">, engine: NativeBotEngine, folder: string): WorkDirCheck {
  const name = spaceFolderName(folder);
  if (engine === "antigravity") return bad("engine", "Antigravity는 작업 디렉토리를 정한 스페이스에서 아직 실행할 수 없습니다. 다른 에이전트를 고르거나 스페이스의 작업 디렉토리를 비워 주세요.");
  if (bot.level === "full") return { ok: true, path: folder };
  const allowed = bot.projectPaths.some((item) => { try { return within(folder, realpathSync(item)); } catch { return false; } });
  if (!allowed) return bad("outside", `봇 「${bot.name}」은 작업 디렉토리 「${name}」에서 일할 수 없습니다. 봇 설정의 프로젝트 폴더에 이 폴더를 더하거나 다른 봇을 골라 주세요. ${NOT_ELSEWHERE}`);
  return { ok: true, path: folder };
}
