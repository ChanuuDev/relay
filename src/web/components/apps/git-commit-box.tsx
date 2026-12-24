import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { GitCommitHorizontal, LoaderCircle } from "lucide-react";
import type { GitCommitDetail, GitPick } from "@relay/core";
import { say } from "../../lib/feedback";
import { commitQuery, UNFINISHED, type GitStatus } from "../../lib/git";
import { useGoing } from "../../lib/git-run";
import { useSync } from "../../lib/git-sync";
import { committed, setAmend, useAmend, useMessage, workOf, writeMessage } from "../../lib/git-work";
import { collapseHeight, expandHeight } from "../../lib/motion";
import type { PcOf } from "../../lib/pcs";
import { usePresence } from "../../lib/presence";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Textarea } from "../ui/textarea";

/* 커밋 칸. 데스크톱은 목록 아래에 늘 있고, 휴대폰은 아래에서 올라온다(mobile/screens/git.tsx). */

/** 이보다 길면 이력의 표에서 제목이 잘리기 쉽다. */
const SUBJECT = 72;

/** 커밋에 넣을 파일의 수 */
export function countOf(picks: readonly GitPick[]): string {
  const part = picks.filter((pick) => pick.lines).length;
  return `파일 ${picks.length.toLocaleString()}개${part ? `(일부 ${part.toLocaleString()}개)` : ""}`;
}
/** 여기서 커밋할 수 없는 저장소에서 커밋 칸을 대신하는 말. 커밋할 수 있으면 null이다. */
export function noCommit({ repo: { state }, doing }: GitStatus, old: boolean, pc: PcOf | null): string | null {
  if (old) return `${pc?.name ?? "이 PC"}의 Relay가 옛 버전이라 여기서 커밋할 수 없습니다. 업데이트하면 할 수 있습니다.`;
  return state && `${UNFINISHED[state]}에는 여기서 커밋하거나 되돌릴 수 없습니다. ${doing === undefined ? "터미널에서" : "위의 단추로"} 마무리해 주세요.`;
}

/** 커밋 칸의 조각을 놓는 법. push는 보낼 원격이 없으면 아무것도 그리지 않는다. */
export type CommitLayout = (parts: { field: ReactNode; count: string; commit: (className?: string) => ReactNode; push: (className?: string) => ReactNode }) => ReactNode;

/** 커밋 칸의 상태와 하는 일. layout이 조각을 자리에 놓는다. */
export function CommitBox({ repo, status, picks, autoFocus, onSend, layout }: {
  repo: string; status: GitStatus; picks: GitPick[]; autoFocus?: boolean;
  /** 커밋을 시작했다 */
  onSend?: () => void;
  layout: CommitLayout;
}) {
  const { repo: { head, branch }, upstream, bots, remotes } = status, message = useMessage(repo), amend = useAmend(repo, head), doing = useGoing(repo), client = useQueryClient(), sync = useSync(repo), text = useRef<HTMLTextAreaElement>(null);
  const [asking, setAsking] = useState(false), pushing = useRef(false), able = !!remotes?.length && branch !== null;
  const first = message.split("\n", 1)[0]!.length, sent = amend && upstream !== null && !upstream.gone && upstream.ahead === 0;
  const about = usePresence(sent ? "이미 원격에 있는 커밋입니다. 고치면 다음에 보낼 때 거절될 수 있습니다." : null, expandHeight, collapseHeight);
  const reason = doing ? "다른 Git 작업이 끝나면 커밋할 수 있습니다." : !picks.length && !amend ? "커밋할 파일을 골라 주세요." : !message.trim() ? "커밋 글을 써 주세요." : null;

  async function fix(on: boolean) {
    const query = commitQuery(repo, head, null);
    if (!on) {
      setAmend(repo, null);
      // 채워 준 글을 고치지 않았으면 함께 걷는다.
      if (client.getQueryData<GitCommitDetail>(query.queryKey)?.message === workOf(repo).message) writeMessage(repo, "");
      return;
    }
    setAmend(repo, head);
    if (workOf(repo).message.trim()) return;
    const last = await client.fetchQuery(query).catch(() => null);
    // 읽는 사이에 글을 쓰기 시작했거나 도로 껐으면 그대로 둔다.
    if (last?.message && workOf(repo).amend === head && !workOf(repo).message.trim()) writeMessage(repo, last.message);
  }
  const send = () => { sync.commit({ message, amend, head, files: picks, push: pushing.current }, () => committed(repo, message, picks)); onSend?.(); };
  const commit = (push: boolean) => {
    pushing.current = push;
    if (push && !able) say("이어 둔 원격 저장소가 없어 보낼 수 없습니다.");
    else if (reason) { if (!message.trim() && !doing) text.current?.focus(); say(reason); }
    // 봇이 고치던 도중의 내용이 커밋될 수 있어 한 번 묻는다.
    else if (bots.length) setAsking(true); else send();
  };

  return <>
    {layout({
      count: amend && !picks.length ? "글만 고침" : picks.length ? countOf(picks) : "고른 파일 없음",
      field: <>
        <Textarea ref={text} className="git-message" value={message} placeholder="커밋 글" aria-label="커밋 글" spellCheck={false} autoFocus={autoFocus} onChange={(event) => writeMessage(repo, event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) { event.preventDefault(); commit(event.shiftKey); } }} />
        <div className="git-write-options">
          {head && <label data-tooltip="새로 만들지 않고 마지막 커밋에 더합니다(amend)"><Checkbox checked={amend} onChange={(event) => void fix(event.target.checked)} />앞 커밋 고치기</label>}
          {first > SUBJECT && <small data-tooltip={`첫 줄이 ${SUBJECT}자를 넘으면 이력에서 제목이 잘릴 수 있습니다`}>첫 줄 {first}자</small>}
        </div>
        {about.value && <div ref={about.box}><p className="git-write-about" role="status">{about.value}</p></div>}
      </>,
      commit: (className) => <Button type="button" size="sm" className={className} aria-disabled={reason !== null || undefined} title={reason ?? "커밋 (Ctrl+Enter)"} onClick={() => commit(false)}>
        {doing === "commit" ? <><LoaderCircle className="git-spin" aria-hidden="true" />커밋하는 중</> : "커밋"}</Button>,
      push: (className) => able && doing !== "commit" && <Button type="button" size="sm" variant="secondary" className={className} aria-disabled={reason !== null || undefined} title={reason ?? "커밋하고 원격으로 보내기 (Ctrl+Shift+Enter)"} onClick={() => commit(true)}>커밋하고 보내기</Button>,
    })}
    <ConfirmDialog open={asking} tone="plain" icon={<GitCommitHorizontal />} title="봇이 작업하고 있습니다. 고른 내용만 커밋할까요?" confirmLabel={pushing.current ? "커밋하고 보내기" : "커밋"} onConfirm={send} onClose={() => setAsking(false)} onCloseFocus={() => text.current?.focus()}
      description={<p>지금 이 폴더에서 일하는 봇: {bots.join(", ")}. 고치던 파일이 있으면 지금까지 고친 만큼만 커밋됩니다.</p>} />
  </>;
}
