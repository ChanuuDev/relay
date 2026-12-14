import { useEffect, useState } from "react";
import { dismissReceipt, receiptChanged, receipts, verifyReceipts, type Receipt } from "../../lib/write-receipts";
import { Button } from "../ui/button";

const labels = { notes: "메모", tasks: "업무", events: "일정", blueprints: "블루프린트", calculator: "계산 기록" };
const states = {
  sending: "응답 미확인",
  accepted: "서버 대조 필요",
  rejected: "저장 거절",
  retry: "재시도 대기",
  unknown: "응답 유실",
};

export function WriteReview() {
  const [records, setRecords] = useState<Receipt[]>([]);
  const [broken, setBroken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      try {
        const all = receipts();
        const now = Date.now();
        let next = Infinity;
        setRecords(
          all.filter((item) => {
            const delay = item.state === "sending" ? 60_000 : item.state === "accepted" ? 2_000 : 0;
            const remaining = item.at + delay - now;
            if (!delay || remaining <= 0) return true;
            next = Math.min(next, remaining);
            return false;
          }),
        );
        if (Number.isFinite(next)) timer = setTimeout(refresh, next);
        setBroken(false);
      } catch {
        setBroken(true);
      }
    };
    const changed = (event: StorageEvent) => {
      if (!event.key || event.key.startsWith("relay-write-pending-v1:")) refresh();
    };
    refresh();
    window.addEventListener(receiptChanged, refresh);
    window.addEventListener("storage", changed);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(receiptChanged, refresh);
      window.removeEventListener("storage", changed);
    };
  }, []);
  if (broken)
    return (
      <p className="settings-note" role="alert">
        저장 기록을 읽을 수 없습니다. 원본을 보존하고 앱 전환을 보류했습니다.
      </p>
    );
  if (!records.length) return null;
  async function check() {
    setBusy(true);
    setMessage("");
    try {
      const results = await Promise.allSettled(
        [...new Set(records.map((item) => item.kind))].map((kind) => verifyReceipts(kind, true)),
      );
      if (results.some((result) => result.status === "rejected")) throw Error("read");
      setMessage("서버와 일치하는 기록만 정리했습니다.");
    } catch {
      setMessage("일부 자료를 확인하지 못했습니다. 연결 상태를 확인하세요.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <div className="settings-row">
        <strong>저장 확인 필요 {records.length}건</strong>
        <Button variant="outline" size="sm" disabled={busy} onClick={check}>
          {busy ? "확인 중…" : "서버와 대조"}
        </Button>
      </div>
      <p className="settings-note">
        확인이 끝날 때까지 앱 전환을 보류합니다. 기록을 지우기 전에 필요한 내용을 복사하세요. 기록 삭제는 서버에 영향을
        주지 않습니다.
      </p>
      {message && (
        <p className="settings-note" role="status">
          {message}
        </p>
      )}
      {records.map((item) => (
        <details key={item.key + ":" + item.sequence}>
          <summary>
            {labels[item.kind]} · {states[item.state]} {item.status} · {new Date(item.at).toLocaleString()}
          </summary>
          <textarea className="w-full" readOnly rows={5} aria-label="저장 요청 원본" value={item.body} />
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (window.confirm("이 기록의 원본을 확인하셨나요? 이 PC의 확인 기록만 삭제합니다."))
                dismissReceipt(item);
            }}
          >
            확인 기록 삭제
          </Button>
        </details>
      ))}
    </div>
  );
}
