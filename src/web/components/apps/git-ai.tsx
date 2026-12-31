import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Popover } from "radix-ui";
import { GitCommitHorizontal, LoaderCircle, Sparkles, X } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, type GitReview, type GitReviewed } from "@relay/core";
import { openApp } from "../../lib/app-intent";
import { say } from "../../lib/feedback";
import { readStatus, useGit, type GitStatus } from "../../lib/git";
import { askGitBot, gitBots, mergePrompt, messagePrompt, pushPrompt } from "../../lib/git-ai";
import { act, occupied, useGoing } from "../../lib/git-run";
import { useSync } from "../../lib/git-sync";
import { countOf, picksOf, useAmend, useChosen, useMessage, workOf, writeMessage } from "../../lib/git-work";
import { PanelSlot, useMobileApp } from "../../mobile/slots";
import { Button } from "../ui/button";
import { OptionSelect } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Route, whyNot } from "./git-sync";
import { sizable } from "../desktop/panel-size";

type Props = { repo: string; status: GitStatus; old?: boolean; field?: boolean };
type Draft = { message: string; selection: string };
type Review = { kind: "merge" | "push"; target: GitReview; plan?: { reviewed: GitReviewed; count: number; reason: string } };
const changed = "브랜치나 고른 변경이 달라졌습니다. 다시 확인해 주세요.";
const moved = (target: GitReview, status: GitStatus) => target.branch !== status.repo.branch || target.head !== status.repo.head || target.upstream !== status.upstream?.name || status.upstream.gone;

