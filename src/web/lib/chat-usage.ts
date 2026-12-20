import { useEffect, useState } from "react";
import type { AgentUsageResponse } from "@relay/core";
import { request, useNativeBots, type AgentUsage, type NativeBotEngine, type NativeBotView } from "./native-bots";

const USAGE_POLL_MS = 3 * 60_000;

/** 원격 사용량은 현재 봇과 엔진에서만 쓴다. 이 PC의 계정 캐시를 읽거나 덮어쓰지 않는다. */
export function useChatUsage(bot: NativeBotView | undefined, engine: NativeBotEngine | null, working?: boolean) {
  const owner = bot?.peer?.id;
  const botId = owner ? bot?.id : undefined;
  const local = useNativeBots(state => !owner && engine ? state.usage[engine] : undefined);
  const [remote, setRemote] = useState<{ key: string; usage: AgentUsage }>();
  const [reload, setReload] = useState(0);
  const key = owner && botId && engine ? new URLSearchParams({ engine, botId, owner }).toString() : null;

  useEffect(() => {
    if (!engine || engine === "grok") return;
    let seq = 0;
    const load = async () => {
      if (document.hidden) return;
      if (!key) return useNativeBots.getState().loadUsage(engine);
      const current = ++seq;
      try {
        const { usage } = await request<AgentUsageResponse>("/api/v1/bots/native/usage?" + key, undefined, true);
        if (current === seq) setRemote(usage.engine === engine ? { key, usage } : undefined);
      } catch {
        if (current === seq) setRemote(undefined);
      }
    };
    void load();
    // 목록은 열릴 때, 입력창은 답변 시작·완료와 화면 복귀 때도 갱신한다.
    const timer = working === undefined ? undefined : window.setInterval(load, USAGE_POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      seq++;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [key, engine, working, reload]);

  return { usage: owner ? (remote?.key === key ? remote.usage : undefined) : local, refresh: () => setReload(n => n + 1) };
}
