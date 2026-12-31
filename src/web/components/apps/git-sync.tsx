import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { ArrowDown, ArrowRight, ArrowUp, Bot, GitMerge, ListEnd, LoaderCircle, RefreshCw, SkipForward, Undo2, X, type LucideIcon } from "lucide-react";
import { badBranchName, relativeTime, type GitState } from "@relay/core";
import { aboutBranch, splitRemote, UNFINISHED, useGitBranches, type GitStatus } from "../../lib/git";
import { shortId } from "../../lib/git-log";
import { occupied, useGoing } from "../../lib/git-run";
import { lastJoin, useGitAsk, useSync, type GitAsk, type Join, type Sync } from "../../lib/git-sync";
import { collapseHeight, enter, exit, expandHeight } from "../../lib/motion";
import { usePresence } from "../../lib/presence";
import { useMobileApp } from "../../mobile/slots";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { sizable } from "../desktop/panel-size";

/* 원격과 주고받는 단추와, 브랜치·원격·스태시의 일을 하기 전에 묻는 창. 무엇을 할지는 lib/git-sync.ts가 정한다. */

/** 지금 가져오거나 보낼 수 없는 까닭. 할 수 있으면 null이다. */
export function whyNot({ repo: { branch, head, state }, upstream }: GitStatus, doing: boolean): { pull: string | null; push: string | null } {
  const busy = doing ? "다른 Git 작업이 끝나면 할 수 있습니다." : null;
  return {
    pull: busy ?? (state ? `${UNFINISHED[state]}에는 가져올 수 없습니다.` : !branch ? "브랜치를 벗어나 있어 가져올 수 없습니다." : !upstream || upstream.gone ? "이 브랜치와 이어진 원격 브랜치가 없습니다. 푸시하면 연결됩니다." : null),
    push: busy ?? (state === "rebase" ? `${UNFINISHED[state]}에는 푸시할 수 없습니다.` : !branch ? "브랜치를 벗어나 있어 푸시할 수 없습니다." : !head ? "아직 푸시할 커밋이 없습니다." : null),
  };
}

function SyncButton({ on, icon: Icon, text, label, about, off, busy, onClick }: { on: boolean; icon: LucideIcon; text: string; label: string; about: string; off: string | null; busy: boolean; onClick: () => void }) {
  const { box, value } = usePresence(on ? { text, label, about } : null, (el) => enter(el, { x: -6, y: 0 }), (el) => exit(el, { x: -6 }));
  return value && <div ref={box} className="git-sync"><button type="button" className="git-chip" data-kind="sync" aria-label={value.label} data-tooltip={off ?? value.about} aria-disabled={off !== null || undefined} onClick={off === null ? onClick : undefined}>
    {busy ? <LoaderCircle className="git-spin" aria-hidden="true" /> : <Icon aria-hidden="true" />}<span>{value.text}</span>
  </button></div>;
}
/** 도구 줄의 ↓·↑. 원격과 차이가 있을 때만 보이고, 누르면 가져오거나 보낸다. */
export function SyncButtons({ repo, status }: { repo: string; status: GitStatus }) {
  const { upstream, remotes, repo: { branch, head, state } } = status, doing = useGoing(repo), sync = useSync(repo), off = whyNot(status, doing !== null), linked = !!remotes?.length;
  const behind = linked ? upstream?.behind ?? 0 : 0, ahead = linked ? upstream?.ahead ?? 0 : 0, fresh = linked && branch !== null && head !== null && upstream === null && state !== "rebase";
  return <>
    <SyncButton on={behind > 0} icon={ArrowDown} text={behind.toLocaleString()} label={`가져오기: 커밋 ${behind.toLocaleString()}개`} about={`원격의 커밋 ${behind.toLocaleString()}개를 이 브랜치로 가져옵니다(pull)`} off={off.pull} busy={doing === "pull"} onClick={() => sync.pull()} />
    <SyncButton on={ahead > 0 || fresh} icon={ArrowUp} text={fresh ? "푸시" : ahead.toLocaleString()} label={fresh ? "푸시: 아직 푸시하지 않은 브랜치" : `푸시: 커밋 ${ahead.toLocaleString()}개`}
      about={fresh ? "아직 원격에 없는 브랜치입니다. 원격에 푸시합니다." : `내 커밋 ${ahead.toLocaleString()}개를 원격에 푸시합니다.`} off={off.push} busy={doing === "push"} onClick={() => sync.push()} />
  </>;
}

