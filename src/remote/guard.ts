import { environmentConflict } from "@relay/core";
import { environment } from "../environment";
import { RelayError } from "../errors";

/*
 * 시험 환경이 인증값을 보내기 전에, 그 주소가 시험 서버인지 인증 없이 먼저 묻는다. 주소를 바꾸거나 저장소를 옮기거나 설정 파일을 되살려도 같은 길을 지난다.
 * 운영은 서버를 등록할 때(testRemoteConnection) 한 번 확인하고, 명령마다 다시 묻지 않는다.
 */
const passed = new Map<string, Promise<void>>();

async function verify(url: string, signal?: AbortSignal) {
  const response = await fetch(`${url}/api/v1/health`, { redirect: "manual", headers: { Accept: "application/json" }, signal: signal ?? AbortSignal.timeout(5_000) });
  let body: unknown = null;
  if (response.ok) try { body = await response.json(); } catch { /* 아래에서 거른다 */ }
  const relay = (body as { schemaVersion?: unknown } | null)?.schemaVersion === 1;
  const conflict = relay ? environmentConflict(environment().kind, body) : "이 주소가 시험 서버인지 확인하지 못해 로그인 정보를 보내지 않았습니다.";
  if (conflict) throw new RelayError("ENVIRONMENT_MISMATCH", conflict, 2, 409);
}

/** 확인이 끝난 주소는 이 프로세스에서 다시 묻지 않는다. 실패하면 다음에 다시 묻는다. */
export function guardRemote(url: string, signal?: AbortSignal): Promise<void> {
  if (environment().kind !== "staging") return Promise.resolve();
  let waiting = passed.get(url);
  if (!waiting) {
    waiting = verify(url, signal);
    passed.set(url, waiting);
    waiting.catch(() => passed.delete(url));
  }
  return waiting;
}
export const forgetGuards = () => passed.clear();
