import { useBotDraft, useLeaveBot } from "./bot-draft";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ArrowRightLeft, Check, ChevronRight, FileText, History, Lock, Plus, Puzzle, RotateCcw, Save, Sparkles, Trash2 } from "lucide-react";
import { MAX_NATIVE_BOT_REVISIONS, MAX_NATIVE_BOT_SKILLS, NATIVE_BOT_REVISION_BY_LABELS, relativeTime, type NativeBotSoul } from "@relay/core";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { errorText, isConflict, isMissing, useNativeBots, type BotMemoryScope, type NativeBotMemoryFile, type NativeBotRevision, type NativeBotView } from "../../lib/native-bots";

/* 봇 설정의 성격·기억·스킬 탭. 채팅의 봇 설정 창과 Bots 앱이 함께 쓴다.
   성격과 기억은 봇도 스스로 고치므로(relay self), 읽은 버전을 저장할 때 돌려줘 그 사이 고친 것을 덮어쓰지 않는다. 고친 것은 모두 변경 이력에 남아 되돌릴 수 있다. */

export const sizeText = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`);
const agoOf = (at: number) => relativeTime(new Date(at).toISOString());
const lf = (text: string) => text.replace(/\r\n?/g, "\n");
const currentVersion = (error: unknown) => { const version = (error as { details?: { version?: unknown } }).details?.version; return typeof version === "string" ? version : undefined; };

/** 「저장했습니다」를 잠깐 보인다. */
function useSaved(): [boolean, (on: boolean) => void] {
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (!saved) return; const timer = window.setTimeout(() => setSaved(false), 1800); return () => window.clearTimeout(timer); }, [saved]);
  return [saved, setSaved];
}

/** 읽은 뒤 다른 쪽이 먼저 고쳤다. 새 글을 받을지, 내 글로 덮어쓸지 고른다. */
function Conflict({ onReload, onForce }: { onReload: () => void; onForce: () => void }) {
  return <div className="botset-notice botset-conflict" data-tone="warn" role="alert"><AlertTriangle aria-hidden="true" />
    <span><b>그 사이 이 글이 바뀌었습니다.</b> 봇이 스스로 고쳤거나 다른 창에서 저장했습니다. 새 글을 불러오면 여기서 고친 것은 사라집니다.</span>
    <span className="botset-conflict-actions">
      <Button type="button" variant="outline" size="xs" onClick={onReload}>새 글 불러오기</Button>
      <Button type="button" variant="ghost" size="xs" onClick={onForce}>내 글로 덮어쓰기</Button>
    </span>
  </div>;
}

type Part = { label?: string; text: string };

/** 글 하나의 변경 이력. 왼쪽에서 판을 고르면 오른쪽에 그때의 글이 보이고, 그 판으로 되돌릴 수 있다(되돌린 것도 이력에 남는다). */
function HistoryView({ title, current, load, read, restore, onBack }: {
  title: string; current?: string; load: () => Promise<NativeBotRevision[]>; read: (rev: number) => Promise<Part[]>; restore: (rev: number) => Promise<void>; onBack: () => void;
}) {
  const [items, setItems] = useState<NativeBotRevision[] | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [parts, setParts] = useState<Part[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const asked = useRef(0);

  async function open(rev: number) {
    const turn = ++asked.current;
    setPicked(rev); setParts(null); setProblem(null);
    try { const value = await read(rev); if (turn === asked.current) setParts(value); }
    catch (error) { if (turn === asked.current) setProblem(errorText(error)); }
  }
  useEffect(() => {
    let alive = true;
    load().then((list) => { if (!alive) return; setItems(list); if (list[0]) void open(list[0].rev); })
      .catch((error) => { if (alive) { setItems([]); setProblem(isMissing(error) ? "이 PC의 Relay가 옛 버전이라 변경 이력을 남기지 않습니다." : errorText(error)); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const item = items?.find((entry) => entry.rev === picked);
  const same = Boolean(item && !item.removed && current && item.version === current);
  async function apply() {
    if (!item) return;
    setBusy(true); setProblem(null);
    try { await restore(item.rev); onBack(); } catch (error) { setProblem(errorText(error)); setBusy(false); }
  }

  return <>
    <div className="botset-scroll">
      <section className="botset-card botset-memory botset-history" aria-label={`${title} 변경 이력`}>
        <div className="botset-memory-split">
          <div className="botset-memory-side">
            {items === null ? <p className="botset-line-empty">불러오는 중…</p> : items.length === 0 ? <p className="botset-line-empty">아직 변경 이력이 없습니다.</p>
              : <ul className="botset-memory-list botset-history-list" aria-label="변경 이력">
                {items.map((entry) => <li key={entry.rev}><button type="button" aria-current={entry.rev === picked ? "true" : undefined} onClick={() => void open(entry.rev)}>
                  <span className="botset-history-by" data-by={entry.by} data-removed={entry.removed ? "" : undefined}>{NATIVE_BOT_REVISION_BY_LABELS[entry.by]}</span>
                  <span className="botset-memory-meta">{agoOf(entry.at)}</span>
                  <span className="botset-history-note">{entry.note || (entry.removed ? "지웠습니다." : "고쳤습니다.")}</span>
                </button></li>)}
              </ul>}
          </div>
          <div className="botset-memory-main">
            {item ? <>
              <div className="botset-memory-head">
                <strong>#{item.rev} · {new Date(item.at).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" })} · {sizeText(item.size)}</strong>
                <Button type="button" ref={restoreRef} variant="outline" size="xs" disabled={same || busy || parts === null} title={same ? "지금 글과 같습니다" : undefined} onClick={() => setConfirming(true)}>
                  <RotateCcw aria-hidden="true" />{same ? "지금 글" : "이 판으로 되돌리기"}</Button>
              </div>
              <div className="botset-history-text" tabIndex={0} aria-label={`#${item.rev}의 글`}>
                {parts === null ? <p className="botset-line-empty">{problem ? "" : "불러오는 중…"}</p> : parts.map((part, index) => <div key={index}>
                  {part.label && <h4>{part.label}</h4>}
                  {part.text.trim() ? <pre>{part.text}</pre> : <p className="botset-line-empty">비어 있습니다.</p>}
                </div>)}
              </div>
            </> : items && items.length > 0 && <p className="botset-empty">왼쪽에서 판을 고르세요</p>}
          </div>
        </div>
      </section>
      {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>
    <div className="botset-foot">
      <Button type="button" variant="outline" size="sm" onClick={onBack}><ArrowLeft aria-hidden="true" />편집으로 돌아가기</Button>
      <span className="planner-dialog-spacer" />
      <span className="botset-foot-note">최근 {MAX_NATIVE_BOT_REVISIONS}건까지 남깁니다</span>
    </div>
    {item && <ConfirmDialog open={confirming} title={`#${item.rev}의 글로 되돌릴까요?`} confirmLabel="되돌리기"
      description={<>지금 글을 그때의 글로 바꿉니다. 지금 글도 변경 이력에 남아 다시 되돌릴 수 있습니다.</>}
      onConfirm={() => void apply()} onClose={() => setConfirming(false)} onCloseFocus={() => restoreRef.current?.focus()} />}
  </>;
}

