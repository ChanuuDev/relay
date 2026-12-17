import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_PROVIDERS } from "@relay/core";
import { openApp } from "../../lib/app-intent";
import { percent, rateUsage, usageRows, useNativeBots, type NativeBotView } from "../../lib/native-bots";
import { providerIcon } from "../../lib/planner";

export function BotAgentSummary({ bot, pick }: { bot: NativeBotView; pick(tab: "skills" | "schedules"): void }) {
  const { engine, id } = bot;
  const cli = useNativeBots((state) => state.engines?.find((item) => item.engine === engine));
  const usage = useNativeBots((state) => state.usage[engine]);
  const failed = useNativeBots((state) => state.usageErrors?.[engine]);
  const source = useNativeBots((state) => state.apiKeySource);
  const rate = useNativeBots((state) => state.rate);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const api = useNativeBots.getState();
    if (engine !== "grok") void api.loadUsage(engine);
    void api.schedules(id).then((items) => { if (alive) setCount(items.length); }, () => {});
    return () => { alive = false; };
  }, [engine, id]);
  const rows = usage?.windows.length ? usageRows(usage) : engine === "claude" ? rateUsage(rate).windows : [];
  const login = engine === "claude" && source ? source === "none" ? "구독" : "API 키" : null;
  return <aside className="bots-info">
    <section className="botset-card">
      <div className="bots-home-title"><h3>에이전트 사용량</h3>
        <button type="button" onClick={() => void openApp("settings", { anchor: "agent-accounts" })}>계정 관리</button></div>
      <div className="bots-home-agent">
        <img className="chat-mark" src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[engine])} alt="" width={28} height={28} />
        <span className="bots-home-text"><strong>{NATIVE_BOT_ENGINE_LABELS[engine]}</strong>
          <small>{[cli?.version, login, usage?.plan, usage?.accountLabel].filter(Boolean).join(" · ")}</small></span>
      </div>
      <p className="bots-home-none">같은 계정을 쓰는 봇이 한도를 공유합니다.</p>
      {failed && <button type="button" className="bots-action" onClick={() => void useNativeBots.getState().loadUsage(engine, { fresh: true })}>사용량 다시 시도</button>}
      {!rows.length && !failed && <p className="bots-home-none">{!usage && engine !== "grok" ? "조회 중…" : "— " + (usage?.reason || "사용량 미제공")}</p>}
      {rows.map((row) => {
        const label = ["group" in row && row.group, row.label].filter(Boolean).join(" · ");
        return <div key={label} className="botset-usage-row" data-tone={row.ratio >= .9 ? "high" : row.ratio >= .7 ? "warm" : undefined}>
          <span className="botset-usage-label">{label}</span>
          <span className="botset-usage-bar" role="meter" aria-label={label} aria-valuenow={Math.round(row.ratio * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: percent(row.ratio) ?? undefined }} /></span>
          <b>{percent(row.ratio)}</b>
          <small>{row.resetsAt && row.resetsAt + " 초기화"}</small>
        </div>;
      })}
    </section>
    <section className="botset-card">
      <h3>연결된 항목</h3>
      <button type="button" className="bots-home-row" onClick={() => pick("skills")}>스킬<span>{bot.skills?.length ?? "—"}<ChevronRight aria-hidden="true" /></span></button>
      <button type="button" className="bots-home-row" onClick={() => pick("schedules")}>예약<span>{count ?? "—"}<ChevronRight aria-hidden="true" /></span></button>
    </section>
  </aside>;
}
