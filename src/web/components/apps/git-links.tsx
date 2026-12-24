import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileDiff } from "lucide-react";
import type { ChatSpace } from "@relay/core";
import type { Session } from "../../../session/session.types";
import type { AppId } from "../../lib/app-config";
import { openApp } from "../../lib/app-intent";
import { browserMode, currentCredentials } from "../../lib/browser-mode";
import { useChat } from "../../lib/chat";
import { useDesktop } from "../../lib/desktop-store";
import { parentOf, peerRef } from "../../lib/files";
import { changeAt, useGitGlance } from "../../lib/git";
import { useSpaceFolder } from "../../lib/pcs";
import { resource, type HealthData } from "../../lib/queries";
import { useMobileNav } from "../../mobile/nav";
import { InfoRow } from "../../mobile/panel";
import { useMobileApp } from "../../mobile/slots";

/* 다른 앱에서 Git 창으로 들어오는 길. 저장소가 아닌 곳에서는 아무것도 보이지 않는다. */

/** 앱이 눈에 보이는가. 휴대폰은 다른 앱을 보는 동안에도 다녀온 앱을 열어 두므로 앞에 있을 때만이다. */
export function useSeen(app: AppId): boolean {
  const mobile = useMobileApp() !== null;
  return useDesktop(({ focused, windows }) => (mobile ? focused === app : windows[app].open && !windows[app].minimized));
}

/** 채팅 머리의 「변경」. 스페이스의 폴더가 저장소이면 바뀐 파일의 수와 함께 보인다. */
export function ChatChanges({ space, working }: { space: ChatSpace; /** 봇이 일하고 있다 */ working: boolean }) {
  const { root } = useSpaceFolder(space), { repo, status, refresh } = useGitGlance(root, useSeen("chat")), count = status?.total ?? 0;
  // 수가 사라지는 동안에는 앞의 수를 그대로 둔다.
  const last = useRef(count);
  if (count > 0) last.current = count;
  // 대화를 열 때와 봇의 차례가 끝났을 때는 다음에 읽을 때를 기다리지 않고 바로 센다. 보지 않는 동안 끝난 차례도 있다.
  useEffect(() => { if (!working) refresh(); }, [working, refresh]);
  if (!repo) return null;
  const files = `${count.toLocaleString("ko-KR")}개`;
  return <button type="button" className="chat-changes" aria-label={count ? `변경 ${files} 보기` : "변경 보기"} data-tooltip={count ? `커밋하지 않은 파일 ${files}를 비교합니다` : status ? "커밋하지 않은 변경이 없습니다" : "커밋하지 않은 변경을 봅니다"}
    onClick={() => void openApp("git", { path: repo.path })}>
    <FileDiff aria-hidden="true" /><span>변경</span><b data-on={count > 0 ? "" : undefined} aria-hidden="true"><span key={last.current}>{last.current.toLocaleString("ko-KR")}</span></b>
  </button>;
}

/** 휴대폰의 대화 정보에 놓는 「변경 보기」. 수는 패널을 연 동안에만 읽는다. */
export function ChatChangesRow({ space }: { space: ChatSpace }) {
  const open = useMobileNav((state) => state.panel === "right"), seen = useSeen("chat"), { root } = useSpaceFolder(space), { repo, status } = useGitGlance(root, seen, seen && open);
  return repo && <li><InfoRow icon={FileDiff} title="변경 보기" note={!status ? "바뀐 파일을 세고 있습니다" : status.total ? `바뀐 파일 ${status.total.toLocaleString("ko-KR")}개` : "커밋하지 않은 변경이 없습니다"} onClick={() => void openApp("git", { path: repo.path })} /></li>;
}

/** 이 파일이 저장소의 바뀐 파일이면 그 비교를 여는 일. 아니면 null이다. */
export function useFileChange(path: string | null, live: boolean): (() => void) | null {
  const { repo, status } = useGitGlance(path === null ? null : parentOf(path), live);
  return repo && path !== null && changeAt(status, path) ? () => void openApp("git", { path: repo.path, file: path }) : null;
}

/** 세션이 일한 폴더를 Git으로 여는 일. 다른 PC에서 기록한 세션이면 그 PC의 폴더를 연다. 저장소에서 한 일이 아니면 null이다. */
export function useSessionRepo({ git, deviceId, workingDirectory }: Session): (() => void) | null {
  const { data: health } = useQuery(resource<HealthData>("/api/v1/health", false)), chatPc = useChat((state) => state.pc?.id);
  if (!git) return null;
  const known = deviceId && deviceId !== "local" ? deviceId : null;
  // 브라우저로 연 화면에는 「이 PC」가 없으므로 늘 어느 PC인지 밝힌다.
  const pc = browserMode ? known ?? currentCredentials()?.pc ?? chatPc ?? null : health?.remote && known !== health.remote.deviceId ? known : null;
  return () => void openApp("git", { path: pc ? peerRef(pc, workingDirectory) : workingDirectory });
}
