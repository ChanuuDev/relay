import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bot, CheckCircle2, ExternalLink, Globe, MessageSquare, MessagesSquare, Pencil, Plus, RefreshCw, Search, Send, Trash2, Webhook, X,
} from "lucide-react";
import {
  BOT_STATUS_LABELS, DELIVERY_STATE_LABELS, DELIVERY_STYLE_LABELS, DELIVERY_STYLES,
  type BotDelivery, type BotProfile, type BotTarget, type DeliveryStyle,
} from "@relay/core";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { deliveryChatLabel, useBlueprints } from "../../lib/blueprint";
import { ReplyThread } from "./blueprint-thread";
import { BpSelect } from "./blueprint-window";

const CAP_LABELS: Record<string, string> = {
  discover: "자동 탐지",
  chats: "채팅 선택",
  link_delivery: "링크 전달",
  inline_delivery: "전문 전달",
  reply: "간단 회신",
  status: "상태 확인",
  cancel: "멈추기",
};

const timeFmt = new Intl.DateTimeFormat("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

type FormState = {
  id?: string;
  name: string;
  description: string;
  endpoint: string;
  authHeader: string;
  authToken: string;
  defaultDeliveryStyle: DeliveryStyle;
  enabled: boolean;
};

const EMPTY_FORM: FormState = {
  name: "",
  description: "",
  endpoint: "",
  authHeader: "Authorization",
  authToken: "",
  defaultDeliveryStyle: "hybrid",
  enabled: true,
};

export function BlueprintBotsView() {
  const bots = useBlueprints((s) => s.bots);
  const botsLoading = useBlueprints((s) => s.botsLoading);
  const botsError = useBlueprints((s) => s.botsError);
  const deliveries = useBlueprints((s) => s.deliveries);
  const deliveriesLoading = useBlueprints((s) => s.deliveriesLoading);
  const fetchBots = useBlueprints((s) => s.fetchBots);
  const fetchDeliveries = useBlueprints((s) => s.fetchDeliveries);
  const saveBotProfile = useBlueprints((s) => s.saveBotProfile);
  const deleteBotProfile = useBlueprints((s) => s.deleteBotProfile);
  const pickBotForDelivery = useBlueprints((s) => s.pickBotForDelivery);
  const replyDelivery = useBlueprints((s) => s.replyDelivery);
  const openDeliveryChat = useBlueprints((s) => s.openDeliveryChat);

  const [query, setQuery] = useState("");
  const [adapterFilter, setAdapterFilter] = useState<string>("all");
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyBusy, setReplyBusy] = useState<Record<string, boolean>>({});
  const [replyError, setReplyError] = useState<string | null>(null);

  const adapters = bots?.adapters ?? [];
  const adapterLabels = useMemo(() => new Map(adapters.map((a) => [a.id, a.label])), [adapters]);
  const allBots = bots?.items ?? [];
  const profiles = bots?.profiles ?? [];
  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);

  const filteredBots = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allBots.filter((b) => {
      if (adapterFilter !== "all" && b.adapterId !== adapterFilter) return false;
      if (onlineOnly && b.status !== "online") return false;
      if (!q) return true;
      const aLabel = adapterLabels.get(b.adapterId) ?? b.adapterId;
      return `${b.name} ${b.description ?? ""} ${aLabel} ${b.agent ?? ""} ${b.deviceName ?? ""}`.toLowerCase().includes(q);
    });
  }, [allBots, adapterFilter, adapterLabels, onlineOnly, query]);

  function openNewForm() {
    setForm(EMPTY_FORM);
    setFormError(null);
    setShowForm(true);
  }

  function openEditProfile(profile: BotProfile) {
    setForm({
      id: profile.id,
      name: profile.name,
      description: profile.description,
      endpoint: "",
      authHeader: "Authorization",
      authToken: "",
      defaultDeliveryStyle: profile.defaultDeliveryStyle,
      enabled: profile.enabled,
    });
    setFormError(null);
    setShowForm(true);
  }

  // 폼은 목록 위에 펴진다. 아래쪽 봇에서 「수정」을 눌러도 폼이 보이도록 그 자리로 간다.
  const formRef = useRef<HTMLElement>(null);
  useEffect(() => { if (showForm) formRef.current?.scrollIntoView({ block: "nearest" }); }, [showForm, form.id]);

  async function submitProfile(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!form.name.trim()) { setFormError("봇 이름을 입력하세요."); return; }
    if (!form.id && !form.endpoint.trim()) { setFormError("Webhook URL(https:// 또는 http://localhost)을 입력하세요."); return; }
    setSaving(true);
    try {
      await saveBotProfile({
        ...(form.id ? { id: form.id } : {}),
        adapterId: "webhook",
        name: form.name.trim(),
        description: form.description.trim(),
        ...(form.endpoint.trim() ? { url: form.endpoint.trim() } : {}),
        authHeader: form.authHeader.trim(),
        ...(form.authToken.trim() ? { authToken: form.authToken.trim() } : {}),
        defaultDeliveryStyle: form.defaultDeliveryStyle,
        enabled: form.enabled,
      });
      setShowForm(false);
      setForm(EMPTY_FORM);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "저장에 실패했습니다.");
    } finally {
      setSaving(false);
    }
  }

  async function sendReply(delivery: BotDelivery) {
    const text = (replyDrafts[delivery.id] ?? "").trim();
    if (!text) return;
    setReplyBusy((m) => ({ ...m, [delivery.id]: true }));
    setReplyError(null);
    try {
      await replyDelivery(delivery.id, text);
      setReplyDrafts((m) => ({ ...m, [delivery.id]: "" }));
    } catch (err) {
      setReplyError(err instanceof Error ? err.message : "회신 전송에 실패했습니다.");
    } finally {
      setReplyBusy((m) => ({ ...m, [delivery.id]: false }));
    }
  }

  return (
    <div className="bp-bots-view" aria-label="봇 목록 및 관리">
      <section className="bp-bots-section">
        <div className="bp-bots-head">
          <div>
            <h2>연결된 봇 어댑터</h2>
            <p className="bp-muted">Relay·Orca·Webhook 봇을 한눈에 확인하고, 블루프린트 설계도를 바로 전달할 수 있습니다.</p>
          </div>
          <div className="bp-bots-head-actions">
            <Button type="button" variant="outline" size="icon-xs" aria-label="새로고침" title="새로 고침" disabled={botsLoading} onClick={() => void fetchBots(true)}>
              <RefreshCw className={botsLoading ? "bp-spin" : undefined} aria-hidden="true" />
            </Button>
            <Button type="button" size="xs" onClick={openNewForm}>
              <Plus aria-hidden="true" />Webhook 봇 추가
            </Button>
          </div>
        </div>

        {botsError && <div className="bp-alert bp-alert-err" role="alert">{botsError}</div>}

        <div className="bp-adapter-strip">
          {adapters.map((a) => (
            <div key={a.id} className="bp-adapter-card" data-ok={a.ok ? "" : undefined}>
              <div className="bp-adapter-top">
                <span className="bp-dot" data-state={a.ok ? "online" : "offline"} />
                <strong>{a.label}</strong>
                {a.version && <span className="bp-chip">v{a.version}</span>}
                <span className="bp-adapter-count">{a.count}개</span>
              </div>
              <p className="bp-adapter-sub">{a.ok ? "정상 연결됨" : (a.reason || "연결되지 않음")}</p>
            </div>
          ))}
          {!adapters.length && !botsLoading && (
            <div className="bp-empty-inline">어댑터 정보를 아직 불러오지 못했습니다. 새로고침을 눌러 확인하세요.</div>
          )}
        </div>
      </section>

      {showForm && (
        <section ref={formRef} className="bp-bots-section bp-profile-form-card" aria-label={form.id ? "Webhook 봇 수정" : "Webhook 봇 추가"}>
          <div className="bp-bots-head">
            <h3>{form.id ? "Webhook 봇 수정" : "새 Webhook 봇 등록"}</h3>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="닫기" onClick={() => setShowForm(false)}>
              <X aria-hidden="true" />
            </Button>
          </div>
          <form className="bp-form-grid" onSubmit={(e) => void submitProfile(e)}>
            <label className="bp-field">
              <span>봇 이름 *</span>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="예: 리뷰 Webhook 봇" maxLength={120} required />
            </label>
            <div className="bp-field">
              <span>기본 전달 방식</span>
              <BpSelect
                ariaLabel="기본 전달 방식"
                value={form.defaultDeliveryStyle}
                onValueChange={(v) => setForm({ ...form, defaultDeliveryStyle: v as DeliveryStyle })}
                options={DELIVERY_STYLES.map((st) => ({ value: st, label: DELIVERY_STYLE_LABELS[st] }))}
              />
            </div>
            <label className="bp-field bp-field-wide">
              <span>Webhook URL {form.id ? "(변경할 때만 입력)" : "*"}</span>
              <Input
                value={form.endpoint}
                onChange={(e) => setForm({ ...form, endpoint: e.target.value })}
                placeholder={form.id ? `현재 저장됨: ${profileById.get(form.id)?.endpointMasked ?? "마스킹됨"}` : "https://hooks.example.com/relay-blueprint"}
                type="url"
                required={!form.id}
              />
            </label>
            <label className="bp-field">
              <span>인증 헤더 이름</span>
              <Input value={form.authHeader} onChange={(e) => setForm({ ...form, authHeader: e.target.value })} placeholder="Authorization" maxLength={80} />
            </label>
            <label className="bp-field">
              <span>인증 토큰 (비밀 · 저장 후 비공개)</span>
              <Input
                type="password"
                value={form.authToken}
                onChange={(e) => setForm({ ...form, authToken: e.target.value })}
                placeholder={form.id && profileById.get(form.id)?.hasSecret ? "이미 설정됨 (변경 시 입력)" : "Bearer ... (선택)"}
                autoComplete="new-password"
              />
            </label>
            <label className="bp-field bp-field-wide">
              <span>설명 / 역할</span>
              <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="이 봇이 맡는 작업이나 특징을 적어 두세요." rows={2} maxLength={500} />
            </label>
            <label className="bp-check">
              <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
              <span>활성화 (전달 대상 봇 목록에 표시)</span>
            </label>
            {formError && <div className="bp-alert bp-alert-err bp-field-wide" role="alert">{formError}</div>}
            <div className="bp-form-actions bp-field-wide">
              <Button type="button" variant="ghost" size="xs" onClick={() => setShowForm(false)}>취소</Button>
              <Button type="submit" size="xs" disabled={saving}>{saving ? "저장 중…" : (form.id ? "변경 저장" : "Webhook 봇 등록")}</Button>
            </div>
          </form>
        </section>
      )}

      <section className="bp-bots-section">
        <div className="bp-bots-filter-bar">
          <div className="bp-search-wrap">
            <Search aria-hidden="true" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="봇 이름·역할·모델 검색" aria-label="봇 검색" />
          </div>
          <div className="bp-filter-pills" role="group" aria-label="어댑터 필터">
            <button type="button" className="bp-pill" data-active={adapterFilter === "all" ? "" : undefined} onClick={() => setAdapterFilter("all")}>
              전체 ({allBots.length})
            </button>
            {adapters.map((a) => (
              <button key={a.id} type="button" className="bp-pill" data-active={adapterFilter === a.id ? "" : undefined} onClick={() => setAdapterFilter(a.id)}>
                {a.label} ({a.count})
              </button>
            ))}
          </div>
          <label className="bp-check bp-check-inline">
            <input type="checkbox" checked={onlineOnly} onChange={(e) => setOnlineOnly(e.target.checked)} />
            <span>온라인만</span>
          </label>
        </div>

        <div className="bp-bot-grid" role="list" aria-label="봇 목록">
          {filteredBots.map((bot: BotTarget) => {
            const profile = bot.adapterId === "webhook" ? profileById.get(bot.providerTargetId) : undefined;
            return (
              <article key={bot.id} className="bp-bot-card" role="listitem" data-status={bot.status}>
                <div className="bp-bot-card-head">
                  <div className="bp-bot-title-wrap">
                    <span className="bp-bot-icon">
                      {bot.adapterId === "webhook" ? <Webhook aria-hidden="true" /> : <Bot aria-hidden="true" />}
                    </span>
                    <div>
                      <h3 className="bp-bot-name">{bot.name}</h3>
                      <div className="bp-bot-meta">
                        <span>{adapterLabels.get(bot.adapterId) ?? bot.adapterId}</span>
                        {bot.agent && <span>· {bot.agent}</span>}
                        {bot.deviceName && <span>· {bot.deviceName}</span>}
                      </div>
                    </div>
                  </div>
                  <span className="bp-status-badge" data-status={bot.status}>
                    <span className="bp-dot" data-state={bot.status} />
                    {BOT_STATUS_LABELS[bot.status]}
                  </span>
                </div>

                {bot.description && <p className="bp-bot-desc">{bot.description}</p>}

                {profile && (
                  <p className="bp-bot-endpoint">
                    <Globe aria-hidden="true" />
                    <code>{profile.endpointMasked}</code>
                    {profile.hasSecret && <span className="bp-chip">인증 토큰 설정됨</span>}
                  </p>
                )}

                <div className="bp-bot-caps">
                  {bot.capabilities.map((cap) => (
                    <span key={cap} className="bp-chip">{CAP_LABELS[cap] ?? cap}</span>
                  ))}
                  <span className="bp-chip">기본: {DELIVERY_STYLE_LABELS[bot.defaultDeliveryStyle]}</span>
                </div>

                {bot.chats && bot.chats.length > 0 && (
                  <div className="bp-bot-chats">
                    <span className="bp-bot-chats-label"><MessageSquare aria-hidden="true" />채팅방 {bot.chats.length}개</span>
                    <div className="bp-bot-chat-list">
                      {bot.chats.slice(0, 5).map((chat) => (
                        <span key={chat.id} className="bp-chat-pill" data-home={chat.home ? "" : undefined}>
                          {chat.title}{chat.home ? " (Home)" : ""}
                        </span>
                      ))}
                      {bot.chats.length > 5 && <span className="bp-chat-pill">외 {bot.chats.length - 5}개</span>}
                    </div>
                  </div>
                )}

                <div className="bp-bot-actions">
                  <Button type="button" size="xs" onClick={() => pickBotForDelivery(bot.id)}>
                    <Send aria-hidden="true" />이 봇으로 전달
                  </Button>
                  {profile && (
                    <>
                      <Button type="button" variant="outline" size="icon-xs" aria-label="수정" title="수정" onClick={() => openEditProfile(profile)}>
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button type="button" variant="ghost" size="icon-xs" aria-label="삭제" title="삭제" onClick={() => void deleteBotProfile(profile.id)}>
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
          {!filteredBots.length && (
            <div className="bp-empty-box">
              <Bot aria-hidden="true" />
              <p>{allBots.length ? "조건에 맞는 봇이 없습니다." : "탐지된 봇이 아직 없습니다."}</p>
              <small>Orca가 실행 중이면 자동으로 봇이 나타나고, 상단의 「Webhook 봇 추가」로 외부 봇을 등록할 수도 있습니다.</small>
            </div>
          )}
        </div>
      </section>

      <section className="bp-bots-section">
        <div className="bp-bots-head">
          <h3>최근 봇 전달 기록 ({deliveries.length})</h3>
          <Button type="button" variant="outline" size="xs" disabled={deliveriesLoading} onClick={() => void fetchDeliveries(undefined, true)}>
            <RefreshCw className={deliveriesLoading ? "bp-spin" : undefined} aria-hidden="true" />상태 동기화
          </Button>
        </div>
        {replyError && <div className="bp-alert bp-alert-err" role="alert">{replyError}</div>}
        {deliveries.length === 0 ? (
          <p className="bp-muted">아직 봇에게 전달한 기록이 없습니다. 캔버스에서 설계도를 조립해 전달해 보세요.</p>
        ) : (
          <div className="bp-delivery-list">
            {deliveries.slice(0, 15).map((d) => (
              <article key={d.id} className="bp-delivery-card" data-state={d.state}>
                <div className="bp-delivery-top">
                  <span className="bp-state-pill" data-state={d.state}>
                    {(d.state === "sent" || d.state === "finished" || d.state === "waiting") ? <CheckCircle2 aria-hidden="true" /> : null}
                    {DELIVERY_STATE_LABELS[d.state]}
                  </span>
                  <strong>{d.targetName}</strong>
                  <span className="bp-muted">· {d.blueprintTitle}</span>
                  <time className="bp-delivery-time">{timeFmt.format(d.updatedAt)}</time>
                </div>
                {d.summary && <p className="bp-delivery-summary">{d.summary}</p>}
                {d.error && <p className="bp-delivery-error">{d.error}</p>}
                {deliveryChatLabel(d) && (
                  <div className="bp-delivery-actions">
                    <button type="button" className="bp-open-orca-btn" onClick={() => void openDeliveryChat(d.id).catch((e) => setReplyError(e instanceof Error ? e.message : "봇 채팅을 열 수 없습니다."))}>
                      {d.adapterId === "native" ? <MessagesSquare aria-hidden="true" /> : <ExternalLink aria-hidden="true" />}{deliveryChatLabel(d)}
                    </button>
                  </div>
                )}
                {d.replies.length > 0 && (
                  <ReplyThread replies={d.replies} botName={d.targetName} density="compact" />
                )}
                {(d.state === "sent" || d.state === "working" || d.state === "waiting" || d.state === "finished") && (
                  <form className="bp-reply-form" onSubmit={(e) => { e.preventDefault(); void sendReply(d); }}>
                    <Input
                      value={replyDrafts[d.id] ?? ""}
                      onChange={(e) => setReplyDrafts((m) => ({ ...m, [d.id]: e.target.value }))}
                      placeholder="간단한 후속 회신 보내기…"
                      aria-label={`${d.targetName}에게 회신`}
                    />
                    <Button type="submit" size="xs" variant="outline" disabled={replyBusy[d.id] || !(replyDrafts[d.id] ?? "").trim()}>
                      회신
                    </Button>
                  </form>
                )}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