async function checkTarget(repo: string, target: GitReview, signal: AbortSignal) {
  const fresh = await readStatus(repo, signal);
  signal.throwIfAborted();
  if (moved(target, fresh) || fresh.repo.state || occupied(repo)) throw new Error(changed);
  if (fresh.bots.length) throw new Error("다른 봇이 이 저장소에서 작업 중입니다. 작업이 끝난 뒤 다시 시도해 주세요.");
  return fresh;
}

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
  const [open, setOpen] = useState(false), [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(""), [error, setError] = useState(""), [thread, setThread] = useState(""), [draft, setDraft] = useState<Draft | null>(null);
  const task = useRef<AbortController | null>(null);
  const bots = useQuery({ queryKey: ["git-ai-bots", repo], queryFn: () => gitBots(repo), enabled: open, retry: false, refetchOnWindowFocus: false });
  const items = bots.data ?? [], bot = items.find((item) => item.id === chosen) ?? (!chosen && items.length === 1 ? items[0] : null);
  const { repo: { branch, head, name, state }, upstream } = status;
  const picks = picksOf(useChosen(repo), status.files), message = useMessage(repo), amend = useAmend(repo, head);
  const blocked = old ? "저장소가 있는 PC의 Relay를 업데이트해 주세요." : doing ? "다른 Git 작업이 끝나면 다시 시도해 주세요." : null;
  const noMessage = blocked ?? (state ? "진행 중인 Git 작업을 먼저 마쳐 주세요." : !picks.length && !(amend && status.files.length) ? "변경 목록에서 커밋할 파일을 골라 주세요." : null);
  const noReview = blocked ?? whyNot(status, false).pull ?? (review && moved(review.target, status) ? changed : !head ? "첫 커밋이 필요합니다." : !status.remotes?.length ? "연결된 원격 저장소가 없습니다." : null);
  const pushing = review?.kind === "push", plan = review?.plan;
  const begin = (kind: Review["kind"]) => {
    if (head && branch && upstream) setReview({ kind, target: { branch, head, upstream: upstream.name } });
    setError(""); setThread("");
  };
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
    if (!ready || !bot || task.current || (review ? noReview || status.bots.length : noMessage)) return;
    const controller = new AbortController(), { signal } = controller;
    task.current = controller;
    setError("");
    try {
      if (draft) { setBusy("고른 변경을 확인하는 중"); await apply(draft, signal); return; }
      if (plan) {
        setBusy("푸시할 커밋을 확인하는 중");
        await checkTarget(repo, plan.reviewed, signal);
        signal.throwIfAborted();
        close();
        void act(client, repo, { do: "push", reviewed: plan.reviewed });
        return;
      }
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
      const { target } = review;
      setBusy(`${target.upstream}에서 가져오는 중`);
      const fetched = await act(client, repo, { do: "fetch", review: target }, () => {});
      signal.throwIfAborted();
      if (fetched?.state !== "done" || !fetched.commit) { close(); return; }
      let reviewed = { ...target, tip: fetched.commit };
      if (fetched.count) {
        setBusy(`${bot.name} · 병합할 커밋 ${fetched.count}개를 검토하는 중`);
        const answer = await askGitBot(repo, bot.id, mergePrompt(repo, reviewed), signal, setThread);
        if (answer.merge !== true || typeof answer.reason !== "string" || !answer.reason.trim()) {
          throw new Error(answer.merge === false && typeof answer.reason === "string" && answer.reason.trim() ? answer.reason : "병합 가능 여부를 확인하지 못했습니다. 채팅을 확인해 주세요.");
        }
        await checkTarget(repo, reviewed, signal);
        signal.throwIfAborted();
        if (!pushing) { close(); void sync.join("merge", reviewed); return; }
        setBusy("검토한 원격 커밋을 병합하는 중");
        const merged = await sync.join("merge", reviewed);
        signal.throwIfAborted();
        if (merged?.state !== "done" || !merged.commit) { close(); return; }
        reviewed = { ...reviewed, head: merged.commit };
        setReview({ ...review, target: { ...target, head: merged.commit } });
        setThread("");
      } else if (!pushing) {
        close(); say("가져올 커밋이 없습니다."); return;
      }
      if (reviewed.head === reviewed.tip) { close(); say("푸시할 커밋이 없습니다. 원격과 일치합니다."); return; }
      setBusy(`${bot.name} · 푸시할 커밋을 검토하는 중`);
      const answer = await askGitBot(repo, bot.id, pushPrompt(repo, reviewed), signal, setThread);
      if (answer.push !== true || typeof answer.reason !== "string" || !answer.reason.trim()) {
        throw new Error(answer.push === false && typeof answer.reason === "string" && answer.reason.trim() ? answer.reason : "푸시 가능 여부를 확인하지 못했습니다. 채팅을 확인해 주세요.");
      }
      const fresh = await checkTarget(repo, reviewed, signal);
      if (!fresh.upstream?.ahead || fresh.upstream.behind) throw new Error(changed);
      setReview({ kind: "push", target: reviewed, plan: { reviewed, count: fresh.upstream.ahead, reason: answer.reason.trim() } });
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
      <Popover.Content {...sizable("git-ai")} className="git-menu git-ai material-menu" aria-label="Git AI 도구" side={field ? "top" : "bottom"} align={field ? "center" : "end"} sideOffset={6} collisionPadding={12}>
        <header><h2 className="git-ask-title"><Sparkles aria-hidden="true" />Git AI 도구</h2>
          <Popover.Close asChild><Button type="button" size="icon-sm" variant="ghost" aria-label="닫기"><X /></Button></Popover.Close></header>
        <div className="git-ask-body">
          <p>{name} · {branch ?? "브랜치 없음"}</p>
          {bots.isFetching ? <p role="status">봇을 불러오는 중…</p>
            : bots.error ? <><p role="alert">{bots.error.message}</p><Button variant="outline" size="sm" onClick={() => void bots.refetch()}>다시 시도</Button></>
            : !items.length ? <><p>이 저장소가 있는 PC에서 사용할 수 있는 봇이 없습니다.</p><Button variant="outline" size="sm" onClick={() => { close(); void openApp("bots"); }}>봇 관리 열기</Button></>
            : <OptionSelect label="요청할 봇" value={bot?.id ?? ""} disabled={!!busy || !!draft || !!plan} onChange={(id) => { choose({ repo, id }); setError(""); setThread(""); }}
              options={[{ value: "", label: "요청할 봇 선택", disabled: true }, ...items.map((item) => ({ value: item.id, label: `${item.name} · ${NATIVE_BOT_ENGINE_LABELS[item.engine]}` }))]} />}
          {busy ? <div className="git-ai-wait" role="status"><LoaderCircle className="git-spin" aria-hidden="true" />{busy}</div>
            : draft ? <><p>기존 커밋 메시지를 바꿀까요?</p><Textarea className="git-message" aria-label="생성한 커밋 메시지" value={draft.message} onChange={(event) => setDraft({ ...draft, message: event.target.value })} /></>
            : review ? <><Route from={pushing ? review.target.branch : review.target.upstream} to={pushing ? review.target.upstream : review.target.branch} />
              {noReview ? <p role="alert">{noReview}</p>
                : plan ? <><strong>커밋 {plan.count.toLocaleString()}개를 푸시할까요?</strong><p>{plan.reason}</p>
                  <p>원격 {plan.reviewed.tip.slice(0, 7)} → 내 커밋 {plan.reviewed.head.slice(0, 7)}</p></>
                : <p>{pushing ? "원격에 새 커밋이 있으면 봇이 검토한 뒤 현재 브랜치에 병합합니다. 충돌하면 멈춥니다. 최종 커밋을 검토한 뒤 푸시할지 묻습니다."
                  : "원격 커밋을 가져와 봇이 양쪽 변경을 검토합니다. 병합해도 된다는 답을 받으면 현재 브랜치에 합칩니다. 충돌하면 멈추고 푸시하지 않습니다."}</p>}
              {status.bots.length > 0 && <p className="git-ask-bots">이 저장소에서 작업 중인 봇이 있습니다. 작업이 끝날 때까지 기다려 주세요.</p>}</>
            : <>
              <button type="button" className="git-choice" disabled={!ready || !!noMessage} onClick={() => void run()}>
                <strong><GitCommitHorizontal aria-hidden="true" />커밋 메시지 생성</strong>
                <span>{noMessage ?? `${amend ? "앞 커밋과 " : ""}${countOf(picks)}의 변경을 요약해 커밋 메시지를 작성합니다.`}</span>
              </button>
              <button type="button" className="git-choice" disabled={!ready || !!noReview} onClick={() => begin("merge")}>
                <strong><Sparkles aria-hidden="true" />스마트 병합</strong>
                <span>{noReview ?? `${upstream?.name}에서 가져와 검토한 뒤 ${branch}에 병합합니다.`}</span>
              </button>
              <button type="button" className="git-choice" disabled={!ready || !!noReview} onClick={() => begin("push")}>
                <strong><Sparkles aria-hidden="true" />스마트 푸시</strong>
                <span>{noReview ?? `원격 변경을 먼저 병합하고 ${upstream?.name}에 푸시할 커밋을 검토합니다.`}</span>
              </button>
            </>}
          {error && <p role="alert">{error}</p>}
          <p className="git-ai-note">{busy ? "닫으면 다음 단계로 넘어가지 않습니다. 이미 시작한 작업은 계속됩니다." : plan ? "확인한 커밋만 푸시합니다. 강제 푸시는 하지 않습니다." : "선택한 봇이 저장소를 읽습니다. 요청과 답은 새 채팅에 남습니다."}</p>
        </div>
        {(thread || (!busy && (review || draft))) && <footer>
          {thread && <Button type="button" size="sm" variant="ghost" onClick={() => { close(); void openApp("chat", { thread }); }}>채팅 보기</Button>}
          {!busy && (review || draft) && <>
            <Button type="button" size="sm" variant="outline" onClick={reset}>뒤로</Button>
            <Button type="button" size="sm" disabled={!ready || (review ? !!noReview || !!status.bots.length : !draft?.message.trim() || !!noMessage)} onClick={() => void run()}>{plan ? "푸시" : pushing ? "병합 및 푸시 검토" : review ? "검토 후 병합" : "커밋 메시지 바꾸기"}</Button>
          </>}
        </footer>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
