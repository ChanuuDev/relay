import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, LogIn, Pencil, RefreshCw, Save, Trash2, X } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_PROVIDERS, NATIVE_BOT_ENGINES, type NativeBotEngine } from "@relay/core";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { browserMode } from "../../lib/browser-mode";
import { errorText, mainRows, percent, usageRows, useNativeBots, type AgentAccount, type EngineAccountsView } from "../../lib/native-bots";
import { providerIcon } from "../../lib/planner";

/* 설정 > 에이전트 계정: Orca 방식으로 4종 에이전트(Claude Code · Codex · Antigravity · Grok)의
   다중 계정을 등록·스냅샷 저장·이름 변경·삭제하고 전역 활성 계정을 전환한다. */

export function AccountSettings() {
  const accounts = useNativeBots((state) => state.accounts);
  const loaded = useNativeBots((state) => state.accountsLoaded);
  const available = useNativeBots((state) => state.available);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const anyLoginRunning = NATIVE_BOT_ENGINES.some((engine) => accounts[engine]?.login?.status === "running");

  useEffect(() => {
    void useNativeBots.getState().refresh().then(() => useNativeBots.getState().loadAccounts());
    for (const engine of NATIVE_BOT_ENGINES) if (engine !== "grok") void useNativeBots.getState().loadUsage(engine);
  }, []);

  // 로그인 흐름이 진행 중인 동안 2초마다 상태(URL·장치 코드·완료 여부)를 폴링한다.
  useEffect(() => {
    if (!anyLoginRunning) return;
    const timer = window.setInterval(() => {
      void useNativeBots.getState().loadAccounts();
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [anyLoginRunning]);

  if (available === false) return null;

  async function refreshAll() {
    setRefreshing(true);
    setNotice(null);
    try {
      await useNativeBots.getState().loadAccounts();
      await Promise.all(NATIVE_BOT_ENGINES.filter((e) => e !== "grok").map((e) => useNativeBots.getState().loadUsage(e, { fresh: true })));
    } finally { setRefreshing(false); }
  }

  return <section className="settings-group" id="agent-accounts">
    <div className="account-settings-head">
      <h3>에이전트 계정</h3>
      <Button type="button" size="icon-xs" variant="ghost" aria-label="계정 새로 고침" title="새로 고침" disabled={refreshing} onClick={() => void refreshAll()}>
        <RefreshCw className={refreshing ? "account-spin" : undefined} aria-hidden="true" />
      </Button>
    </div>
    {notice && <p className="settings-note settings-error" role="alert">{notice}</p>}
    {!loaded ? <p className="settings-note">에이전트 계정 정보를 불러오는 중…</p> : <div className="account-engines">
      {NATIVE_BOT_ENGINES.map((engine) => (
        <EngineAccountCard key={engine} engine={engine} view={accounts[engine]} onError={setNotice} />
      ))}
    </div>}
    <p className="settings-note">
      {browserMode ? "연결된 PC" : "이 PC"}에서 다음 봇 실행부터 적용할 전역 활성 계정을 고릅니다(Orca와 동일). 인증 정보는 로컬 폴더에만 저장되며 원격 서버·브라우저로 전송되지 않습니다. 사용량 한도에 도달하면 기본으로 토큰 충전까지 기다렸다 자동 재시작하며, 채팅 화면에서 다른 계정·에이전트 인계 여부를 묻습니다.
    </p>
  </section>;
}

function EngineAccountCard({ engine, view, onError }: { engine: NativeBotEngine; view?: EngineAccountsView; onError: (message: string | null) => void }) {
  const usage = useNativeBots((state) => state.usage[engine]);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<"login" | "snapshot" | null>(null);
  const [label, setLabel] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState("");
  const [copiedCode, setCopiedCode] = useState(false);

  const name = NATIVE_BOT_ENGINE_LABELS[engine];
  const rows = mainRows(usageRows(usage), null);
  const items = view?.accounts ?? [];
  const login = view?.login;

  async function select(id: string) {
    if (busy || view?.selectedId === id) return;
    setBusy(true); onError(null);
    try { await useNativeBots.getState().selectAccount(engine, id); }
    catch (error) { onError(errorText(error)); }
    finally { setBusy(false); }
  }

  async function submitAdd() {
    if (busy || !adding) return;
    setBusy(true); onError(null);
    const trimmed = label.trim() || undefined;
    try {
      if (adding === "snapshot") await useNativeBots.getState().snapshotAccount(engine, trimmed);
      else await useNativeBots.getState().startAccountLogin(engine, trimmed);
      setLabel("");
      setAdding(null);
    } catch (error) { onError(errorText(error)); }
    finally { setBusy(false); }
  }

  async function saveRename(account: AgentAccount) {
    const next = editingLabel.trim();
    if (!next || next === account.label) { setEditingId(null); return; }
    setBusy(true); onError(null);
    try { await useNativeBots.getState().renameAccount(engine, account.id, next); setEditingId(null); }
    catch (error) { onError(errorText(error)); }
    finally { setBusy(false); }
  }

  async function remove(account: AgentAccount) {
    if (busy) return;
    setBusy(true); onError(null);
    try { await useNativeBots.getState().deleteAccount(engine, account.id); }
    catch (error) { onError(errorText(error)); }
    finally { setBusy(false); }
  }

  async function cancelLogin() {
    setBusy(true); onError(null);
    try { await useNativeBots.getState().cancelAccountLogin(engine); }
    catch (error) { onError(errorText(error)); }
    finally { setBusy(false); }
  }

  function copyCode(code: string) {
    void navigator.clipboard.writeText(code).then(() => {
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1_600);
    });
  }

  return <div className="account-engine">
    <div className="account-engine-head">
      <img src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[engine])} alt="" width={20} height={20} draggable={false} />
      <strong>{name}</strong>
      {view?.globalSwitch && <Badge variant="outline">OS 전역 전환</Badge>}
      {rows.length > 0 && <span className="account-engine-usage">
        {rows.map((row) => <span key={row.label} data-tone={row.ratio >= 0.9 ? "high" : row.ratio >= 0.7 ? "warm" : undefined}>{row.label} {percent(row.ratio)}</span>)}
      </span>}
      <div className="account-engine-actions">
        <Button type="button" size="xs" variant="outline" disabled={busy || login?.status === "running"} onClick={() => { setAdding(adding === "login" ? null : "login"); setLabel(""); }}>
          <LogIn aria-hidden="true" />새 계정 로그인
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} title="현재 시스템/OS에 로그인된 계정을 스냅샷으로 저장합니다" onClick={() => { setAdding(adding === "snapshot" ? null : "snapshot"); setLabel(""); }}>
          <Save aria-hidden="true" />현재 로그인 저장
        </Button>
      </div>
    </div>

    {adding && <div className="account-add-form">
      <input
        type="text"
        maxLength={60}
        value={label}
        placeholder={adding === "snapshot" ? "저장할 계정 이름 (비우면 이메일 사용)" : "새 계정 이름 (선택, 예: 회사 계정)"}
        onChange={(event) => setLabel(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void submitAdd(); } else if (event.key === "Escape") setAdding(null); }}
        autoFocus
      />
      <Button type="button" size="xs" disabled={busy} onClick={() => void submitAdd()}>
        {adding === "snapshot" ? "저장" : "로그인 시작"}
      </Button>
      <Button type="button" size="xs" variant="ghost" aria-label="계정 추가 닫기" title="닫기" onClick={() => setAdding(null)}><X aria-hidden="true" /></Button>
    </div>}

    {login && <div className="account-login-box" data-status={login.status} role="status">
      <div className="account-login-line">
        <span>{login.status === "failed" ? login.error ?? "로그인에 실패했습니다." : login.message ?? "로그인을 진행하는 중입니다…"}</span>
        {login.status === "running" && <Button type="button" size="xs" variant="ghost" onClick={() => void cancelLogin()}>취소</Button>}
      </div>
      {(login.url || login.code) && <div className="account-login-hints">
        {login.url && <a href={login.url} target="_blank" rel="noreferrer" className="account-login-link"><ExternalLink aria-hidden="true" />로그인 페이지 열기</a>}
        {login.code && <button type="button" className="account-login-code" onClick={() => copyCode(login.code!)}>
          <code>{login.code}</code>{copiedCode ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </button>}
      </div>}
    </div>}

    <div className="account-list" role="radiogroup" aria-label={`${name} 계정`}>
      {items.map((account) => <div key={account.id} className="account-row" data-active={account.active || undefined}>
        <button type="button" role="radio" aria-checked={account.active} className="account-pick" disabled={busy} onClick={() => void select(account.id)}>
          <span className="account-radio" aria-hidden="true">{account.active && <Check />}</span>
          <span className="account-info">
            {editingId === account.id ? (
              <input
                type="text"
                className="account-rename-input"
                maxLength={60}
                value={editingLabel}
                onClick={(event) => event.stopPropagation()}
                onChange={(event) => setEditingLabel(event.target.value)}
                onBlur={() => void saveRename(account)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) void saveRename(account);
                  else if (event.key === "Escape") setEditingId(null);
                }}
                autoFocus
              />
            ) : <strong>{account.label}</strong>}
            <small>
              {[
                account.email && account.email !== account.label ? account.email : null,
                account.plan ?? null,
                account.signedIn ? "로그인됨" : "로그인 없음",
                account.currentOs ? "OS 활성" : null,
              ].filter(Boolean).join(" · ")}
            </small>
          </span>
        </button>
        {!account.system && <div className="account-row-tools">
          <button type="button" className="chat-icon-button" aria-label={`${account.label} 이름 바꾸기`} data-tooltip="이름 바꾸기" disabled={busy} onClick={() => { setEditingId(account.id); setEditingLabel(account.label); }}><Pencil aria-hidden="true" /></button>
          <button type="button" className="chat-icon-button" aria-label={`${account.label} 삭제`} data-tooltip={account.currentOs ? "현재 OS 활성 계정은 삭제할 수 없습니다" : "계정 삭제"} disabled={busy || Boolean(account.currentOs)} onClick={() => void remove(account)}><Trash2 aria-hidden="true" /></button>
        </div>}
      </div>)}
    </div>
    {view?.globalSwitch && <p className="account-engine-note">Antigravity는 전환 시 이 PC의 <code>agy</code> 전역 로그인도 함께 바뀝니다.</p>}
  </div>;
}
