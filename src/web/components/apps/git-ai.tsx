import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Popover } from "radix-ui";
import { GitCommitHorizontal, LoaderCircle, Sparkles, X } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, type GitReview } from "@relay/core";
import { openApp } from "../../lib/app-intent";
import { say } from "../../lib/feedback";
import { readStatus, useGit, type GitStatus } from "../../lib/git";
import { askGitBot, gitBots, mergePrompt, messagePrompt } from "../../lib/git-ai";
import { act, occupied, useGoing } from "../../lib/git-run";
import { useSync } from "../../lib/git-sync";
import { countOf, picksOf, useAmend, useChosen, useMessage, workOf, writeMessage } from "../../lib/git-work";
import { PanelSlot, useMobileApp } from "../../mobile/slots";
import { Button } from "../ui/button";
import { OptionSelect } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Route, whyNot } from "./git-sync";

type Props = { repo: string; status: GitStatus; old?: boolean; field?: boolean };
type Draft = { message: string; selection: string };
const changed = "브랜치나 고른 변경이 달라졌습니다. 다시 확인해 주세요.";

// 제목 표시줄과 커밋 칸의 팝오버가 같은 봇을 쓰고, 어느 쪽에서 시작해도 커밋 칸에 진행을 표시한다.
function useAiState() {
  const [choice, choose] = useState<{ repo: string; id: string } | null>(null);
  const [writing, setWriting] = useState<string | null>(null);
  return { choice, choose, writing, setWriting };
}
const AiContext = createContext<ReturnType<typeof useAiState> | null>(null);

export function GitAiScope({ children }: { children: ReactNode }) {
  return <AiContext.Provider value={useAiState()}>{children}</AiContext.Provider>;
}

function selectionOf(repo: string, { repo: { branch, head, state }, files }: GitStatus) {
  const work = workOf(repo);
  return JSON.stringify([branch, head, state, work.amend, work.made, work.message, picksOf(work, files)]);
}

