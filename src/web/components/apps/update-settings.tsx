import { useEffect, useState } from "react";
import type { Offer } from "../../../release/offer";
import { EVERY_CHOICES } from "../../../update/schedule";
import type { UpdateView } from "../../../update/types";
import type { HealthData } from "../../lib/queries";
import { whileShown } from "../../lib/awake";
import { pageEnvironment } from "../../lib/environment";
import { cancelDevice, cancelWaiting, installDevice, setAutomatic, useDeviceInstall } from "../../lib/device-install";
import { checkNow, installBlocked, installUpdate, setEvery, startUpdates, UPDATE_ANCHOR, useUpdate } from "../../lib/update";
import { cancelInstall, recallFailure, useScreenInstall } from "../../lib/web-install";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { OptionSelect } from "../ui/select";

const megabytes = (bytes: number) => `${bytes < 10 * 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) : Math.round(bytes / 1024 / 1024)}MB`;
const when = (iso: string) => new Date(iso).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
const span = (minutes: number) => (minutes % 60 ? `${minutes}분` : `${minutes / 60}시간`);
const EVERY_OPTIONS = EVERY_CHOICES.map((minutes) => ({ value: String(minutes), label: span(minutes) }));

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
  : view.installed.app ? "Relay 앱과 이 PC의 서버가 잠깐 다시 시작되고, 봇이 하던 작업은 끊기지 않고 이어집니다." : "이 PC의 Relay 서버가 잠깐 다시 시작됩니다.");

/** 「업데이트」 단추와 진행. 하던 일이 있으면 까닭을 보이고 단추만 잠근다. 일이 끝나도 스스로 설치하지 않는다. */
function Install({ offer }: { offer: Offer }) {
  const { phase, done, total, ...last } = useScreenInstall(), problem = last.release === offer.release ? last.problem : null;
  const [busy, setBusy] = useState(installBlocked);
  useEffect(() => { void recallFailure(offer.release); }, [offer.release]);
  useEffect(() => whileShown(() => setBusy(installBlocked()), 1000), []);
  if (phase) return <div className="update-action" data-phase={phase}>
    <div className="update-progress">
      <span id="update-step" role="status">{phase === "check" ? "업데이트해도 되는지 확인하는 중입니다…" : phase === "switch" ? "새 화면으로 바꾸는 중입니다…" : "새 화면을 받는 중입니다"}</span>
      {phase === "download" && total > 0 && <span className="update-bytes">{megabytes(done)} / {megabytes(total)}</span>}
      <div className="update-bar" role="progressbar" aria-label="내려받기" aria-valuemin={0} aria-valuemax={100} {...(total > 0 ? { "aria-valuenow": Math.round(done / total * 100) } : {})}>
        <i style={{ transform: `scaleX(${phase === "switch" ? 1 : total > 0 ? done / total : 0})` }} /></div>
    </div>
    <Button id="update-cancel" size="sm" variant="outline" disabled={phase === "switch"} onClick={cancelInstall}>취소</Button>
  </div>;
  return <div className="update-action">
    <p id="update-why" className={problem && !busy ? "settings-alert" : undefined} role="status">{busy ? `${busy}. 끝나면 업데이트할 수 있습니다.` : problem ?? "누르기 전까지는 지금 화면을 그대로 씁니다."}</p>
    <Button id="update-install" size="sm" disabled={busy !== null} onClick={() => void installUpdate(offer.release)}>{problem ? "다시 시도" : "업데이트"}</Button>
  </div>;
}

/** 설정의 버전 항목. 지금 버전과 공개된 새 버전을 보인다. 확인만으로는 아무것도 설치하지 않는다. */
function TrialInfo({ health }: { health?: HealthData }) {
  if (pageEnvironment !== "staging") return null;
  const stage = health?.stage;
  const shared = document.querySelector<HTMLMetaElement>('meta[name="relay-candidate"]')?.content;
  return <div className="settings-note" id="stage-info" style={{ overflowWrap: "anywhere" }}>
    <strong>시험 후보</strong> {stage?.candidate ?? shared ?? health?.build ?? "확인 중"}
    <div>시험 자료 · {stage ? stage.takenAt ? when(stage.takenAt) + " 기준" + (Date.now() - Date.parse(stage.takenAt) > 86400000 ? " (24시간 경과)" : "") : "빈 자료로 시작" : "공유 시험 서버"} {stage?.generation}</div>
    <div>검증 · {stage?.checks.length ? stage.checks.map(c => c.name + (c.passed ? " 통과" : " 실패") + (c.against ? " (" + c.against + ")" : "")).join(" · ") : shared ? "후보 빌드 및 화면 무결성 확인" : "기록 없음"}</div>
  </div>;
}

