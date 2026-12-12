import type { BotProfile } from "@relay/core";
import type { StoredBotProfileSecret } from "../blueprint/blueprint.store";
import type { Config } from "../config";
import { RelayError } from "../errors";
import { RemoteClient } from "../remote/client";
import type { WebhookProfileProvider } from "./webhook.adapter";

/**
 * 일반 자료를 이 PC의 PostgreSQL에 두는 설정의 Webhook 봇. 설정은 같은 PC의 데이터 서비스에 있고, 주소와 인증 값은 쓸 때마다 그 서비스에 묻는다(파일이나 화면에 남기지 않는다).
 * 중앙 서버의 Webhook 봇은 중앙 서버가 직접 보내므로 여기서 다루지 않는다.
 */
export class LocalServiceProfiles implements WebhookProfileProvider {
  /** 마지막으로 읽은 목록. 봇 목록 화면이 함께 보인다. */
  known: BotProfile[] = [];
  constructor(private readonly config: Config) {}

  async listProfiles(): Promise<BotProfile[]> {
    this.known = (await new RemoteClient(this.config).json<{ items: BotProfile[] }>("/api/v1/bots/profiles")).items;
    return this.known;
  }

  async getProfileSecret(id: string): Promise<{ profile: BotProfile; secret: StoredBotProfileSecret } | null> {
    try { return await new RemoteClient(this.config).json(`/api/v1/bots/profiles/${encodeURIComponent(id)}/secret`); } catch (error) {
      if (error instanceof RelayError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  }
}

/** 이 PC에서 보낼 Webhook 봇이 없는 설정. */
export const NO_PROFILES: WebhookProfileProvider = { listProfiles: () => [], getProfileSecret: () => null };
