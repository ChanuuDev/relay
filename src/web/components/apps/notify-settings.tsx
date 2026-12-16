import { useEffect } from "react";
import { Button } from "../ui/button";
import { openApp } from "../../lib/app-intent";
import { useTaskNotify } from "../../lib/task-notify";
import type { NotifyPrefs } from "@relay/core";

const KINDS: { key: keyof NotifyPrefs; id: string; label: string }[] = [
  { key: "onStart", id: "notify-start", label: "예약 실행 시작" },
  { key: "onDone", id: "notify-done", label: "작업 완료" },
  { key: "onFail", id: "notify-fail", label: "중단·실패·확인 필요" },
];

/** 설정 → 알림. 이 기기에서 작업 상태 알림을 받을지와, 받는 종류를 정한다. 기기마다 따로 켠다. */
export function NotifySettings() {
  const way = useTaskNotify((state) => state.way), reason = useTaskNotify((state) => state.reason);
  const loaded = useTaskNotify((state) => state.loaded), busy = useTaskNotify((state) => state.busy);
  const endpoint = useTaskNotify((state) => state.endpoint), error = useTaskNotify((state) => state.error);
  const refresh = useTaskNotify((state) => state.refresh), enable = useTaskNotify((state) => state.enable);
  const disable = useTaskNotify((state) => state.disable), setPrefs = useTaskNotify((state) => state.setPrefs);
  useEffect(() => { void refresh(); }, [refresh]);
  const on = endpoint !== null, locked = way === "none" || !loaded || busy;
  const row = (id: string, label: string, checked: boolean, disabled: boolean, change: (on: boolean) => void) => <div className="settings-row settings-toggle">
    <label htmlFor={id}>{label}</label>
    <label className="planner-switch"><input type="checkbox" role="switch" id={id} checked={checked} disabled={disabled} onChange={(event) => change(event.target.checked)} /><span aria-hidden="true" /></label>
  </div>;
  return <section className="settings-group" id="notify-settings" tabIndex={-1}>
    <h3>알림</h3>
    {row("notify-on", "이 기기에서 작업 알림 받기", on, locked, (next) => void (next ? enable() : disable()))}
    {on && <>
      {KINDS.map((kind) => row(kind.id, kind.label, endpoint.prefs[kind.key], busy, (next) => void setPrefs({ [kind.key]: next })))}
      {row("notify-title", "작업명 표시", endpoint.prefs.showTitle, busy, (showTitle) => void setPrefs({ showTitle }))}
    </>}
    <p className="settings-note">{on
      ? "예약한 일이 실제로 시작됐을 때와 맡긴 일이 끝났을 때 이 기기에 알립니다. 잠금 화면에는 상태와 시각만 보이고, 「작업명 표시」를 켜면 짧은 제목이 함께 보입니다. 대화 내용과 오류 전문은 알림에 담지 않습니다."
      : way === "none" ? reason
      : way === "desktop" ? "Windows 앱이 떠 있는 동안 예약 실행의 시작과 맡긴 일의 결과를 Windows 알림으로 알립니다. 기기마다 따로 켭니다."
      : "예약 실행의 시작과 맡긴 일의 결과를 이 기기에 알립니다. 켜면 기기가 알림 권한을 묻습니다. 기기마다 따로 켭니다."}</p>
    {way !== "none" && reason && <p className="settings-note">{reason}</p>}
    {error && <p className="settings-note settings-alert" role="alert">{error}</p>}
    {(way === "none" || reason !== null) && <div className="settings-row"><span>실행 기록</span><Button id="notify-history" size="sm" variant="outline" onClick={() => void openApp("chat")}>채팅에서 보기</Button></div>}
  </section>;
}
