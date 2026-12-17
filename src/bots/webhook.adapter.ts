import { botDeliveryMessage, type BotDelivery, type BotProfile, type BotTarget } from "@relay/core";
import type { StoredBotProfileSecret } from "../blueprint/blueprint.store";
import { outward } from "../staging";
import type { BotAdapter, BotAdapterHealth, BotChatReceipt, BotChatSendRequest, BotDeliveryReceipt, BotDeliveryRequest } from "./types";

type Soon<T> = T | Promise<T>;
export interface WebhookProfileProvider {
  listProfiles(): Soon<BotProfile[]>;
  getProfileSecret(id: string): Soon<{ profile: BotProfile; secret: StoredBotProfileSecret } | null>;
}

const profileIdOf = (targetId: string) => (targetId.startsWith("webhook:") ? targetId.slice("webhook:".length) : targetId);

/** 채팅의 답은 봇이 글을 다 쓸 때까지 걸리므로 전달보다 오래 기다린다. */
const CHAT_TIMEOUT_MS = 180_000;
/** 함께 보내는 앞선 대화의 수. */
const CHAT_HISTORY_KEPT = 40;

function headersOf(secret: StoredBotProfileSecret): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", ...(secret.extraHeaders ?? {}) };
  if (secret.authHeader && secret.authToken) headers[secret.authHeader] = secret.authToken;
  else if (secret.authToken) headers.Authorization = secret.authToken.startsWith("Bearer ") ? secret.authToken : `Bearer ${secret.authToken}`;
  return headers;
}

/** 범용 HTTP Webhook 봇 어댑터. Slack/Discord/n8n/Orca webhook.call/사내 봇 등 HTTP POST로 받는 모든 봇을 지원한다. */
export class WebhookBotAdapter implements BotAdapter {
  readonly id = "webhook";
  readonly label = "Webhook 봇";

  constructor(
    private readonly store: WebhookProfileProvider,
    private readonly send: typeof fetch = outward,
  ) {}

  async health(): Promise<BotAdapterHealth> {
    const count = (await this.store.listProfiles()).filter((p) => p.adapterId === this.id && p.enabled).length;
    return { ok: true, reason: count ? undefined : "등록된 Webhook 봇이 없습니다." };
  }

  async discover(): Promise<BotTarget[]> {
    return (await this.store.listProfiles())
      .filter((p) => p.adapterId === this.id)
      .map((p): BotTarget => ({
        id: `webhook:${p.id}`,
        adapterId: this.id,
        providerTargetId: p.id,
        name: p.name,
        description: p.description || p.endpointMasked,
        status: p.enabled ? "online" : "paused",
        deviceId: p.deviceId || "local",
        capabilities: ["inline_delivery", "link_delivery", "reply"],
        defaultDeliveryStyle: p.defaultDeliveryStyle,
        meta: { endpointMasked: p.endpointMasked, hasSecret: p.hasSecret },
      }));
  }