/** 브랜치 목록 아래의 원격 단추 셋. onPick은 일을 시작한 뒤에 부른다. */
export function RemoteBar({ repo, status, fetchedAt, onPick }: { repo: string; status: GitStatus; fetchedAt: number | undefined; onPick: () => void }) {
  const mobile = useMobileApp() !== null, doing = useGoing(repo), sync = useSync(repo), off = whyNot(status, doing !== null), { upstream, remotes } = status;
  if (!remotes?.length) return <p className="git-remote-about">이어 둔 원격 저장소가 없습니다. 터미널에서 <code>git remote add origin 주소</code>로 이으면 여기서 가져오기와 푸시를 할 수 있습니다.</p>;
  const one = (name: string, title: string, Icon: LucideIcon, count: number, why: string | null, run: () => void) => {
    const inside = <><Icon aria-hidden="true" />{name}{count > 0 && <b>{count.toLocaleString()}</b>}</>, press = () => { if (why === null) { run(); onPick(); } }, given = { type: "button" as const, "aria-disabled": why !== null || undefined, title: why ?? title, onClick: press };
    return mobile ? <button {...given} className="m-secondary">{inside}</button> : <Button {...given} size="xs" variant="secondary">{inside}</Button>;
  };
  return <div className="git-remote">
    <div>
      {one("새로 확인", "원격의 새 커밋을 확인합니다(fetch)", RefreshCw, 0, doing ? off.push : null, sync.fetch)}
      {one("가져오기", "원격의 커밋을 이 브랜치로 가져옵니다(pull)", ArrowDown, upstream?.behind ?? 0, off.pull, sync.pull)}
      {one("푸시", "내 커밋을 원격에 푸시합니다.", ArrowUp, upstream?.ahead ?? 0, off.push, () => sync.push())}
    </div>
    <p className="git-remote-about">{aboutBranch(status)}{fetchedAt ? ` · ${relativeTime(new Date(fetchedAt).toISOString())}에 확인` : " · 아직 확인하지 않음"}</p>
  </div>;
}

// ── 묻는 창 ──

type Asked = NonNullable<ReturnType<typeof useGitAsk.getState>["ask"]>;
type Of<Kind extends GitAsk["kind"]> = Extract<Asked, { kind: Kind }>;
type Form = Of<"new" | "track" | "rename" | "stash" | "pull" | "push">;
type Sure = Exclude<Asked, Form>;
const FORMS: ReadonlySet<GitAsk["kind"]> = new Set(["new", "track", "rename", "stash", "pull", "push"] satisfies Form["kind"][]);
const isSure = (ask: Asked): ask is Sure => !FORMS.has(ask.kind);

