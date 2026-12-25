import { useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, FileDiff } from "lucide-react";
import type { ChatMessage, ChatSpace } from "@relay/core";
import type { Session } from "../../../session/session.types";
import type { AppId } from "../../lib/app-config";
import { openApp } from "../../lib/app-intent";
import { browserMode, currentCredentials } from "../../lib/browser-mode";
import { useChat } from "../../lib/chat";
import { useSpaces } from "../../lib/chat-spaces";
import { useDesktop } from "../../lib/desktop-store";
import { barePath, parentOf, peerRef } from "../../lib/files";
import { changeAt, nameOf, useGit, useGitGlance } from "../../lib/git";
import { foldersOf, useSpaceFolder } from "../../lib/pcs";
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

/** 파일 탐색기와 뷰어가 곁눈으로 보는 변경. 저장소의 설정에는 git status가 돌리는 명령(filter.<이름>.clean)이 적혀 있을 수 있어, 들여다보기만 한 저장소의 변경은 읽지 않는다.
 *  사람이 고른 저장소, 곧 Git 앱에서 연 적이 있거나 스페이스의 작업 폴더가 든 저장소만 읽는다. */
export function useChosenGlance(folder: string | null, live: boolean) {
  const repo = useGit((state) => state.repo), recent = useGit((state) => state.recent), spaces = useSpaces((state) => state.items);
  const chosen = useMemo(() => [...(repo ? [repo] : []), ...recent].map(({ path }) => path).concat(foldersOf(spaces)), [repo, recent, spaces]);
  return useGitGlance(folder, live, live, chosen);
}

/** 이 파일이 저장소의 바뀐 파일이면 그 비교를 여는 일. 아니면 null이다. */
export function useFileChange(path: string | null, live: boolean): (() => void) | null {
  const { repo, status } = useChosenGlance(path === null ? null : parentOf(path), live);
  return repo && path !== null && changeAt(status, path) ? () => void openApp("git", { path: repo.path, file: path }) : null;
}

/** 어느 PC에서 한 일의 경로를 여기서 여는 경로로. 다른 PC에서 한 일이면 그 PC를 앞에 적는다. */
function usePcPath(deviceId: string | null | undefined): (path: string) => string {
  const { data: health } = useQuery(resource<HealthData>("/api/v1/health", false)), chatPc = useChat((state) => state.pc?.id);
  const known = deviceId && deviceId !== "local" ? deviceId : null;
  // 브라우저로 연 화면에는 「이 PC」가 없으므로 늘 어느 PC인지 밝힌다.
  const pc = browserMode ? known ?? currentCredentials()?.pc ?? chatPc ?? null : health?.remote && known !== health.remote.deviceId ? known : null;
  return (path) => (pc ? peerRef(pc, path) : path);
}

/** 세션이 일한 폴더를 Git으로 여는 일. 다른 PC에서 기록한 세션이면 그 PC의 폴더를 연다. 저장소에서 한 일이 아니면 null이다. */
export function useSessionRepo({ git, deviceId, workingDirectory }: Session): (() => void) | null {
  const at = usePcPath(deviceId);
  return git ? () => void openApp("git", { path: at(workingDirectory) }) : null;
}

/** 더하고 지운 줄의 수. 바뀐 줄이 없으면(그림이나 이름만 바뀜) 비운다. */
export function LineCounts({ added, deleted }: { added: number; deleted: number }) {
  const one = (count: number, sign: string, tone: string, what: string) => count > 0 && <span data-tone={tone}><span aria-hidden="true">{sign}{count.toLocaleString("ko-KR")}</span><span className="sr-only">{count.toLocaleString("ko-KR")}줄 {what}</span></span>;
  return added > 0 || deleted > 0 ? <span className="git-lines">{one(added, "+", "add", "더함")}{one(deleted, "−", "cut", "지움")}</span> : null;
}

/** 끝난 답 아래: 그 답을 하는 동안 바뀐 파일의 수. 누르면 Git에서 그 차례의 비교가 열린다. 저장소가 여럿이면 이름과 함께 하나씩 둔다. */
export function ReplyChanges({ message: { activity }, deviceId }: { message: ChatMessage; /** 그 답을 한 PC */ deviceId: string | null | undefined }) {
  // 다른 버전의 Relay가 적은 답일 수 있어 아는 모양만 쓴다.
  const at = usePcPath(deviceId), changes = (Array.isArray(activity?.changes) ? activity.changes : []).filter((item) => typeof item?.run === "string" && typeof item.path === "string" && item.files > 0);
  return changes.length > 0 && <div className="chat-turns">{changes.map(({ run, path, files, added, deleted }) => {
    const name = nameOf(path.replaceAll("\\", "/")), count = files.toLocaleString("ko-KR");
    return <button key={path} type="button" className="chat-turn" data-tooltip={`답하는 동안 ${barePath(path)}에서 바뀐 파일을 비교합니다`} onClick={() => void openApp("git", { path: at(path), turn: run })}>
      <FileDiff aria-hidden="true" />{changes.length > 1 && <strong>{name}</strong>}<span>파일 {count}개 바뀜</span><LineCounts added={added} deleted={deleted} /><ChevronRight aria-hidden="true" />
    </button>;
  })}</div>;
}