export function UpdateSettings({ health }: { health?: HealthData }) {
  const view = useUpdate((state) => state.view);
  const [asking, setAsking] = useState(false), [everyLost, setEveryLost] = useState(false);
  const { automatic, paused, queued, installing, cancelling, percent, failure, waiting, preferenceError } = useDeviceInstall();
  const offer = view?.offer ?? null, busy = asking || view?.checking === true;
  const device = pageEnvironment === "production" && view?.scope === "device" && view.installed.app && window.relayInstallUpdate;
  const pending = offer && queued === offer.release;
  const problem = failure && failure.release === offer?.release ? failure.message : null;
  startUpdates();
  async function check() { setAsking(true); try { await checkNow(); } finally { setAsking(false); } }
  async function install() {
    if (!offer || !view || busy || installing) return;
    if (view.installed.app !== view.installed.cli) {
      await check();
      const latest = useUpdate.getState().view;
      if (latest?.offer?.release !== offer.release || latest.offer.blocked || latest.problem) return;
    }
    await installDevice(offer.release, false, checkNow);
  }
  return <section className="settings-group" id={UPDATE_ANCHOR} tabIndex={-1} aria-label="버전과 업데이트">
    <h3>버전과 업데이트{offer && <span className="update-dot" aria-hidden="true" />}</h3>
    <div className="settings-row"><span>버전</span><span id="update-current">{current(view, health)}</span>
      {offer && <Badge id="update-new">새 버전 {offer.version}</Badge>}</div>
    <TrialInfo health={health} />
    {view && view.scope !== "off" && <div className="settings-row"><span>상태</span>
      <span id="update-state" role="status">{installing ? cancelling ? "취소하는 중입니다…" : percent === 100 ? "설치 파일을 확인하는 중입니다…" : `설치 파일 다운로드 ${percent}%` : busy ? "확인하는 중입니다…"
        : pending ? "업데이트 대기 중" : offer ? `${offer.kind === "hotfix" ? "긴급 수정 버전이" : "새 버전이"} 나왔습니다`
        : view.problem ? "버전을 확인할 수 없습니다" : view.checkedAt ? "최신 버전입니다" : "아직 확인하지 않았습니다"}</span>
      {installing && window.relayCancelUpdate && <Button id="update-cancel" size="sm" variant="outline" disabled={cancelling} onClick={() => void cancelDevice()}>취소</Button>}
      {device && pending
        ? <Button id="update-stop-waiting" size="sm" variant="outline" onClick={() => cancelWaiting(offer.release)}>대기 취소</Button>
        : device && offer && !offer.blocked
        ? <Button id="update-install" size="sm" disabled={busy || installing} onClick={() => void install()}>{installing ? "준비 중…" : problem ? "다시 시도" : "업데이트"}</Button>
        : <Button id="update-check" size="sm" variant="outline" disabled={busy} onClick={() => void check()}>{view.problem ? "다시 확인" : "지금 확인"}</Button>}</div>}
    {view && view.scope !== "off" && view.every && <div className="settings-row"><span>자동 확인 간격</span>
      <OptionSelect id="update-every" label="자동 확인 간격" value={String(view.every)} options={EVERY_OPTIONS} onChange={(value) => void setEvery(Number(value)).then((saved) => setEveryLost(!saved))} /></div>}
    {everyLost && <p role="alert" className="settings-note settings-alert">자동 확인 간격을 저장하지 못했습니다. 다시 골라 주세요.</p>}
    {device && <>
      <div className="settings-row settings-toggle">
        <label htmlFor="update-auto">이 PC에서 자동 업데이트</label>
        <label className="planner-switch"><input type="checkbox" role="switch" id="update-auto" aria-describedby="update-auto-note"
          checked={automatic} disabled={installing} onChange={(event) => setAutomatic(event.target.checked)} /><span aria-hidden="true" /></label>
      </div>
      <p className="settings-note" id="update-auto-note" role="status">{preferenceError ? "자동 업데이트 설정을 저장하지 못했습니다."
        : pending ? waiting ?? "작업이 끝나면 이 버전을 설치하고 Relay를 다시 시작합니다."
        : automatic && offer && !installing && paused === offer.release ? "이번 버전의 자동 설치를 멈췄습니다. 업데이트 버튼으로 다시 시도할 수 있습니다."
        : automatic && offer && !installing && !offer.blocked && waiting ? waiting
        : "이 설정을 켜면 봇이 작업을 마치고 저장과 전송이 끝나면 Relay를 자동으로 업데이트하고 다시 시작합니다."}</p>
    </>}
    {offer && view && <div className="update-detail">
      {offer.reason && <p className="update-reason">{offer.reason}</p>}
      <ul>{offer.notes.map((note) => <li key={note}>{note}</li>)}</ul>
      <p className="settings-note">{offer.from} → {offer.version} · 내려받기 {megabytes(offer.size)}. {scope(view)}</p>
      {offer.blocked ? <p className="settings-note settings-alert">{offer.blocked}</p>
        : view.scope === "web" ? <Install offer={offer} />
        : device ? problem && <p role="alert" className="settings-note settings-alert">{problem}</p>
        : <p className="settings-note">{view.installed.app ? "Windows용 Relay 앱의 설정에서 업데이트하세요." : "CLI는 공개 설치 파일로 업데이트하세요."}</p>}
    </div>}
    {view && (view.scope === "off" ? <p className="settings-note">{view.problem}</p>
      : view.problem && !busy ? <p className="settings-note">{view.problem}{view.checkedAt ? ` 마지막으로 확인한 때: ${when(view.checkedAt)}` : ""}</p>
      : !offer && view.checkedAt ? <p className="settings-note">{when(view.checkedAt)}에 확인했습니다. 켜져 있는 동안 {span(view.every ?? 30)}마다 다시 봅니다.{device && automatic ? "" : " 새 버전이 나와도 스스로 설치하지 않습니다."}</p> : null)}
  </section>;
}