/** 건너뛰거나 그만두면 없어지는 것 */
const LOST = "지금까지 푼 것은 사라집니다. 멈춘 동안 고친 다른 파일의 변경이 함께 지워지면 실행 기록에서 되살릴 수 있습니다.";
/** 그만두면 무엇을 그만두는지 */
const QUITS: Record<GitState, string> = { merge: "합치기를", rebase: "다시 얹기를", "cherry-pick": "커밋 가져오기를", revert: "커밋 되돌리기를" };
/** 예·아니요로 묻는 말. plain이면 되돌릴 수 있는 일이다. */
function sureOf(ask: Sure, { bots, repo: { branch: here }, doing }: GitStatus, sync: Sync): { title: string; label: string; about: ReactNode; icon?: ReactNode; plain?: true; go: () => void } {
  const working = bots.length > 0 && <p>지금 이 폴더에서 일하는 봇: {bots.join(", ")}. 봇이 보던 파일이 일하는 도중에 바뀝니다.</p>, now = here ?? "지금 커밋";
  switch (ask.kind) {
    case "bots": return { title: ask.title, label: ask.label, icon: <Bot />, plain: true, go: ask.go, about: working || <p>봇의 일이 끝났습니다.</p> };
    case "drop": return { title: "이 스태시를 버릴까요?", label: "버리기", go: () => sync.drop(ask.stash.id), about: <><ul className="git-ask-files"><li>{ask.stash.subject}</li></ul><p>넣어 둔 변경이 사라지고 되살릴 수 없습니다.</p></> };
    case "delete": {
      const { branch, force } = ask, { name, upstream, gone, commit } = branch;
      return force ? { title: "합치지 않은 커밋이 있습니다. 그래도 지울까요?", label: "그래도 지우기", go: () => sync.remove(branch, true), about: <p>{name} 브랜치에만 있는 커밋이 이력에서 사라집니다. 마지막 커밋은 {shortId(commit)}이고, Relay를 끄기 전에는 실행 기록에서 되살릴 수 있습니다.</p> }
        : { title: `${name} 브랜치를 지울까요?`, label: "지우기", go: () => sync.remove(branch), about: <p>이 저장소의 브랜치만 지웁니다.{upstream && !gone ? ` 원격 브랜치(${upstream})는 그대로 있습니다.` : ""}</p> };
    }
    case "merge": return { title: "지금 브랜치에 합칠까요?", label: "합치기", icon: <GitMerge />, plain: true, go: () => sync.merge(ask.branch, ask.remote),
      about: <><Route from={ask.branch} to={now} /><p>{ask.branch} 브랜치에만 있는 커밋을 {now} 브랜치로 가져옵니다. 같은 곳을 다르게 고쳤으면 충돌을 풀고 마칩니다.</p>{working}</> };
    case "rebase": return ask.sent ? { title: "이미 원격에 푸시한 커밋입니다. 그래도 다시 얹을까요?", label: "그래도 다시 얹기", icon: <ListEnd />, go: () => sync.rebase(ask.branch, ask.remote, true), about: <><p>커밋을 새로 만들면 원격의 이력과 갈라져, 다음에 푸시할 때 거절됩니다. 다른 사람과 함께 쓰는 브랜치면 합치기를 쓰는 편이 안전합니다.</p>{working}</> }
      : { title: "내 커밋을 뒤에 다시 얹을까요?", label: "다시 얹기", icon: <ListEnd />, plain: true, go: () => sync.rebase(ask.branch, ask.remote),
        about: <><Route from={now} to={ask.branch} /><p>{now} 브랜치에만 있는 커밋을 {ask.branch} 브랜치의 마지막 커밋 뒤에 새로 만들어 이력을 한 줄로 잇습니다. 커밋의 해시가 달라집니다.</p>{working}</> };
    case "cherry-pick": return { title: "이 커밋을 지금 브랜치에 가져올까요?", label: "가져오기", icon: <ArrowDown />, plain: true, go: () => sync.cherryPick(ask.commit), about: <><Subject text={ask.commit.subject} /><p>이 커밋이 바꾼 것으로 {now} 브랜치에 새 커밋을 만듭니다.</p>{working}</> };
    case "revert": return { title: "이 커밋을 되돌릴까요?", label: "되돌리기", icon: <Undo2 />, plain: true, go: () => sync.revert(ask.commit), about: <><Subject text={ask.commit.subject} /><p>이 커밋이 바꾼 것을 거꾸로 적용한 새 커밋을 만듭니다. 되돌린 커밋도 이력에 그대로 남습니다.</p>{working}</> };
    case "skip": return { title: "이 커밋을 건너뛸까요?", label: "건너뛰기", icon: <SkipForward />, go: () => sync.skip(ask.state), about: <><Subject text={(ask.state === "rebase" ? doing?.mine : doing?.theirs) ?? ""} /><p>이 커밋이 바꾼 것을 넣지 않고 다음으로 넘어갑니다. {LOST}</p>{working}</> };
    case "abort": return { title: `${QUITS[ask.state]} 그만둘까요?`, label: "그만두기", icon: <Undo2 />, go: () => sync.abort(ask.state), about: <><p>시작하기 전으로 돌아갑니다. {LOST}</p>{working}</> };
  }
}
/** 커밋이 어디에서 어디로 가는지. 갈 곳이 없으면 무엇인지만 적는다. */
export const Route = ({ from, to }: { from: string; to: string }) => <span className="git-route"><span data-tooltip={from}>{from}</span>{to && <><ArrowRight aria-label="에서" /><span data-tooltip={to}>{to}</span></>}</span>;
const Subject = ({ text }: { text: string }) => (text ? <ul className="git-ask-files"><li>{text}</li></ul> : null);