  async deliver(request: BotDeliveryRequest): Promise<BotDeliveryReceipt> {
    const found = await this.store.getProfileSecret(profileIdOf(request.target.targetId));
    if (!found) return { state: "failed", error: "등록된 Webhook 봇을 찾을 수 없습니다." };
    if (!found.profile.enabled) return { state: "failed", error: "비활성화된 Webhook 봇입니다." };
    if (!found.secret.url) return { state: "failed", error: "Webhook URL이 비어 있습니다." };

    const headers = headersOf(found.secret);

    const message = botDeliveryMessage(request.compiled, request.deliveryStyle, request.extraNote, { deliveryId: request.deliveryId });
    const payload = {
      schemaVersion: 1,
      event: "relay.blueprint.deliver",
      deliveryId: request.deliveryId,
      blueprintId: request.blueprintId,
      shortId: request.compiled.shortId,
      slug: request.compiled.slug,
      title: request.blueprintTitle,
      subject: request.subject,
      extraNote: request.extraNote,
      deliveryStyle: request.deliveryStyle,
      referenceLine: request.compiled.referenceLine,
      cliCommand: request.compiled.cliCommand,
      inboxReplyCommand: `relay inbox reply ${request.deliveryId} --stdin`,
      inboxEndpoint: "/api/v1/inbox",
      compiledHash: request.compiled.compiledHash,
      tokens: request.compiled.tokens,
      message,
      ...(request.deliveryStyle === "inline" ? { markdown: request.compiled.markdown } : {}),
      manifest: request.compiled.manifest,
    };

    try {
      const response = await this.send(found.secret.url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await response.text().catch(() => "");
      if (!response.ok) {
        return { state: "failed", externalRef: { status: response.status }, error: `Webhook 응답 HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ""}` };
      }
      let botReply: string | undefined;
      try {
        const parsed = JSON.parse(text) as { reply?: unknown };
        if (typeof parsed?.reply === "string" && parsed.reply.trim()) botReply = parsed.reply.trim().slice(0, 1000);
      } catch { /* 평문 응답은 summary로만 남긴다. */ }
      return {
        state: "sent",
        externalRef: { status: response.status, profileId: found.profile.id },
        summary: botReply ?? (text.trim() ? text.trim().slice(0, 500) : `HTTP ${response.status} 응답으로 전달했습니다.`),
        ...(botReply ? { reply: { at: Date.now(), from: "bot" as const, text: botReply } } : {}),
      };
    } catch (error) {
      return { state: "failed", error: error instanceof Error ? error.message : "Webhook 전송 실패" };
    }
  }

  async reply(delivery: BotDelivery, body: string): Promise<BotDeliveryReceipt> {
    const found = await this.store.getProfileSecret(profileIdOf(delivery.targetId));
    if (!found || !found.secret.url) return { state: "failed", error: "Webhook 봇 설정을 찾을 수 없습니다." };
    const headers = headersOf(found.secret);
    try {
      const response = await this.send(found.secret.url, {
        method: "POST", headers,
        body: JSON.stringify({ schemaVersion: 1, event: "relay.blueprint.reply", deliveryId: delivery.id, blueprintId: delivery.blueprintId, body }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) return { state: "failed", error: `Webhook 회신 실패 (HTTP ${response.status})` };
      return { state: "sent", summary: "Webhook 회신을 전달했습니다." };
    } catch (error) {
      return { state: "failed", error: error instanceof Error ? error.message : "Webhook 회신 실패" };
    }
  }

  /**
   * 채팅: 말 한 번을 `relay.chat.message` 이벤트로 POST하고, 응답 JSON의 `reply`(없으면 응답 글)를 곧바로 답으로 삼는다.
   * Webhook 봇은 대화를 기억하지 못할 수 있으므로 앞선 대화(history)를 함께 보낸다.
   */
  async chatSend(request: BotChatSendRequest): Promise<BotChatReceipt> {
    const found = await this.store.getProfileSecret(profileIdOf(request.target.targetId));
    if (!found) return { state: "failed", error: "등록된 Webhook 봇을 찾을 수 없습니다." };
    if (!found.profile.enabled) return { state: "failed", error: "비활성화된 Webhook 봇입니다." };
    if (!found.secret.url) return { state: "failed", error: "Webhook URL이 비어 있습니다." };
    const payload = {
      schemaVersion: 1,
      event: "relay.chat.message",
      chatId: request.threadId,
      messageId: request.messageId,
      title: request.title,
      text: request.text,
      history: request.history.slice(-CHAT_HISTORY_KEPT),
    };
    try {
      const response = await this.send(found.secret.url, {
        method: "POST",
        headers: headersOf(found.secret),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
      });
      const text = await response.text().catch(() => "");
      if (!response.ok) return { state: "failed", error: `Webhook 응답 HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ""}` };
      let reply = text.trim();
      try {
        const parsed = JSON.parse(text) as { reply?: unknown } | null;
        // JSON으로 답한 봇은 reply만 답이다. reply가 없으면 답을 남기지 않은 것으로 본다.
        reply = parsed && typeof parsed === "object" && typeof parsed.reply === "string" ? parsed.reply.trim() : "";
      } catch { /* JSON이 아니면 응답 글 전체가 답이다. */ }
      return { state: "done", reply, externalRef: { profileId: found.profile.id, status: response.status } };
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      return { state: "failed", error: timedOut ? "Webhook 봇이 제때 답하지 않았습니다." : error instanceof Error ? error.message : "Webhook 전송 실패" };
    }
  }
}
