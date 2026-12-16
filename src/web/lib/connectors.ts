import { create } from "zustand";
import type { ConnectorAccount, ConnectorConnectResponse, ConnectorGrant, ConnectorGrantsResponse, ConnectorService, ConnectorsResponse } from "@relay/core";
import { isMissing, request } from "./native-bots";

/* 연결 계정(외부 서비스 계정)의 화면 상태. 계정 목록과 봇마다 준 계정·허용 행동을 `/api/v1/bots/native/connectors*`에서 읽고 쓴다.
   토큰과 클라이언트 비밀은 화면에 오지 않는다. */

const API = "/api/v1/bots/native";

interface ConnectorsState {
  /** 아직 읽지 않았으면 null. */
  data: ConnectorsResponse | null;
  /** 연결 계정을 모르는 옛 Relay를 쓰는 PC면 false. */
  supported: boolean | null;
  load(): Promise<void>;
  saveApp(clientId: string, clientSecret: string): Promise<void>;
  clearApp(): Promise<void>;
  /** 연결을 시작하고 동의 화면의 주소를 돌려준다. account를 주면 그 계정의 동의를 다시 받는다. */
  connect(input: { service: ConnectorService; label?: string; account?: string }): Promise<string>;
  rename(account: string, label: string): Promise<void>;
  remove(account: string): Promise<void>;
  /** 봇에 줄 계정과 허용 행동을 통째로 바꾼다. */
  grant(botId: string, grants: ConnectorGrant[]): Promise<void>;
}

export const useConnectors = create<ConnectorsState>((set, get) => ({
  data: null,
  supported: null,
  async load() {
    try { set({ data: await request<ConnectorsResponse>(`${API}/connectors`), supported: true }); }
    catch (error) { if (isMissing(error)) { set({ supported: false }); return; } throw error; }
  },
  async saveApp(clientId, clientSecret) { set({ data: await request<ConnectorsResponse>(`${API}/connectors/app`, { provider: "google", clientId, clientSecret }) }); },
  async clearApp() { set({ data: await request<ConnectorsResponse>(`${API}/connectors/app/delete`, { provider: "google" }) }); },
  async connect(input) { return (await request<ConnectorConnectResponse>(`${API}/connectors/connect`, input)).url; },
  async rename(account, label) { set({ data: await request<ConnectorsResponse>(`${API}/connectors/rename`, { account, label }) }); },
  async remove(account) { set({ data: await request<ConnectorsResponse>(`${API}/connectors/delete`, { account }) }); },
  async grant(botId, grants) {
    // 고른 것을 먼저 보이고 저장한다. 저장하지 못하면 PC에 있는 것으로 되돌린다.
    const put = (list: ConnectorGrant[], accounts?: ConnectorAccount[]) => {
      const data = get().data;
      if (!data) return;
      const next = { ...data.grants };
      if (list.length) next[botId] = list; else delete next[botId];
      set({ data: { ...data, ...(accounts ? { accounts } : {}), grants: next } });
    };
    put(grants);
    try {
      const saved = await request<ConnectorGrantsResponse>(`${API}/${botId}/connectors`, { grants });
      if (get().data) put(saved.grants, saved.accounts); else await get().load();
    } catch (error) { await get().load().catch(() => undefined); throw error; }
  },
}));

/** 그 계정을 받은 봇의 수. */
export const grantedBots = (data: ConnectorsResponse, account: ConnectorAccount) => Object.values(data.grants).filter((grants) => grants.some((grant) => grant.accountId === account.id)).length;
