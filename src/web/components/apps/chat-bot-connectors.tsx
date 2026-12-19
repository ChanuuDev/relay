import { useEffect, useState } from "react";
import { AlertTriangle, Check, Plug } from "lucide-react";
import { CONNECTOR_ACTION_HINTS, CONNECTOR_SERVICE_LABELS, connectorActionLabel, type ConnectorAccount, type ConnectorAction, type NativeBotView } from "@relay/core";
import { Button } from "../ui/button";
import { openApp } from "../../lib/app-intent";
import { useConnectors } from "../../lib/connectors";
import { errorText } from "../../lib/native-bots";
import { SERVICE_ICONS } from "./connector-settings";

/** 봇 설정의 「계정」 탭: 연결한 외부 서비스 계정 가운데 이 봇에 줄 것과, 계정마다 허용할 일을 고른다. 고르면 바로 저장하고 다음 차례부터 쓰인다. */
export function ConnectorsPanel({ bot }: { bot: NativeBotView }) {
  const data = useConnectors((state) => state.data);
  const supported = useConnectors((state) => state.supported);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { void useConnectors.getState().load().catch((error) => setProblem(errorText(error))); }, [bot.id]);

  const accounts = data?.accounts ?? [];
  const grants = data?.grants[bot.id] ?? [];
  const allowed = (account: ConnectorAccount) => grants.find((grant) => grant.accountId === account.id)?.actions ?? [];
  const given = accounts.filter((account) => allowed(account).length > 0).length;
  // 같은 서비스에서 같은 일을 허용한 계정이 둘 이상이면 봇은 어느 계정인지 사용자에게 확인한다.
  const several = (["gmail", "google-drive"] as const).some((service) => accounts.filter((account) => account.service === service && allowed(account).length > 0).length > 1);

  async function flip(account: ConnectorAccount, action: ConnectorAction) {
    if (busy) return;
    setBusy(true); setProblem(null);
    const now = allowed(account), next = now.includes(action) ? now.filter((item) => item !== action) : [...now, action];
    try { await useConnectors.getState().grant(bot.id, [...grants.filter((grant) => grant.accountId !== account.id), ...(next.length ? [{ accountId: account.id, actions: next }] : [])]); }
    catch (error) { setProblem(errorText(error)); }
    finally { setBusy(false); }
  }

  return <div className="botset-body" id="botset-panel-connectors" role="tabpanel" aria-labelledby="botset-tab-connectors">
    <div className="botset-scroll">
      <section className="botset-card botset-places botset-connectors" aria-labelledby="botset-connectors-label">
        <div className="botset-section-head"><h3 id="botset-connectors-label">이 봇이 쓰는 계정{accounts.length > 0 ? ` ${given}/${accounts.length}` : ""}</h3></div>
        {supported === false ? <p className="botset-line-empty">이 PC의 Relay가 연결 계정을 지원하지 않습니다. Relay를 새로 설치해 주세요.</p>
          : !data ? <p className="botset-line-empty">불러오는 중…</p>
          : accounts.length > 0 ? <ul className="botset-line-list" aria-label="연결 계정">
            {accounts.map((account) => {
              const Icon = SERVICE_ICONS[account.service], on = allowed(account), expired = account.state === "expired";
              return <li key={account.id} className="botset-place botset-connector" data-account={account.id} data-placed={on.length > 0 || undefined}>
                <Icon aria-hidden="true" />
                <span className="botset-place-text">
                  <strong>{account.label}</strong>
                  <small>{expired ? <span className="botset-connector-expired"><AlertTriangle aria-hidden="true" />동의가 끊겼습니다. 설정에서 다시 연결해 주세요</span> : [CONNECTOR_SERVICE_LABELS[account.service], account.label === account.address ? null : account.address].filter(Boolean).join(" · ")}</small>
                </span>
                <span className="botset-actions" role="group" aria-label={`${account.label}에서 허용할 일`}>
                  {account.actions.map((action) => {
                    const checked = on.includes(action), name = connectorActionLabel(account.service, action);
                    return <label key={action} className="botset-action" data-on={checked || undefined} data-disabled={busy || undefined} data-tooltip={CONNECTOR_ACTION_HINTS[account.service][action]}>
                      <input type="checkbox" checked={checked} disabled={busy} aria-label={`${account.label} ${name} 허용`} onChange={() => void flip(account, action)} />
                      {checked && <Check aria-hidden="true" />}{name}
                    </label>;
                  })}
                </span>
              </li>;
            })}
          </ul> : <div className="botset-skills-empty">
            <span><Plug aria-hidden="true" /></span>
            <strong>연결한 계정이 없습니다</strong>
            <p>Gmail·Google Drive 같은 내 계정을 Relay에 연결하면, 여기에서 이 봇에 줄 계정과 허용할 일을 고를 수 있습니다. 같은 서비스의 계정을 여러 개 연결해 봇마다 다르게 줄 수 있습니다.</p>
          </div>}
        <p className="botset-places-note">
          켠 일만 이 봇이 그 계정에서 할 수 있습니다. 봇은 <code>relay connector</code>로 Relay를 거쳐 계정을 쓰고 토큰은 보지 못하며, 봇 스스로 이 범위를 넓힐 수 없습니다. 다음 차례부터 적용됩니다.
          {several && " 같은 일을 허용한 계정이 여럿이면 봇은 사용자가 밝힌 계정을 쓰고, 밝히지 않았으면 어느 계정인지 먼저 묻습니다."}
        </p>
        {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
      </section>
    </div>
    <div className="botset-foot">
      <span className="planner-dialog-spacer" />
      <Button type="button" variant="outline" size="sm" onClick={() => openApp("settings", { anchor: "connector-settings" })}><Plug aria-hidden="true" />연결 계정 관리</Button>
    </div>
  </div>;
}
