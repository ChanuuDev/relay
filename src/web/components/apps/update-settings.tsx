import { useState } from "react";
import type { UpdateView } from "../../../update/types";
import type { HealthData } from "../../lib/queries";
import { checkNow, startUpdates, UPDATE_ANCHOR, useUpdate } from "../../lib/update";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const megabytes = (bytes: number) => `${bytes < 10 * 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) : Math.round(bytes / 1024 / 1024)}MB`;
const when = (iso: string) => new Date(iso).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 지금 이 기기에서 쓰는 버전. 앱과 CLI는 따로 바뀔 수 있어 다르면 둘 다 보인다. 답하는 서버의 버전으로 대신하지 않는다. */
function current(view: UpdateView | null, health: HealthData | undefined) {
  if (view?.scope === "web") return view.installed.web ? `RELAY v${view.installed.web}` : "RELAY · 공개 목록에 없는 화면";
  const { app = null, cli = null } = view?.installed ?? {};
  if (app && cli && app !== cli) return `앱 v${app} · CLI v${cli}`;
  const version = app ?? cli ?? health?.appVersion;
  return version ? `RELAY v${version}` : "RELAY —";
}
/** 무엇이 다시 시작되나 */
const scope = (view: UpdateView) => (view.scope === "web" ? "이 브라우저의 Relay 화면만 새로 엽니다. PC와 다른 기기는 그대로입니다."
  : view.installed.app ? "Relay 앱과 이 PC의 서버가 잠깐 다시 시작됩니다. 열려 있던 창은 다시 열립니다." : "이 PC의 Relay 서버가 잠깐 다시 시작됩니다.");

/** 설정의 버전 항목. 지금 버전과 공개된 새 버전을 보인다. 확인만으로는 아무것도 설치하지 않는다. */
export function UpdateSettings({ health }: { health?: HealthData }) {
  const view = useUpdate((state) => state.view);
  const [asking, setAsking] = useState(false);
  const offer = view?.offer ?? null, busy = asking || view?.checking === true;
  startUpdates();
  async function check() { setAsking(true); try { await checkNow(); } finally { setAsking(false); } }
  return <section className="settings-group" id={UPDATE_ANCHOR} tabIndex={-1} aria-label="버전과 업데이트">
    <h3>버전과 업데이트{offer && <span className="update-dot" aria-hidden="true" />}</h3>
    <div className="settings-row"><span>버전</span><span id="update-current">{current(view, health)}</span>
      {offer && <Badge id="update-new">새 버전 {offer.version}</Badge>}</div>
    {view && view.scope !== "off" && <div className="settings-row"><span>상태</span>
      <span id="update-state" role="status">{busy ? "확인하는 중입니다…"
        : offer ? `${offer.kind === "hotfix" ? "긴급 수정 버전이" : "새 버전이"} 나왔습니다`
        : view.problem ? "버전을 확인할 수 없습니다" : view.checkedAt ? "최신 버전입니다" : "아직 확인하지 않았습니다"}</span>
      <Button id="update-check" size="sm" variant="outline" disabled={busy} onClick={() => void check()}>{view.problem ? "다시 확인" : "지금 확인"}</Button></div>}
    {offer && view && <div className="update-detail">
      {offer.reason && <p className="update-reason">{offer.reason}</p>}
      <ul>{offer.notes.map((note) => <li key={note}>{note}</li>)}</ul>
      <p className="settings-note">{offer.from} → {offer.version} · 내려받기 {megabytes(offer.size)}. {scope(view)}</p>
      {offer.blocked && <p className="settings-note settings-alert">{offer.blocked}</p>}
    </div>}
    {view && (view.scope === "off" ? <p className="settings-note">{view.problem}</p>
      : view.problem && !busy ? <p className="settings-note">{view.problem}{view.checkedAt ? ` 마지막으로 확인한 때: ${when(view.checkedAt)}` : ""}</p>
      : !offer && view.checkedAt ? <p className="settings-note">{when(view.checkedAt)}에 확인했습니다. 켜져 있는 동안 30분마다 다시 봅니다. 새 버전은 이 화면에서 누를 때만 설치합니다.</p> : null)}
  </section>;
}