export function GitAi({ repo, status, old, field = false }: Props) {
  const mobile = useMobileApp() !== null, client = useQueryClient(), sync = useSync(repo), doing = useGoing(repo);
  const { choice, choose, writing, setWriting } = useContext(AiContext)!;
  const chosen = choice?.repo === repo ? choice.id : "";
  const [open, setOpen] = useState(false), [review, setReview] = useState<GitReview | null>(null);
  const [busy, setBusy] = useState(""), [error, setError] = useState(""), [thread, setThread] = useState(""), [draft, setDraft] = useState<Draft | null>(null);
  const task = useRef<AbortController | null>(null);
  const bots = useQuery({ queryKey: ["git-ai-bots", repo], queryFn: () => gitBots(repo), enabled: open, retry: false, refetchOnWindowFocus: false });
  const items = bots.data ?? [], bot = items.find((item) => item.id === chosen) ?? (!chosen && items.length === 1 ? items[0] : null);
  const { repo: { branch, head, name, state }, upstream } = status;
  const picks = picksOf(useChosen(repo), status.files), message = useMessage(repo), amend = useAmend(repo, head);
  const blocked = old ? "저장소가 있는 PC의 Relay를 업데이트해 주세요." : doing ? "다른 Git 작업이 끝나면 다시 시도해 주세요." : null;
  const noMessage = blocked ?? (state ? "진행 중인 Git 작업을 먼저 마쳐 주세요." : !picks.length && !(amend && status.files.length) ? "변경 목록에서 커밋할 파일을 골라 주세요." : null);
  const moved = review && (review.branch !== branch || review.head !== head || review.upstream !== upstream?.name);
  const noMerge = blocked ?? whyNot(status, false).pull ?? (moved ? changed : !head ? "첫 커밋이 있어야 병합할 수 있습니다." : !status.remotes?.length ? "이어진 원격 저장소가 없습니다." : null);
  const ready = bot && !bots.error && !bots.isFetching && !busy;
  const reset = () => { setReview(null); setError(""); setThread(""); setDraft(null); setBusy(""); };
  const cancel = () => {
    if (!task.current) return;
    task.current.abort();
    task.current = null;
    setWriting(null);
  };
  const toggle = (next: boolean) => {
    cancel();
    if (next) reset();
    setOpen(next);
  };
  useEffect(() => cancel, []);
  const close = () => toggle(false);
  const apply = async (result: Draft, signal: AbortSignal) => {
    const fresh = await readStatus(repo, signal);
    signal.throwIfAborted();
    if (selectionOf(repo, fresh) !== result.selection || occupied(repo)) throw new Error(changed);
    writeMessage(repo, result.message);
    useGit.getState().show("changes", mobile);
    close();
    say("커밋 메시지를 입력했습니다. 내용을 확인한 뒤 커밋하세요.", "done");
  };

  async function run() {
    if (!ready || !bot || task.current || (review ? noMerge || status.bots.length : noMessage)) return;
    const controller = new AbortController(), { signal } = controller;
    task.current = controller;
    setError("");
    try {
      if (draft) { setBusy("고른 변경을 확인하는 중"); await apply(draft, signal); return; }
      setThread("");
      if (!review) {
        const selection = selectionOf(repo, status);
        setWriting(repo);
        setBusy(`${bot.name} · 커밋 메시지를 작성하는 중`);
        const answer = await askGitBot(repo, bot.id, messagePrompt(repo, status, picks, amend), signal, setThread);
        if (typeof answer?.message !== "string" || !answer.message.trim()) throw new Error("커밋 메시지를 받지 못했습니다. 채팅을 확인해 주세요.");
        const result = { message: answer.message.trim(), selection };
        if (message.trim()) setDraft(result);
        else await apply(result, signal);
        return;
      }
      setBusy(`${review.upstream}에서 가져오는 중`);
      const fetched = await act(client, repo, { do: "fetch", review }, () => {});
      signal.throwIfAborted();
      if (fetched?.state !== "done" || !fetched.commit) { close(); return; }
      if (!fetched.count) { close(); say("가져올 커밋이 없습니다."); return; }
      const reviewed = { ...review, tip: fetched.commit };
      setBusy(`${bot.name} · 커밋 ${fetched.count}개를 검토하는 중`);
      const answer = await askGitBot(repo, bot.id, mergePrompt(repo, reviewed), signal, setThread);
      if (answer?.merge !== true || typeof answer.reason !== "string" || !answer.reason.trim()) {
        throw new Error(answer.merge === false && typeof answer.reason === "string" && answer.reason.trim() ? answer.reason : "병합 가능 여부를 확인하지 못했습니다. 채팅을 확인해 주세요.");
      }
      const fresh = await readStatus(repo, signal);
      signal.throwIfAborted();
      if (fresh.bots.length) throw new Error("다른 봇이 이 저장소에서 작업 중입니다. 작업이 끝난 뒤 다시 시도해 주세요.");
      close();
      sync.join("merge", reviewed);
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error && !(err instanceof SyntaxError) ? err.message : "봇의 답을 읽지 못했습니다. 채팅을 확인해 주세요.");
    } finally {
      if (task.current === controller) { task.current = null; setBusy(""); setWriting(null); }
    }
  }

  const label = field ? "커밋 메시지 AI 도구" : "Git AI 도구";
  const trigger = <Popover.Trigger asChild><Button type="button" variant="ghost" size="icon-sm" className={field ? "git-message-ai" : mobile ? "m-round" : undefined} aria-label={label} title={open ? undefined : label}><Sparkles aria-hidden="true" /></Button></Popover.Trigger>;
  return <Popover.Root open={open} onOpenChange={toggle}>
    {field && <span className="git-message-progress" role="status" aria-hidden={writing !== repo} aria-label="커밋 메시지 생성 중"><LoaderCircle className="git-spin" aria-hidden="true" /></span>}
    {mobile && !field ? <PanelSlot side="top">{trigger}</PanelSlot> : trigger}
    <Popover.Portal>
      <Popover.Content className="git-menu git-ai material-menu" aria-label="Git AI 도구" side={field ? "top" : "bottom"} align={field ? "center" : "end"} sideOffset={6} collisionPadding={12}>
        <header><h2 className="git-ask-title"><Sparkles aria-hidden="true" />Git AI 도구</h2>
          <Popover.Close asChild><Button type="button" size="icon-sm" variant="ghost" aria-label="닫기"><X /></Button></Popover.Close></header>
        <div className="git-ask-body">
          <p>{name} · {branch ?? "브랜치 없음"}</p>
          {bots.isFetching ? <p role="status">봇을 불러오는 중…</p>
            : bots.error ? <><p role="alert">{bots.error.message}</p><Button variant="outline" size="sm" onClick={() => void bots.refetch()}>다시 시도</Button></>
            : !items.length ? <><p>이 저장소가 있는 PC에서 사용할 수 있는 봇이 없습니다.</p><Button variant="outline" size="sm" onClick={() => { close(); void openApp("bots"); }}>봇 관리 열기</Button></>
            : <OptionSelect label="요청할 봇" value={bot?.id ?? ""} disabled={!!busy || !!draft} onChange={(id) => { choose({ repo, id }); setError(""); setThread(""); }}
              options={[{ value: "", label: "요청할 봇 선택", disabled: true }, ...items.map((item) => ({ value: item.id, label: `${item.name} · ${NATIVE_BOT_ENGINE_LABELS[item.engine]}` }))]} />}
          {busy ? <div className="git-ai-wait" role="status"><LoaderCircle className="git-spin" aria-hidden="true" />{busy}</div>
            : draft ? <><p>기존 커밋 메시지를 바꿀까요?</p><Textarea className="git-message" aria-label="생성한 커밋 메시지" value={draft.message} onChange={(event) => setDraft({ ...draft, message: event.target.value })} /></>
            : review ? <><Route from={review.upstream} to={review.branch} />
              <p>{noMerge ?? "원격 커밋을 가져와 봇이 양쪽 변경을 검토합니다. 병합해도 된다는 답을 받으면 현재 브랜치에 합칩니다. 충돌하면 멈추고 원격으로 보내지 않습니다."}</p>
              {status.bots.length > 0 && <p className="git-ask-bots">작업 중인 봇이 있습니다. 작업이 끝나면 병합할 수 있습니다.</p>}</>
            : <>
              <button type="button" className="git-choice" disabled={!ready || !!noMessage} onClick={() => void run()}>
                <strong><GitCommitHorizontal aria-hidden="true" />커밋 메시지 생성</strong>
                <span>{noMessage ?? `${amend ? "앞 커밋과 " : ""}${countOf(picks)}의 변경을 요약해 커밋 메시지를 작성합니다.`}</span>
              </button>
              <button type="button" className="git-choice" disabled={!ready || !!noMerge} onClick={() => { if (head && branch && upstream) setReview({ branch, head, upstream: upstream.name }); setError(""); setThread(""); }}>
                <strong><Sparkles aria-hidden="true" />스마트 병합</strong>
                <span>{noMerge ?? `${upstream?.name}에서 가져와 검토한 뒤 ${branch}에 병합합니다.`}</span>
              </button>
            </>}
          {error && <p role="alert">{error}</p>}
          <p className="git-ai-note">{busy ? "닫으면 자동 적용을 중단합니다. 봇 작업은 채팅에서 계속됩니다." : "선택한 봇이 저장소를 읽습니다. 요청과 답은 새 채팅에 남습니다."}</p>
        </div>
        {(thread || (!busy && (review || draft))) && <footer>
          {thread && <Button type="button" size="sm" variant="ghost" onClick={() => { close(); void openApp("chat", { thread }); }}>채팅 보기</Button>}
          {!busy && (review || draft) && <>
            <Button type="button" size="sm" variant="outline" onClick={reset}>뒤로</Button>
            <Button type="button" size="sm" disabled={!ready || (review ? !!noMerge || !!status.bots.length : !draft?.message.trim() || !!noMessage)} onClick={() => void run()}>{review ? "검토 후 병합" : "커밋 메시지 바꾸기"}</Button>
          </>}
        </footer>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
