import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "../ui/button";
import { Collapsible, CollapsibleContent } from "../ui/collapsible";

async function readLicenses({ signal }: { signal: AbortSignal }): Promise<string> {
  const response = await fetch("/licenses.txt", { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.text();
}

/** 소스째 넣은 오픈소스의 이름과 라이선스. Windows 앱과 설치한 휴대폰 앱에는 새 창이 없어 설정 안에서 펼친다. */
export function LicenseSettings() {
  const [open, setOpen] = useState(false);
  const { data, error, refetch } = useQuery({ queryKey: ["licenses"], queryFn: readLicenses, enabled: open, retry: false, networkMode: "always", staleTime: Infinity, refetchOnWindowFocus: false });
  return <Collapsible asChild open={open}><section className="settings-group" id="license-settings" aria-label="오픈소스 라이선스">
    <h3>오픈소스 라이선스</h3>
    <div className="settings-row"><span>함께 넣은 코드</span>
      <Button size="sm" variant="outline" aria-expanded={open} aria-controls="license-text" onClick={() => setOpen(!open)}>{open ? "라이선스 접기" : "라이선스 보기"}</Button></div>
    <p className="settings-note">Git 앱에 ide-diff, GitNut by Flying Art, CodeMirror, Lucide의 코드가 들어 있습니다.</p>
    <CollapsibleContent id="license-text">{error
      ? <div className="settings-row"><span role="alert">읽지 못했습니다</span><Button size="sm" variant="outline" onClick={() => void refetch()}>다시 시도</Button></div>
      : <pre className="settings-licenses" tabIndex={0} aria-label="라이선스 전문" aria-busy={data === undefined}>{data ?? "불러오는 중입니다…"}</pre>}</CollapsibleContent>
  </section></Collapsible>;
}
