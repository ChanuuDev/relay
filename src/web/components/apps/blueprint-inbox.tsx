import { useEffect, useMemo, useRef, useState } from "react";
import { Marked } from "marked";
import {
  Bell, Bot, Check, CheckCheck, CheckCircle2, Copy, ExternalLink, FilePlus2, Inbox, Mail, MailOpen,
  RefreshCw, Search, Send, Trash2, Workflow, X,
} from "lucide-react";
import {
  INBOX_STATE_LABELS, useBlueprints, type BotDelivery, type InboxMessage,
} from "../../lib/blueprint";
import { useDesktop } from "../../lib/desktop-store";
import { useNotes } from "../../lib/notes";
import { SplitView } from "../desktop/split-view";
import { renderSafeHtml } from "./markdown/sanitize";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";

const mdParser = new Marked({ gfm: true, breaks: true });
const timeFmt = new Intl.DateTimeFormat("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

function snippetOf(body: string): string {
  return body
    .replace(/^#+\s*/gm, "")
    .replace(/```[\s\S]*?```/g, "[코드]")
    .replace(/[`*_~>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function InboxMarkdown({ body }: { body: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const html = mdParser.parse(body, { async: false }) as string;
    el.replaceChildren(renderSafeHtml(html, {}, document.documentElement.classList.contains("dark")));
  }, [body]);
  return <div ref={ref} className="bp-inbox-md" />;
}

/** 봇·에이전트가 `relay inbox reply` 또는 봇 어댑터를 통해 돌려보낸 작업 결과를 읽고 회신하는 수신함 화면. */
export function BlueprintInboxView({
  copy,
  onOpenBlueprint,
}: {
  copy: (value: string) => void | Promise<void>;
  onOpenBlueprint: (blueprintId: string) => void;
}) {
  const inbox = useBlueprints((s) => s.inbox);
  const inboxUnread = useBlueprints((s) => s.inboxUnread);
  const inboxLoading = useBlueprints((s) => s.inboxLoading);
  const selectedInboxId = useBlueprints((s) => s.selectedInboxId);
  const deliveries = useBlueprints((s) => s.deliveries);
  const fetchInbox = useBlueprints((s) => s.fetchInbox);
  const fetchDeliveries = useBlueprints((s) => s.fetchDeliveries);
  const selectInboxMessage = useBlueprints((s) => s.selectInboxMessage);
  const markInboxRead = useBlueprints((s) => s.markInboxRead);
  const deleteInboxMessage = useBlueprints((s) => s.deleteInboxMessage);
  const replyDelivery = useBlueprints((s) => s.replyDelivery);
  const openDeliveryChat = useBlueprints((s) => s.openDeliveryChat);

  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [search, setSearch] = useState("");
  const [replyText, setReplyText] = useState("");
  const [replyBusy, setReplyBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | "desktop" | "unsupported">(() => {
    if (typeof document !== "undefined" && document.documentElement.dataset.desktopNotify === "1") return "desktop";
    if (typeof Notification === "undefined") return "unsupported";
    return Notification.permission;
  });

  const handleEnableNotifications = async () => {
    if (typeof Notification === "undefined") return;
    try {
      const next = await Notification.requestPermission();
      setNotifPerm(next);
      if (next === "granted") setNotice({ ok: true, text: "Windows 알림을 켰습니다. 봇 작업이 완료되면 바로 알려 드립니다." });
      else if (next === "denied") setNotice({ ok: false, text: "브라우저 사이트 설정에서 알림을 허용해 주세요." });
    } catch { /* ignore */ }
  };

  useEffect(() => {
    void fetchInbox();
    void fetchDeliveries(undefined, true);
  }, [fetchInbox, fetchDeliveries]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return inbox.filter((m) => {
      if (filter === "unread" && m.readAt !== null) return false;
      if (!q) return true;
      return `${m.senderName} ${m.subject} ${m.blueprintTitle} ${m.body}`.toLowerCase().includes(q);
    });
  }, [inbox, filter, search]);

  const selected: InboxMessage | null = useMemo(
    () => (selectedInboxId ? inbox.find((m) => m.id === selectedInboxId) ?? null : null) ?? filtered[0] ?? null,
    [inbox, selectedInboxId, filtered],
  );

  const linkedDelivery: BotDelivery | null = useMemo(
    () => (selected?.deliveryId ? deliveries.find((d) => d.id === selected.deliveryId) ?? null : null),
    [selected, deliveries],
  );

  const handleSelect = (msg: InboxMessage) => {
    selectInboxMessage(msg.id);
    setNotice(null);
    if (msg.readAt === null) void markInboxRead([msg.id], true);
  };

  const handleSaveAsNote = () => {
    if (!selected) return;
    const title = selected.subject || selected.blueprintTitle || `${selected.senderName} 응답`;
    const metaLine = `> 보낸이: ${selected.senderName} · 시각: ${timeFmt.format(selected.createdAt)}${selected.blueprintTitle ? ` · 설계도: ${selected.blueprintTitle}` : ""}`;
    const noteId = useNotes.getState().createNote(null, {
      title,
      body: `${metaLine}\n\n${selected.body}`,
    });
    useNotes.getState().select(noteId);
    useDesktop.getState().open("notes");
    setNotice({ ok: true, text: `「${title}」 메모로 저장했습니다.` });
  };

  const handleReply = async () => {
    if (!linkedDelivery || !replyText.trim() || replyBusy) return;
    setReplyBusy(true);
    setNotice(null);
    try {
      await replyDelivery(linkedDelivery.id, replyText.trim());
      setReplyText("");
      setNotice({ ok: true, text: `${linkedDelivery.targetName}에게 후속 회신을 전달했습니다.` });
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error ? error.message : "회신 전송에 실패했습니다." });
    } finally {
      setReplyBusy(false);
    }
  };

  const handleOpenOrca = async () => {
    if (!linkedDelivery) return;
    setNotice(null);
    try {
      await openDeliveryChat(linkedDelivery.id);
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error ? error.message : "Orca 채팅을 열 수 없습니다." });
    }
  };

  const isTruncatedSnippet = Boolean(selected?.meta && (selected.meta as { truncatedSnippet?: unknown }).truncatedSnippet === true);

  return (
    <SplitView
      name="blueprint-inbox"
      className="bp-inbox-split"
      defaultWidth={310}
      minWidth={240}
      maxWidth={460}
      minMain={360}
      label="수신함 목록"
      side={
        <aside className="bp-inbox-sidebar material-chrome" aria-label="수신함 목록">
          <div className="bp-inbox-bar">
            <div className="bp-inbox-filter" role="tablist" aria-label="수신함 필터">
              <button
                type="button"
                role="tab"
                aria-selected={filter === "all"}
                className="bp-inbox-filter-btn"
                data-active={filter === "all" ? "" : undefined}
                onClick={() => setFilter("all")}
              >
                전체 <span className="bp-tab-count">{inbox.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === "unread"}
                className="bp-inbox-filter-btn"
                data-active={filter === "unread" ? "" : undefined}
                onClick={() => setFilter("unread")}
              >
                안 읽음 {inboxUnread > 0 && <span className="bp-tab-badge-unread">{inboxUnread}</span>}
              </button>
            </div>
            <div className="bp-inbox-bar-actions">
              {notifPerm === "default" && (
                <button
                  type="button"
                  className="bp-inbox-icon-btn"
                  title="Windows 알림 켜기"
                  aria-label="Windows 알림 켜기"
                  onClick={() => void handleEnableNotifications()}
                >
                  <Bell aria-hidden="true" />
                </button>
              )}
              {inboxUnread > 0 && (
                <button
                  type="button"
                  className="bp-inbox-icon-btn"
                  title="모두 읽음 처리"
                  aria-label="모두 읽음 처리"
                  onClick={() => void markInboxRead("all", true)}
                >
                  <CheckCheck aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className="bp-inbox-icon-btn"
                title="수신함 새로 고침"
                aria-label="수신함 새로 고침"
                disabled={inboxLoading}
                onClick={() => { void fetchDeliveries(undefined, true); void fetchInbox(); }}
              >
                <RefreshCw className={inboxLoading ? "animate-spin" : undefined} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="bp-inbox-search">
            <InputGroup>
              <InputGroupAddon align="inline-start"><Search aria-hidden="true" /></InputGroupAddon>
              <InputGroupInput
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="봇·제목·내용 검색"
                aria-label="수신함 검색"
              />
              {search && (
                <InputGroupAddon align="inline-end">
                  <button type="button" className="bp-icon-btn" aria-label="검색어 지우기" onClick={() => setSearch("")}>
                    <X aria-hidden="true" />
                  </button>
                </InputGroupAddon>
              )}
            </InputGroup>
          </div>

          <div className="bp-inbox-list" role="listbox" aria-label="수신함 메시지 목록">
            {filtered.map((msg) => {
              const active = selected?.id === msg.id;
              const unread = msg.readAt === null;
              return (
                <button
                  key={msg.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className="bp-inbox-row"
                  data-active={active ? "" : undefined}
                  data-unread={unread ? "" : undefined}
                  onClick={() => handleSelect(msg)}
                >
                  <div className="bp-inbox-row-top">
                    <span className="bp-inbox-unread-dot" aria-hidden="true" />
                    <span className="bp-inbox-sender">{msg.senderName || "봇"}</span>
                    <span className="bp-inbox-state-tag" data-state={msg.state}>
                      {INBOX_STATE_LABELS[msg.state] ?? msg.state}
                    </span>
                    <time className="bp-inbox-time">{timeFmt.format(msg.createdAt)}</time>
                  </div>
                  <div className="bp-inbox-subject">{msg.subject || msg.blueprintTitle || "봇 응답"}</div>
                  <div className="bp-inbox-snippet">{snippetOf(msg.body)}</div>
                </button>
              );
            })}
            {!filtered.length && (
              <div className="bp-inbox-empty-list">
                <Inbox aria-hidden="true" />
                <p>{filter === "unread" ? "안 읽은 메시지가 없습니다." : "도착한 봇 응답이 없습니다."}</p>
                <small>봇이 <code>relay inbox reply &lt;전달ID&gt;</code>로 회신하거나 Orca 봇이 작업을 완료하면 이곳에 쌓입니다.</small>
              </div>
            )}
          </div>
        </aside>
      }
      main={
        <section className="bp-inbox-reader" aria-label="수신함 메시지 본문">
          {!selected ? (
            <div className="bp-inbox-empty-reader">
              <Inbox aria-hidden="true" />
              <h3>Relay 수신함</h3>
              <p>블루프린트를 받은 봇이 작업을 마치면 결과 보고서가 이곳으로 도착합니다.</p>
              <div className="bp-inbox-cmd-hint">
                <code>relay inbox reply &lt;deliveryId&gt; --stdin</code>
              </div>
            </div>
          ) : (
            <>
              <header className="bp-inbox-head">
                <div className="bp-inbox-head-info">
                  <div className="bp-inbox-head-meta">
                    <span className="bp-inbox-sender-pill">
                      <Bot aria-hidden="true" />
                      {selected.senderName || "봇"}
                    </span>
                    <span className="bp-state-pill" data-state={selected.state === "info" ? "sent" : selected.state}>
                      {INBOX_STATE_LABELS[selected.state] ?? selected.state}
                    </span>
                    {selected.blueprintTitle && (
                      <span className="bp-inbox-bp-tag">{selected.blueprintTitle}</span>
                    )}
                    <time className="bp-inbox-head-time">{timeFmt.format(selected.createdAt)}</time>
                  </div>
                  <h2>{selected.subject || selected.blueprintTitle || "봇 응답"}</h2>
                </div>

                <div className="bp-inbox-head-actions">
                  {selected.blueprintId && (
                    <Button type="button" variant="outline" size="xs" onClick={() => onOpenBlueprint(selected.blueprintId!)}>
                      <Workflow aria-hidden="true" />설계도 보기
                    </Button>
                  )}
                  {linkedDelivery?.adapterId === "orca" && (
                    <Button type="button" variant="outline" size="xs" onClick={() => void handleOpenOrca()}>
                      <ExternalLink aria-hidden="true" />Orca에서 열기
                    </Button>
                  )}
                  <Button type="button" variant="outline" size="xs" onClick={handleSaveAsNote}>
                    <FilePlus2 aria-hidden="true" />메모로 저장
                  </Button>
                  <Button type="button" variant="outline" size="xs" onClick={() => void copy(selected.body)}>
                    <Copy aria-hidden="true" />복사
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void markInboxRead([selected.id], selected.readAt === null)}
                    title={selected.readAt === null ? "읽음 처리" : "안 읽음으로 표시"}
                  >
                    {selected.readAt === null ? <MailOpen aria-hidden="true" /> : <Mail aria-hidden="true" />}
                    {selected.readAt === null ? "읽음" : "안 읽음"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    aria-label="수신함 메시지 삭제"
                    onClick={() => void deleteInboxMessage(selected.id)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              </header>

              {notice && (
                <div className={`bp-inbox-notice ${notice.ok ? "bp-alert-ok" : "bp-alert-err"}`} role="status">
                  <Check aria-hidden="true" />
                  <span>{notice.text}</span>
                </div>
              )}

              {isTruncatedSnippet && (
                <div className="bp-inbox-snippet-banner">
                  <span>Orca 채팅 목록에서 가져온 요약본입니다. 봇이 <code>relay inbox reply</code>로 회신하면 전체 Markdown 보고서가 이 자리에 표시됩니다.</span>
                  {linkedDelivery?.adapterId === "orca" && (
                    <button type="button" className="bp-link-btn" onClick={() => void handleOpenOrca()}>
                      Orca에서 전문 보기
                    </button>
                  )}
                </div>
              )}

              <div className="bp-inbox-body-scroll">
                <InboxMarkdown body={selected.body} />

                {linkedDelivery && linkedDelivery.replies.length > 1 && (
                  <section className="bp-inbox-thread">
                    <h4>주고받은 대화 ({linkedDelivery.replies.length})</h4>
                    <ul className="bp-reply-thread">
                      {linkedDelivery.replies.map((r, i) => (
                        <li key={i}>
                          <span>{r.from === "user" ? "나" : linkedDelivery.targetName}</span>
                          <p>{r.text}</p>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>

              {linkedDelivery && (
                <form
                  className="bp-inbox-reply-bar"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleReply();
                  }}
                >
                  <input
                    className="bp-inbox-reply-input"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder={`${linkedDelivery.targetName}에게 후속 질문이나 추가 지시 입력…`}
                    aria-label="봇에게 후속 회신 입력"
                    maxLength={4000}
                    disabled={replyBusy}
                  />
                  <button
                    type="submit"
                    className="bp-chat-send-btn"
                    aria-label="후속 회신 전송"
                    disabled={!replyText.trim() || replyBusy}
                  >
                    <Send aria-hidden="true" />
                  </button>
                </form>
              )}
            </>
          )}
        </section>
      }
    />
  );
}

/** 완료된 봇 응답(Inbox)이 새로 도착하면 화면 우측 상단에 띄우는 글래스 토스트 스택. 클릭하면 해당 메시지로 바로 이동한다. */
export function InboxToasts() {
  const toasts = useBlueprints((s) => s.inboxToasts);
  const dismiss = useBlueprints((s) => s.dismissInboxToast);
  const openInboxMessage = useBlueprints((s) => s.openInboxMessage);
  const openDesktopApp = useDesktop((s) => s.open);

  useEffect(() => {
    if (!toasts.length) return;
    const timers = toasts.map((t) => setTimeout(() => dismiss(t.id), 8000));
    return () => { for (const timer of timers) clearTimeout(timer); };
  }, [toasts, dismiss]);

  if (!toasts.length) return null;
  return (
    <div className="inbox-toast-stack" aria-live="polite" aria-label="봇 완료 알림">
      {toasts.map((msg) => {
        const title = msg.subject || msg.blueprintTitle || "봇 작업 완료";
        const preview = snippetOf(msg.body);
        return (
          <div key={msg.id} className="inbox-toast material-toast" role="status">
            <button
              type="button"
              className="inbox-toast-main"
              onClick={() => {
                openDesktopApp("blueprint");
                void openInboxMessage(msg.id);
              }}
            >
              <span className="inbox-toast-icon" aria-hidden="true">
                <CheckCircle2 />
              </span>
              <span className="inbox-toast-body">
                <span className="inbox-toast-meta">
                  <strong>{msg.senderName || "봇"}</strong>
                  <span>· 작업 완료</span>
                </span>
                <span className="inbox-toast-title">{title}</span>
                {preview && <span className="inbox-toast-snippet">{preview}</span>}
              </span>
            </button>
            <button
              type="button"
              className="inbox-toast-close"
              aria-label="알림 닫기"
              onClick={() => dismiss(msg.id)}
            >
              <X aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