/** 창에 한 번만 둔다. 물을 것이 바뀌면 그에 맞는 창을 보인다. */
export function GitAsks({ repo, status }: { repo: string; status: GitStatus }) {
  const ask = useGitAsk((state) => state.ask), now = ask?.repo === repo ? ask : null, sync = useSync(repo), mobile = useMobileApp() !== null;
  const sure = now && isSure(now) ? now : null, form = now && !isSure(now) ? now : null, lastSure = useRef(sure), lastForm = useRef(form), opener = useRef<HTMLElement | null>(null);
  // 창이 사라지는 동안에도 묻던 말이 남게 한다.
  if (sure) lastSure.current = sure;
  if (form) lastForm.current = form;
  // 닫으면 연 곳으로 돌아간다. 사라지는 메뉴나 다른 창에서 열었으면 브랜치 단추로 간다.
  useLayoutEffect(() => { const from = document.activeElement; if (now) opener.current = from instanceof HTMLElement && !from.closest("[role=dialog], [role=alertdialog], [role=menu]") ? from : null; }, [now?.at]);
  const back = () => { if (useGitAsk.getState().ask === null) (opener.current?.isConnected && opener.current !== document.body ? opener.current : document.querySelector<HTMLElement>('button.git-chip[data-kind="branch"]'))?.focus({ preventScroll: true }); };
  // 하기로 한 일이 다시 물을 것을 열었으면 그것은 닫지 않는다.
  const close = (which: Asked | null) => { if (useGitAsk.getState().ask === which) useGitAsk.setState({ ask: null }); };
  /** 묻는 말에 답했는지. 봇이 일하는 중이라 묻는 말에서 그만두면, 이름을 적던 창을 적은 그대로 다시 연다. */
  const said = useRef(false), leave = () => { const again = said.current ? undefined : sure?.kind === "bots" ? sure.back : undefined; said.current = false; close(sure); if (again) sync.ask(again); };
  const asked = lastSure.current && sureOf(lastSure.current, status, sync);
  return <>
    <ConfirmDialog open={sure !== null} title={asked?.title ?? ""} description={asked?.about} confirmLabel={asked?.label ?? ""} icon={asked?.icon} tone={asked?.plain ? "plain" : "danger"} onConfirm={() => { said.current = true; asked?.go(); }} onClose={leave} onCloseFocus={back} />
    <Dialog.Root open={form !== null} onOpenChange={(next) => { if (!next) close(form); }}>
      {/* 새 양식을 열 때 배경과 본문을 함께 교체해 모바일에서 배경이 본문을 덮지 않게 한다. */}
      <Dialog.Portal key={lastForm.current?.at}>
        <Dialog.Overlay className="confirm-overlay" />
        <Dialog.Content {...sizable(`git-ask-${lastForm.current?.kind}`)} className={mobile ? "m-sheet git-sheet" : "git-ask material-menu"} aria-describedby={undefined} onCloseAutoFocus={(event) => { event.preventDefault(); back(); }}>
          {lastForm.current && <AskForm ask={lastForm.current} repo={repo} status={status} sync={sync} mobile={mobile} onGo={(run) => { if (occupied(repo)) return; close(lastForm.current); run(); }} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}

type FormProps<Kind extends GitAsk["kind"]> = { ask: Of<Kind>; repo: string; status: GitStatus; sync: Sync; mobile: boolean; /** 창을 닫고 일을 시작한다. 다른 일이 돌고 있으면 알리고 창을 그대로 둔다. */ onGo: (run: () => void) => void };
function AskForm({ ask, ...given }: Omit<FormProps<GitAsk["kind"]>, "ask"> & { ask: Form }) {
  switch (ask.kind) {
    case "new": return <NewBranch ask={ask} {...given} />;
    case "track": return <TrackBranch ask={ask} {...given} />;
    case "rename": return <RenameBranch ask={ask} {...given} />;
    case "stash": return <StashIn ask={ask} {...given} />;
    case "pull": return <JoinHow ask={ask} {...given} />;
    case "push": return <SendTo ask={ask} {...given} />;
  }
}

/** 창의 틀. 데스크톱은 가운데의 창, 휴대폰은 아래에서 올라온 한 장이다. label이 없으면 안의 단추가 곧 답이다. */
function Frame({ title, about, label, ready = true, mobile, children, onSubmit }: { title: string; about?: ReactNode; label?: string; ready?: boolean; mobile: boolean; children: ReactNode; onSubmit?: () => void }) {
  const submit = (event: FormEvent) => { event.preventDefault(); if (ready) onSubmit?.(); };
  if (mobile) return <form onSubmit={submit}>
    <div className="m-sheet-head"><div><Dialog.Title>{title}</Dialog.Title></div><Dialog.Close asChild><button type="button" className="m-close" aria-label="닫기"><X aria-hidden="true" /></button></Dialog.Close></div>
    <div className="m-sheet-scroll git-ask-body">{about && <p>{about}</p>}{children}</div>
    {label && <div className="m-sheet-foot"><button type="submit" className="m-primary" disabled={!ready}>{label}</button></div>}
  </form>;
  return <form onSubmit={submit}>
    <Dialog.Title className="git-ask-title">{title}</Dialog.Title>
    <div className="git-ask-body">{about && <p>{about}</p>}{children}</div>
    <footer><Dialog.Close asChild><Button type="button" size="sm" variant="outline">취소</Button></Dialog.Close>{label && <Button type="submit" size="sm" disabled={!ready}>{label}</Button>}</footer>
  </form>;
}

/** 브랜치의 이름 칸. 쓸 수 없는 이름이면 까닭을 바로 아래에 적는다. own은 이름을 바꾸는 브랜치다. */
function useBranchName(repo: string, first: string, own?: string) {
  const [name, setName] = useState(first), { data } = useGitBranches(repo, true), taken = data?.refs.flatMap((ref) => (ref.kind === "branch" && ref.name !== own ? [ref.name] : [])) ?? [];
  // 브랜치는 폴더처럼 빗금으로 나뉜다. main이 있으면 main/새것은 만들 수 없고, 그 반대도 같다.
  const near = taken.find((one) => one.startsWith(`${name}/`) || name.startsWith(`${one}/`));
  const wrong = !name ? null : taken.includes(name) ? "같은 이름의 브랜치가 이미 있습니다." : badBranchName(name) ? "브랜치에 쓸 수 없는 이름입니다. 빈칸과 ~ ^ : ? * [ \\ 를 쓰거나 빗금이나 점으로 끝낼 수 없습니다." : near ? `${near} 브랜치가 있어 이 이름은 쓸 수 없습니다.` : null;
  const { box, value } = usePresence(wrong, expandHeight, collapseHeight);
  return {
    name, ready: name !== "" && wrong === null,
    field: <label className="git-ask-field"><span>이름</span>
      <Input value={name} autoFocus spellCheck={false} autoComplete="off" autoCapitalize="none" placeholder="예: feature/login" aria-invalid={wrong !== null} onFocus={(event) => event.target.select()} onChange={(event) => setName(event.target.value.replace(/\s+/g, "-"))} />
      {value && <div ref={box}><small role="alert">{value}</small></div>}
    </label>,
  };
}
const Check = ({ on, off, children, onChange }: { on: boolean; off?: boolean; children: ReactNode; onChange: (on: boolean) => void }) => <label className="git-ask-check"><Checkbox checked={on} disabled={off} onChange={(event) => onChange(event.target.checked)} />{children}</label>;

function NewBranch({ ask, repo, status: { repo: { state } }, sync, mobile, onGo }: FormProps<"new">) {
  const { name, ready, field } = useBranchName(repo, ask.name ?? ""), [move, setMove] = useState(!ask.here && !state);
  return <Frame title="새 브랜치" about={`${ask.from}에서 갈라집니다.`} label={move ? "만들고 옮기기" : "만들기"} ready={ready} mobile={mobile} onSubmit={() => onGo(() => sync.create(name, ask.start, !move, { ...ask, name }))}>
    {field}<Check on={move} off={state !== null} onChange={setMove}>만들고 바로 옮기기</Check>
  </Frame>;
}
function TrackBranch({ ask, repo, sync, mobile, onGo }: FormProps<"track">) {
  const { name, ready, field } = useBranchName(repo, ask.typed ?? ask.name);
  return <Frame title="어떤 이름으로 받을까요?" about={`${ask.remote} 브랜치를 따라가는 내 브랜치를 만듭니다. ${ask.name} 이름은 다른 브랜치가 쓰고 있습니다.`} label="만들고 옮기기" ready={ready} mobile={mobile} onSubmit={() => onGo(() => sync.track(name, ask.remote, { ...ask, typed: name }))}>{field}</Frame>;
}
function RenameBranch({ ask: { branch }, repo, sync, mobile, onGo }: FormProps<"rename">) {
  const { name, ready, field } = useBranchName(repo, branch.name, branch.name);
  return <Frame title="브랜치 이름 바꾸기" about={branch.upstream && !branch.gone ? `원격 브랜치(${branch.upstream})의 이름은 그대로입니다.` : undefined} label="바꾸기" ready={ready && name !== branch.name} mobile={mobile} onSubmit={() => onGo(() => sync.rename(branch, name))}>{field}</Frame>;
}

function StashIn({ ask, status: { files, total }, sync, mobile, onGo }: FormProps<"stash">) {
  // 안에 든 다른 저장소는 스태시에 들어가지 않는다.
  const fresh = files.filter((file) => file.change === "untracked" && file.special === undefined).length, known = total - files.filter((file) => file.change === "untracked").length;
  const [message, setMessage] = useState(ask.message ?? ""), [untracked, setUntracked] = useState(ask.untracked ?? true);
  return <Frame title="변경을 스태시에 넣을까요?" about="커밋하지 않은 변경을 모두 치워 둡니다. 이력의 스태시에서 언제든 꺼낼 수 있습니다." label={ask.then ? "넣고 이어서 하기" : "넣기"} ready={known > 0 || (fresh > 0 && untracked)} mobile={mobile} onSubmit={() => onGo(() => sync.stash(message.trim(), untracked && fresh > 0, ask.then, { ...ask, message, untracked }))}>
    <label className="git-ask-field"><span>적어 둘 말</span><Input value={message} autoFocus maxLength={500} autoComplete="off" placeholder="비워 두면 지금 브랜치와 커밋이 적힙니다" onChange={(event) => setMessage(event.target.value)} /></label>
    {fresh > 0 && <Check on={untracked} onChange={setUntracked}>새 파일 {fresh.toLocaleString()}개도 함께 넣기</Check>}
  </Frame>;
}

function Choice({ title, git, about, onClick }: { title: string; git?: string; about: string; onClick: () => void }) {
  return <button type="button" className="git-choice" onClick={onClick}><strong>{title}{git && <small>{git}</small>}</strong><span>{about}</span></button>;
}
/** 내 커밋과 원격의 커밋이 갈라졌을 때 합칠 방법. 마지막에 고른 것이 앞에 온다. */
function JoinHow({ repo, status: { upstream }, sync, mobile, onGo }: FormProps<"pull">) {
  const [first] = useState(() => lastJoin(repo)), ways: Join[] = first === "merge" ? ["merge", "rebase"] : ["rebase", "merge"];
  const words: Record<Join, [title: string, about: string]> = { merge: ["합치기", "두 갈래를 잇는 커밋을 하나 더 만듭니다. 내 커밋은 그대로입니다."], rebase: ["내 커밋을 뒤에 다시 얹기", "원격의 커밋 뒤에 내 커밋을 새로 만들어 이력을 한 줄로 잇습니다."] };
  return <Frame title="어떻게 합칠까요?" about={upstream && upstream.ahead > 0 && upstream.behind > 0 ? `내 커밋 ${upstream.ahead.toLocaleString()}개와 원격의 커밋 ${upstream.behind.toLocaleString()}개가 따로 쌓였습니다.` : "내 커밋과 원격의 커밋이 따로 쌓였습니다."} mobile={mobile}>
    {ways.map((how) => <Choice key={how} title={words[how][0]} git={how} about={words[how][1]} onClick={() => onGo(() => sync.join(how))} />)}
  </Frame>;
}
/** 어디로 보낼지 저장소의 설정만으로 정할 수 없을 때. 원격마다 같은 이름을 먼저, 지금 따라가는 다른 이름의 브랜치를 그 뒤에 둔다. */
function SendTo({ repo, status: { repo: { branch }, remotes = [], upstream }, sync, mobile, onGo }: FormProps<"push">) {
  const there = new Set(useGitBranches(repo, true).data?.refs.flatMap((ref) => (ref.kind === "remote" ? [ref.name] : []))), followed = upstream && !upstream.gone ? splitRemote(upstream.name, remotes) : null;
  const order = [...remotes].sort((a, b) => Number(b === followed?.[0]) - Number(a === followed?.[0]));
  return <Frame title="어디에 푸시할까요?" about={followed && followed[1] !== branch ? `이 브랜치는 이름이 다른 ${upstream!.name} 브랜치를 따라가고 있습니다.` : "원격 저장소가 여럿이라 푸시할 곳을 정할 수 없습니다."} mobile={mobile}>
    {branch && order.map((remote) => <Choice key={remote} title={`${remote}/${branch}`} about={there.has(`${remote}/${branch}`) ? "이미 있는 원격 브랜치에 더합니다." : "원격에 새 브랜치로 만듭니다."} onClick={() => onGo(() => sync.push({ remote, branch }))} />)}
    {followed && followed[1] !== branch && <Choice title={upstream!.name} about="따라가고 있는 브랜치에 바로 더합니다." onClick={() => onGo(() => sync.push({ remote: followed[0], branch: followed[1] }))} />}
  </Frame>;
}
