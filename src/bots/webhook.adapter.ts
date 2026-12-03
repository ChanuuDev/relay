import { botDeliveryMessage, type BotDelivery, type BotProfile, type BotTarget } from "@relay/core";
import type { StoredBotProfileSecret } from "../blueprint/blueprint.store";
import type { BotAdapter, BotAdapterHealth, BotDeliveryReceipt, BotDeliveryRequest } from "./types";

export interface WebhookProfileProvider {
  listProfiles(): BotProfile[];
  getProfileSecret(id: string): { profile: BotProfile; secret: StoredBotProfileSecret } | null;
}

const profileIdOf = (targetId: string) => (targetId.startsWith("webhook:") ? targetId.slice("webhook:".length) : targetId);

/** 범용 HTTP Webhook 봇 어댑터. Slack/Discord/n8n/Orca webhook.call/사내 봇 등 HTTP POST로 받는 모든 봇을 지원한다. */
export class WebhookBotAdapter implements BotAdapter {
  readonly id = "webhook";
  readonly label = "Webhook 봇";

  constructor(
    private readonly store: WebhookProfileProvider,
    private readonly send: typeof fetch = fetch,
  ) {}

  async health(): Promise<BotAdapterHealth> {
    const count = this.store.listProfiles().filter((p) => p.adapterId === this.id && p.enabled).length;
    return { ok: true, reason: count ? undefined : "등록된 Webhook 봇이 없습니다." };
  }

  async discover(): Promise<BotTarget[]> {
    return this.store.listProfiles()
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
    const found = this.store.getProfileSecret(profileIdOf(request.target.targetId));
    if (!found) return { state: "failed", error: "등록된 Webhook 봇을 찾을 수 없습니다." };
    if (!found.profile.enabled) return { state: "failed", error: "비활성화된 Webhook 봇입니다." };
    if (!found.secret.url) return { state: "failed", error: "Webhook URL이 비어 있습니다." };

    const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", ...(found.secret.extraHeaders ?? {}) };
    if (found.secret.authHeader && found.secret.authToken) headers[found.secret.authHeader] = found.secret.authToken;
    else if (found.secret.authToken) headers.Authorization = found.secret.authToken.startsWith("Bearer ") ? found.secret.authToken : `Bearer ${found.secret.authToken}`;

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
    const found = this.store.getProfileSecret(profileIdOf(delivery.targetId));
    if (!found || !found.secret.url) return { state: "failed", error: "Webhook 봇 설정을 찾을 수 없습니다." };
    const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", ...(found.secret.extraHeaders ?? {}) };
    if (found.secret.authHeader && found.secret.authToken) headers[found.secret.authHeader] = found.secret.authToken;
    else if (found.secret.authToken) headers.Authorization = found.secret.authToken.startsWith("Bearer ") ? found.secret.authToken : `Bearer ${found.secret.authToken}`;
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
}