/** 봇의 성격과 규칙(SOUL.md). 고정 영역은 주인만, 자율 영역은 봇도 고친다. 기억을 끈 채팅에는 고정 영역만 보낸다. */
export function SoulPanel({ bot }: { bot: NativeBotView }) {
  const [fixed, setFixed] = useState<string | null>(null);
  const [own, setOwn] = useState("");
  const [stored, setStored] = useState<NativeBotSoul>({ fixed: "", own: "", version: "" });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useSaved();
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [history, setHistory] = useState(false);
  const api = useNativeBots.getState();

  const take = (soul: NativeBotSoul) => { setFixed(soul.fixed); setOwn(soul.own); setStored(soul); setConflict(null); setProblem(null); };
  async function load() {
    try { take(await api.readSoul(bot.id)); } catch (error) { setFixed((value) => value ?? ""); setProblem(errorText(error)); }
  }
  useEffect(() => {
    let alive = true;
    api.readSoul(bot.id).then((soul) => { if (alive) take(soul); }).catch((error) => { if (alive) { setFixed(""); setProblem(errorText(error)); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id]);

  const dirty = fixed !== null && (lf(fixed) !== stored.fixed || lf(own) !== stored.own);
  useBotDraft(dirty, busy);
  async function save(base = stored.version) {
    if (fixed === null) return;
    setBusy(true); setProblem(null);
    try { take(await api.writeSoul(bot.id, { fixed: lf(fixed), own: lf(own) }, base || undefined)); setSaved(true); }
    catch (error) { if (isConflict(error)) { setSaved(false); setConflict(currentVersion(error) ?? ""); } else setProblem(errorText(error)); }
    finally { setBusy(false); }
  }

  if (history) return <div className="botset-body" id="botset-panel-soul" role="tabpanel" aria-labelledby="botset-tab-soul">
    <HistoryView title="성격" current={stored.version} load={() => api.soulHistory(bot.id)}
      read={async (rev) => { const value = await api.soulRevision(bot.id, rev); return [{ label: "고정 영역", text: value.fixed }, { label: "자율 영역", text: value.own }]; }}
      restore={async (rev) => { take(await api.restoreSoul(bot.id, rev)); setSaved(true); }} onBack={() => setHistory(false)} />
  </div>;

  return <div className="botset-body" id="botset-panel-soul" role="tabpanel" aria-labelledby="botset-tab-soul">
    <div className="botset-scroll">
      {conflict !== null && <Conflict onReload={() => void load()} onForce={() => { const base = conflict; setConflict(null); void save(base); }} />}
      {stored.baseSkill && <Collapsible className="botset-card botset-base-skill">
        <CollapsibleTrigger><ChevronRight aria-hidden="true" /><strong>기본 스킬 보기</strong></CollapsibleTrigger>
        <CollapsibleContent>
          <p>저장된 고정 영역으로 만든 본문입니다. 작업 선호와 참고 기억은 실행할 때 따로 선택합니다.</p>
          {!stored.baseSkill.saved && <p className="botset-problem" role="alert">스킬 파일을 저장하지 못해 아래 본문을 직접 사용합니다.</p>}
          <pre>{stored.baseSkill.body}</pre>
        </CollapsibleContent>
      </Collapsible>}
      <section className="botset-card botset-editor botset-soul" data-area="fixed">
        <div className="botset-section-head botset-area-head"><Lock aria-hidden="true" /><h3>고정 영역</h3><span>주인만 고칩니다. 봇의 역할과 꼭 지킬 규칙을 적습니다.</span></div>
        <Textarea className="botset-text" value={fixed ?? ""} disabled={fixed === null} spellCheck={false} aria-label="고정 영역" placeholder={fixed === null ? "불러오는 중…" : "- 한국어로 답합니다.\n- 코드를 고치기 전에 계획을 먼저 말합니다."}
          onChange={(event) => { setFixed(event.target.value); setProblem(null); }} />
      </section>
      <section className="botset-card botset-editor botset-soul" data-area="own">
        <div className="botset-section-head botset-area-head"><Sparkles aria-hidden="true" /><h3>자율 영역</h3><span>봇이 다듬는 작업 선호입니다. 기억을 끄면 적용하지 않습니다.</span></div>
        <Textarea className="botset-text" value={own} disabled={fixed === null} spellCheck={false} aria-label="자율 영역" placeholder={fixed === null ? "" : "아직 봇이 적은 것이 없습니다. 봇은 `relay self soul`로 이 부분만 고칩니다."}
          onChange={(event) => { setOwn(event.target.value); setProblem(null); }} />
      </section>
      {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>
    <div className="botset-foot">
      <Button type="button" variant="ghost" size="sm" disabled={fixed === null} onClick={() => setHistory(true)}><History aria-hidden="true" />변경 이력</Button>
      <span className="planner-dialog-spacer" />
      {saved && <span className="botset-saved" role="status"><Check aria-hidden="true" />저장했습니다. 다음 요청부터 적용됩니다</span>}
      <Button type="button" size="sm" disabled={!dirty || busy} onClick={() => void save()}><Save aria-hidden="true" />저장</Button>
    </div>
  </div>;
}

const BOT_SCOPE = "bot";
const SCOPE_KINDS = { bot: "봇 전체", project: "프로젝트", room: "대화방" } as const;
const SCOPE_HINTS = {
  bot: "이 봇의 모든 채팅에서 봅니다. 다른 봇은 보지 못합니다.",
  project: "이 폴더에서 일하는 봇들이 함께 보고 고칩니다.",
  room: "이 봇이 이 방에서만 봅니다. 방의 스페이스를 바꾸면 새로 쌓고, 앞의 것은 넘길 때만 이어집니다.",
} as const;
const scopeText = (scope: BotMemoryScope) => (scope.kind === "bot" ? SCOPE_KINDS.bot : scope.kind === "project" ? `${SCOPE_KINDS.project} · ${scope.title}` : `${SCOPE_KINDS.room} · ${scope.title} (${scope.detail})`);

function ScopeSelect({ label, value, scopes, count, disabled, onChange }: { label: string; value: string; scopes: readonly BotMemoryScope[]; count?: boolean; disabled?: boolean; onChange: (id: string) => void }) {
  return <Select value={value} disabled={disabled} onValueChange={(next) => { if (next) onChange(next); }}>
    <SelectTrigger size="sm" aria-label={label} className="botset-scope-select"><SelectValue placeholder="범위 고르기" /></SelectTrigger>
    <SelectContent position="popper" sideOffset={6} className="planner-select-content">
      {scopes.map((scope) => <SelectItem key={scope.id} value={scope.id}>{scopeText(scope)}{count && scope.files > 0 ? ` · ${scope.files}개` : ""}</SelectItem>)}
    </SelectContent>
  </Select>;
}

/** 봇이 스스로 적는 기억. 봇 전체(집 폴더의 memory/)와 프로젝트·대화방마다 따로 있고, 주인이 범위를 골라 읽고 고치고 지우고 다른 범위로 넘긴다. */
export function MemoryPanel({ bot }: { bot: NativeBotView }) {
  const [scopes, setScopes] = useState<BotMemoryScope[]>([]);
  const [picked, setPicked] = useState(BOT_SCOPE);
  const alive = useRef(true);
  async function load() {
    // 범위를 모르는 옛 PC면 봇 전체의 기억만 보인다. 범위를 못 읽어도 봇의 기억은 읽게 둔다.
    const list = await useNativeBots.getState().memoryScopes(bot.id).catch(() => null);
    if (alive.current && list) setScopes(list);
  }
  useEffect(() => { alive.current = true; setPicked(BOT_SCOPE); void load(); return () => { alive.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id]);
  return <MemoryFiles key={`${bot.id} ${picked}`} bot={bot} scope={picked === BOT_SCOPE ? undefined : picked} scopes={scopes} onScope={setPicked} onScopes={setScopes} onChanged={() => void load()} />;
}

function MemoryFiles({ bot, scope, scopes, onScope, onScopes, onChanged }: {
  bot: NativeBotView; scope?: string; scopes: readonly BotMemoryScope[]; onScope: (id: string) => void; onScopes: (scopes: BotMemoryScope[]) => void; onChanged: () => void;
}) {
  const [files, setFiles] = useState<NativeBotMemoryFile[] | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [stored, setStored] = useState({ text: "", version: "" });
  const [fresh, setFresh] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useSaved();
  const [removing, setRemoving] = useState(false);
  const [history, setHistory] = useState(false);
  /** 넘길 범위를 고르는 중이면 고른 범위(아직 안 골랐으면 빈 글). */
  const [moving, setMoving] = useState<string | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const moveRef = useRef<HTMLButtonElement>(null);
  const api = useNativeBots.getState();
  const here = scopes.find((item) => item.id === (scope ?? BOT_SCOPE)), others = scopes.filter((item) => item.id !== (scope ?? BOT_SCOPE));
  const dirty = lf(text) !== stored.text;
  const leave = useLeaveBot();
  useBotDraft(dirty, busy);

  async function open(file: string) {
    setProblem(null); setConflict(null); setMoving(null); setMoved(null);
    try { const value = await api.readMemory(bot.id, file, scope); setName(file); setText(value.text); setStored({ text: value.text, version: value.version ?? "" }); }
    catch (error) { setProblem(errorText(error)); }
  }
  const close = () => { setName(null); setText(""); setStored({ text: "", version: "" }); setConflict(null); setMoving(null); };
  useEffect(() => {
    let alive = true;
    api.memory(bot.id, scope).then((list) => { if (!alive) return; setReadFailed(false); setFiles(list); if (list[0]) void open(list[0].name); }).catch((error) => { if (alive) { setFiles([]); setReadFailed(true); setProblem(errorText(error)); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id, scope]);

  /** 그 사이 봇이 이 기억을 지웠으면 목록에서도 사라졌다. */
  async function reload() {
    if (!name) return;
    try {
      const list = await api.memory(bot.id, scope);
      setReadFailed(false); setFiles(list);
      if (list.some((file) => file.name === name)) await open(name); else { close(); if (list[0]) await open(list[0].name); }
    } catch (error) { setProblem(errorText(error)); }
  }
  async function save(base = stored.version) {
    if (!name) return;
    setBusy(true); setProblem(null);
    try {
      const body = lf(text);
      const list = await api.writeMemory(bot.id, name, body, base || undefined, scope);
      setReadFailed(false); setFiles(list); setText(body); setStored({ text: body, version: list.find((file) => file.name === name)?.version ?? "" }); setConflict(null); setSaved(true); onChanged();
    } catch (error) { if (isConflict(error)) { setSaved(false); setConflict(currentVersion(error) ?? ""); } else setProblem(errorText(error)); }
    finally { setBusy(false); }
  }
  async function create() {
    const base = fresh.trim();
    if (!base) return;
    const file = /\.md$/i.test(base) ? base : `${base}.md`;
    setBusy(true); setProblem(null);
    try {
      if (files?.some((item) => item.name === file)) { await open(file); setFresh(""); return; }
      const list = await api.writeMemory(bot.id, file, "", "new", scope);
      setReadFailed(false); setFiles(list); setName(file); setText(""); setStored({ text: "", version: list.find((item) => item.name === file)?.version ?? "" }); setFresh(""); setConflict(null); setMoving(null); onChanged();
    } catch (error) { setProblem(isConflict(error) ? "그 사이 같은 이름의 기억이 생겼습니다. 목록을 다시 열어 주세요." : errorText(error)); } finally { setBusy(false); }
  }
  async function remove() {
    if (!name) return;
    try {
      const left = await api.removeMemory(bot.id, name, stored.version || undefined, scope);
      setFiles(left); close(); onChanged();
      if (left[0]) void open(left[0].name);
    } catch (error) { if (isConflict(error)) setConflict(currentVersion(error) ?? ""); else setProblem(errorText(error)); }
  }

  async function move() {
    const to = others.find((item) => item.id === moving);
    if (!name || !to) return;
    setBusy(true); setProblem(null);
    try { onScopes(await api.copyMemory(bot.id, name, scope, to.id)); setMoving(null); setMoved(scopeText(to)); moveRef.current?.focus(); }
    catch (error) { setProblem(errorText(error)); } finally { setBusy(false); }
  }

  if (history && name) return <div className="botset-body" id="botset-panel-memory" role="tabpanel" aria-labelledby="botset-tab-memory">
    <HistoryView title={name} current={stored.version} load={() => api.memoryHistory(bot.id, name, scope)} read={async (rev) => [{ text: await api.memoryRevision(bot.id, name, rev, scope) }]}
      restore={async (rev) => { setFiles(await api.restoreMemory(bot.id, name, rev, scope)); await open(name); onChanged(); }} onBack={() => setHistory(false)} />
  </div>;

  return <div className="botset-body" id="botset-panel-memory" role="tabpanel" aria-labelledby="botset-tab-memory">
    <div className="botset-scroll">
      {conflict !== null && <Conflict onReload={() => void reload()} onForce={() => { const base = conflict; setConflict(null); void save(base); }} />}
      <section className="botset-card botset-memory" aria-label="기억">
        {scopes.length > 1 && <div className="botset-scope">
          <ScopeSelect label="기억의 범위" value={scope ?? BOT_SCOPE} scopes={scopes} count onChange={(next) => leave(() => onScope(next))} />
          {here && <p data-tooltip={here.kind === "project" ? here.detail : undefined}>{SCOPE_HINTS[here.kind]}</p>}
        </div>}
        <div className="botset-memory-split">
          <div className="botset-memory-side">
            {files === null ? <p className="botset-line-empty">불러오는 중…</p> : files.length > 0 && <ul className="botset-memory-list" aria-label="기억 파일">
              {files.map((file) => <li key={file.name}><button type="button" aria-current={file.name === name ? "true" : undefined} onClick={() => leave(() => void open(file.name))}>
                <FileText aria-hidden="true" /><span className="botset-memory-name">{file.name}</span>
                <span className="botset-memory-meta">{sizeText(file.size)} · {agoOf(file.updatedAt)}</span>
              </button></li>)}
            </ul>}
            <form className="botset-line-add" data-plain="" onSubmit={(event) => { event.preventDefault(); leave(() => void create()); }}>
              <Input value={fresh} placeholder="새 기억 이름" aria-label="새 기억 파일 이름" maxLength={110} autoComplete="off" spellCheck={false} onChange={(event) => setFresh(event.target.value)} />
              <Button type="submit" variant="outline" size="sm" disabled={!fresh.trim() || busy} aria-label="기억 파일 만들기"><Plus aria-hidden="true" /></Button>
            </form>
          </div>
          <div className="botset-memory-main">
            {name ? <>
              <div className="botset-memory-head"><strong>{name}</strong>
                <span className="botset-memory-tools">
                  {others.length > 0 && <button type="button" ref={moveRef} className="chat-icon-button" aria-expanded={moving !== null} disabled={dirty || busy} aria-label={`${name} 다른 범위로 넘기기`} data-tooltip={dirty ? "고친 글을 먼저 저장하세요" : "다른 범위로 넘기기"}
                    onClick={() => { setMoving((value) => (value === null ? "" : null)); setMoved(null); setProblem(null); }}><ArrowRightLeft aria-hidden="true" /></button>}
                  <button type="button" className="chat-icon-button" aria-label={`${name} 변경 이력`} data-tooltip="변경 이력" onClick={() => setHistory(true)}><History aria-hidden="true" /></button>
                  <button type="button" ref={removeRef} className="chat-icon-button" aria-label={`${name} 지우기`} data-tooltip="이 기억 지우기" onClick={() => setRemoving(true)}><Trash2 aria-hidden="true" /></button>
                </span></div>
              {moving !== null && <div className="botset-memory-move" role="group" aria-label="다른 범위로 넘기기">
                <ScopeSelect label="넘길 범위" value={moving} scopes={others} disabled={busy} onChange={setMoving} />
                <Button type="button" size="xs" disabled={!moving || busy} onClick={() => void move()}>넘기기</Button>
                <Button type="button" variant="ghost" size="xs" onClick={() => { setMoving(null); moveRef.current?.focus(); }}>취소</Button>
                <small>복사해서 넘깁니다. 여기의 글은 그대로 남습니다.</small>
              </div>}
              {moved && <p className="botset-memory-moved" role="status"><Check aria-hidden="true" />{moved}에 넘겼습니다</p>}
              <Textarea className="botset-text" value={text} spellCheck={false} aria-label={`${name} 내용`} onChange={(event) => { setText(event.target.value); setProblem(null); setMoved(null); if (moving !== null) setMoving(null); }} />
            </> : files && <p className="botset-empty">{readFailed ? "기억 목록을 읽지 못했습니다" : files.length ? "왼쪽에서 기억을 고르세요" : "아직 기억이 없습니다"}</p>}
          </div>
        </div>
      </section>
      {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>
    <div className="botset-foot">
      <span className="planner-dialog-spacer" />
      {saved && <span className="botset-saved" role="status"><Check aria-hidden="true" />저장했습니다</span>}
      <Button type="button" size="sm" disabled={!name || !dirty || busy} onClick={() => void save()}><Save aria-hidden="true" />저장</Button>
    </div>
    {name && <ConfirmDialog open={removing} title="이 기억을 지울까요?" confirmLabel="지우기" description={<>「{name}」을 {here && here.kind !== "bot" ? scopeText(here) : "봇"}의 기억에서 지웁니다.{here?.kind === "project" && " 이 폴더를 맡은 다른 봇에게서도 사라집니다."} 지운 글은 변경 이력에 남습니다.</>}
      onConfirm={() => void remove()} onClose={() => setRemoving(false)} onCloseFocus={() => removeRef.current?.focus()} />}
  </div>;
}

/** 이 봇에게 배정한 스킬. 스킬은 Bots의 스킬 보관함에 하나씩 있고, 켠 것만 이 봇의 집 폴더에 놓여 다음 차례부터 쓰인다. 켜고 끄면 바로 적용된다. */
export function SkillsPanel({ bot, onManage }: { bot: NativeBotView; onManage?: () => void }) {
  const skills = useNativeBots((state) => state.skills);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { void useNativeBots.getState().loadSkills(); }, [bot.id]);
  const assigned = bot.skills ?? [];
  const full = assigned.length >= MAX_NATIVE_BOT_SKILLS;

  async function flip(name: string) {
    if (busy) return;
    setBusy(name); setProblem(null);
    try { await useNativeBots.getState().assignSkills(bot.id, assigned.includes(name) ? assigned.filter((item) => item !== name) : [...assigned, name]); }
    catch (error) { setProblem(errorText(error)); void useNativeBots.getState().loadSkills(); }
    finally { setBusy(null); }
  }

  return <div className="botset-body" id="botset-panel-skills" role="tabpanel" aria-labelledby="botset-tab-skills">
    <div className="botset-scroll">
      <section className="botset-card botset-places botset-skills" aria-labelledby="botset-skills-label">
        <div className="botset-section-head"><h3 id="botset-skills-label">배정한 스킬{skills && skills.length > 0 ? ` ${assigned.length}/${skills.length}` : ""}</h3></div>
        {skills === null ? <p className="botset-line-empty">불러오는 중…</p> : skills.length > 0 ? <ul className="botset-line-list" aria-label="스킬">
          {skills.map((skill) => {
            const on = assigned.includes(skill.name);
            return <li key={skill.name} className="botset-place" data-skill={skill.name} data-placed={on || undefined}>
              <Puzzle aria-hidden="true" />
              <span className="botset-place-text"><strong>{skill.name}</strong><small data-tooltip={skill.description}>{skill.description || "설명이 없습니다"}</small></span>
              <label className="planner-switch"><input type="checkbox" role="switch" checked={on} disabled={busy !== null || (!on && full)} aria-label={`${skill.name} 배정`} onChange={() => void flip(skill.name)} /><span aria-hidden="true" /></label>
            </li>;
          })}
        </ul> : <div className="botset-skills-empty">
          <span><Puzzle aria-hidden="true" /></span>
          <strong>아직 스킬이 없습니다</strong>
          <p>스킬은 봇이 특정한 일을 할 때 꺼내 읽는 지침 묶음입니다. 스킬 보관함에서 만들거나, 봇에게 「이 일을 스킬로 만들어 줘」라고 시키면 여기에 나옵니다.</p>
        </div>}
        <p className="botset-places-note">켠 스킬만 이 봇이 씁니다. 같은 스킬을 여러 봇에 배정해도 원본은 하나이고, 다음 차례부터 적용됩니다.{full && ` 봇 하나에 ${MAX_NATIVE_BOT_SKILLS}개까지 배정할 수 있습니다.`}</p>
        {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
      </section>
    </div>
    {onManage && <div className="botset-foot">
      <span className="planner-dialog-spacer" />
      <Button type="button" variant="outline" size="sm" onClick={onManage}><Puzzle aria-hidden="true" />스킬 보관함 열기</Button>
    </div>}
  </div>;
}
