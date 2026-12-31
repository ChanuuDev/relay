import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, HardDrive, KeyRound, Mail, Pencil, Plus, RefreshCw, RotateCw, Trash2, X } from "lucide-react";
import { CONNECTOR_SERVICE_LABELS, CONNECTOR_SERVICES, MAX_CONNECTOR_LABEL, connectorActionLabel, type ConnectorAccount, type ConnectorService } from "@relay/core";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { browserMode } from "../../lib/browser-mode";
import { grantedBots, useConnectors } from "../../lib/connectors";
import { errorText } from "../../lib/native-bots";

/* 설정 > 연결 계정: 봇이 쓸 외부 서비스 계정(Gmail·Google Drive)을 등록한다. 같은 서비스의 계정을 여러 개 둘 수 있고,
   봇마다 줄 계정과 허용할 일은 Bots의 「계정」 탭에서 정한다. 동의 화면은 이 PC의 브라우저에서 열고 이 PC의 Relay로 돌아온다. */

export const SERVICE_ICONS = { gmail: Mail, "google-drive": HardDrive } as const;

type Pending = { service: ConnectorService; url: string; account?: string; since: number; known: Record<string, number> };

export function ConnectorSettings() {
  const data = useConnectors((state) => state.data);
  const supported = useConnectors((state) => state.supported);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [appOpen, setAppOpen] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [adding, setAdding] = useState<ConnectorService | null>(null);
  const [label, setLabel] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);
  const [removing, setRemoving] = useState<ConnectorAccount | null>(null);
  const removeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => { void useConnectors.getState().load().catch((error) => setProblem(errorText(error))); }, []);

  // 동의 화면에서 돌아오기를 기다린다: 계정이 새로 생기거나 다시 연결한 계정이 바뀌면 끝난 것이다.
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => { void useConnectors.getState().load().catch(() => undefined); }, 2_000);
    return () => window.clearInterval(timer);
  }, [pending]);
  useEffect(() => {
    if (!pending || !data) return;
    const done = data.accounts.find((account) => account.updatedAt > (pending.known[account.id] ?? 0) && account.updatedAt >= pending.since);
    if (done) { setPending(null); setNotice(`${CONNECTOR_SERVICE_LABELS[done.service]} 계정(${done.address})을 연결했습니다. Bots의 「계정」 탭에서 봇에 줄 수 있습니다.`); }
  }, [data, pending]);

  if (supported === false) return null;
  const app = data?.apps.google;
  const accounts = data?.accounts ?? [];

  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setProblem(null); setNotice(null);
    try { await action(); } catch (error) { setProblem(errorText(error)); } finally { setBusy(false); }
  }
  const saveApp = () => act(async () => {
    await useConnectors.getState().saveApp(clientId.trim(), clientSecret.trim());
    setAppOpen(false); setClientId(""); setClientSecret("");
  });
  const start = (service: ConnectorService, account?: ConnectorAccount) => act(async () => {
    const wanted = label.trim();
    const url = await useConnectors.getState().connect({ service, ...(account ? { account: account.id } : wanted ? { label: wanted } : {}) });
    setPending({ service, url, since: Date.now() - 1_000, known: Object.fromEntries(accounts.map((item) => [item.id, item.updatedAt])), ...(account ? { account: account.id } : {}) });
    setAdding(null); setLabel("");
    window.open(url, "_blank", "noopener,noreferrer");
  });
  const rename = (account: ConnectorAccount) => {
    const next = editing?.label.trim() ?? "";
    setEditing(null);
    if (!next || next === account.label) return;
    void act(() => useConnectors.getState().rename(account.id, next));
  };
  async function refresh() {
    setRefreshing(true); setProblem(null);
    try { await useConnectors.getState().load(); } catch (error) { setProblem(errorText(error)); } finally { setRefreshing(false); }
  }

  return <section className="settings-group" id="connector-settings">
    <div className="account-settings-head">
      <h3>연결 계정</h3>
      <Button type="button" size="icon-xs" variant="ghost" aria-label="연결 계정 새로 고침" title="새로 고침" disabled={refreshing} onClick={() => void refresh()}><RefreshCw className={refreshing ? "account-spin" : undefined} aria-hidden="true" /></Button>
    </div>
    {problem && <p className="settings-note settings-error" role="alert">{problem}</p>}
    {notice && <p className="settings-note connector-notice" role="status">{notice}</p>}
    {!data ? <p className="settings-note">연결 계정을 불러오는 중…</p> : <div className="account-engine connector-card">
      <div className="account-engine-head">
        <span className="connector-mark" aria-hidden="true"><KeyRound /></span>
        <strong>Google</strong>
        {app?.configured ? <Badge variant="outline" data-tooltip="등록한 OAuth 클라이언트 ID의 끝자리">클라이언트 {app.hint}</Badge> : <Badge variant="outline" className="connector-warn">OAuth 클라이언트 없음</Badge>}
        {!browserMode && <div className="account-engine-actions">
          {app?.configured && CONNECTOR_SERVICES.map((service) => {
            const Icon = SERVICE_ICONS[service];
            return <Button key={service} type="button" size="xs" variant="outline" disabled={busy || Boolean(pending)} onClick={() => { setAdding(adding === service ? null : service); setLabel(""); setAppOpen(false); }}>
              <Icon aria-hidden="true" />{CONNECTOR_SERVICE_LABELS[service]} 연결
            </Button>;
          })}
          <Button type="button" size="xs" variant={app?.configured ? "ghost" : "outline"} disabled={busy} onClick={() => { setAppOpen(!appOpen); setAdding(null); }}><KeyRound aria-hidden="true" />{app?.configured ? "클라이언트 바꾸기" : "클라이언트 등록"}</Button>
        </div>}
      </div>

      {appOpen && <form className="connector-app" onSubmit={(event) => { event.preventDefault(); void saveApp(); }}>
        <p>Google Cloud 콘솔에서 Gmail API·Google Drive API를 켜고, 「OAuth 클라이언트 ID」를 <b>데스크톱 앱</b> 유형으로 만들어 그 값을 적습니다. 값은 이 PC에만 저장됩니다.</p>
        <label><span>클라이언트 ID</span><input type="text" value={clientId} maxLength={200} autoComplete="off" spellCheck={false} placeholder="…apps.googleusercontent.com" onChange={(event) => setClientId(event.target.value)} autoFocus /></label>
        <label><span>클라이언트 보안 비밀</span><input type="password" value={clientSecret} maxLength={200} autoComplete="off" spellCheck={false} onChange={(event) => setClientSecret(event.target.value)} /></label>
        <div className="connector-app-foot">
          {app?.configured && accounts.length === 0 && <Button type="button" size="xs" variant="ghost" className="planner-danger" disabled={busy} onClick={() => void act(async () => { await useConnectors.getState().clearApp(); setAppOpen(false); })}>등록 지우기</Button>}
          <span className="planner-dialog-spacer" />
          <Button type="button" size="xs" variant="ghost" onClick={() => setAppOpen(false)}>취소</Button>
          <Button type="submit" size="xs" disabled={busy || !clientId.trim() || !clientSecret.trim()}>저장</Button>
        </div>
      </form>}

      {adding && <div className="account-add-form">
        <input type="text" maxLength={MAX_CONNECTOR_LABEL} value={label} aria-label="계정에 붙일 이름" placeholder={`${CONNECTOR_SERVICE_LABELS[adding]} 계정에 붙일 이름 (선택, 예: 업무)`} onChange={(event) => setLabel(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void start(adding); } else if (event.key === "Escape") setAdding(null); }} autoFocus />
        <Button type="button" size="xs" disabled={busy} onClick={() => void start(adding)}>연결 시작</Button>
        <Button type="button" size="xs" variant="ghost" aria-label="닫기" onClick={() => setAdding(null)}><X aria-hidden="true" /></Button>
      </div>}

      {pending && <div className="account-login-box" role="status">
        <div className="account-login-line">
          <span>브라우저에서 {CONNECTOR_SERVICE_LABELS[pending.service]} 계정에 로그인하고 동의해 주세요. 끝나면 여기에 계정이 나타납니다.</span>
          <Button type="button" size="xs" variant="ghost" onClick={() => setPending(null)}>그만두기</Button>
        </div>
        <div className="account-login-hints"><a href={pending.url} target="_blank" rel="noreferrer" className="account-login-link"><ExternalLink aria-hidden="true" />동의 화면 열기</a></div>
      </div>}

      {accounts.length > 0 ? <ul className="account-list connector-list" aria-label="연결 계정">
        {accounts.map((account) => {
          const Icon = SERVICE_ICONS[account.service], bots = grantedBots(data, account);
          return <li key={account.id} className="account-row connector-row" data-account={account.id} data-state={account.state}>
            <span className="connector-service" data-service={account.service} aria-hidden="true"><Icon /></span>
            <span className="account-info">
              {editing?.id === account.id
                ? <input type="text" className="account-rename-input" maxLength={MAX_CONNECTOR_LABEL} value={editing.label} aria-label="계정 이름" onChange={(event) => setEditing({ id: account.id, label: event.target.value })} onBlur={() => rename(account)}
                    onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) rename(account); else if (event.key === "Escape") setEditing(null); }} autoFocus />
                : <strong>{account.label}</strong>}
              <small>{[CONNECTOR_SERVICE_LABELS[account.service], account.label === account.address ? null : account.address, account.actions.map((action) => connectorActionLabel(account.service, action)).join("·"), bots ? `봇 ${bots}개가 씀` : "준 봇 없음"].filter(Boolean).join(" · ")}</small>
            </span>
            {account.state === "expired" && <span className="connector-expired"><AlertTriangle aria-hidden="true" />다시 연결 필요</span>}
            <div className="account-row-tools">
              <button type="button" className="chat-icon-button" aria-label={`${account.label} 이름 바꾸기`} data-tooltip="이름 바꾸기" disabled={busy} onClick={() => setEditing({ id: account.id, label: account.label })}><Pencil aria-hidden="true" /></button>
              {!browserMode && <button type="button" className="chat-icon-button" aria-label={`${account.label} 다시 연결`} data-tooltip="동의를 다시 받습니다" disabled={busy || Boolean(pending) || !app?.configured} onClick={() => void start(account.service, account)}><RotateCw aria-hidden="true" /></button>}
              <button type="button" className="chat-icon-button" aria-label={`${account.label} 지우기`} data-tooltip="계정 지우기" disabled={busy} onClick={(event) => { removeRef.current = event.currentTarget; setRemoving(account); }}><Trash2 aria-hidden="true" /></button>
            </div>
          </li>;
        })}
      </ul> : <p className="connector-empty"><Plus aria-hidden="true" />{app?.configured ? "아직 연결한 계정이 없습니다. 위의 단추로 Gmail이나 Google Drive 계정을 연결해 보세요. 같은 서비스의 계정을 여러 개 연결할 수 있습니다."
        : browserMode ? "아직 연결한 계정이 없습니다. 계정은 봇이 있는 PC의 Relay 화면에서 연결합니다." : "먼저 Google OAuth 클라이언트를 등록해 주세요. 그 다음 Gmail·Google Drive 계정을 연결할 수 있습니다."}</p>}
    </div>}
    <p className="settings-note">
      봇 전용 계정을 만들지 않고 내 계정을 연결합니다. 연결한 뒤 Bots의 「계정」 탭에서 봇마다 줄 계정과 허용할 일(조회·초안 작성·발송 등)을 정합니다. 토큰은 {browserMode ? "봇이 있는 PC" : "이 PC"}에만 두고 원격 서버·브라우저·봇에게 보내지 않습니다.
      {browserMode && " 계정 연결과 OAuth 클라이언트 등록은 봇이 있는 PC의 Relay 화면에서 합니다."}
    </p>
    {removing && <ConfirmDialog open title={`「${removing.label}」 계정을 지울까요?`} confirmLabel="지우기"
      description={<p>{CONNECTOR_SERVICE_LABELS[removing.service]} {removing.address}의 토큰을 이 PC에서 지우고 Google에 준 동의를 거둡니다.{grantedBots(data!, removing) ? ` 이 계정을 받은 봇 ${grantedBots(data!, removing)}개에서도 빠집니다.` : ""}</p>}
      onConfirm={() => { const target = removing; setRemoving(null); void act(() => useConnectors.getState().remove(target.id)); }} onClose={() => setRemoving(null)} onCloseFocus={() => removeRef.current?.focus()} />}
  </section>;
}
