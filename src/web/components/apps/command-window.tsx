import { Button } from "../ui/button";
import { NativeSelect, NativeSelectOption } from "../ui/native-select";
import { Window } from "../desktop/window";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { useUI } from "../../lib/store";
import { resumeCommand } from "../../lib/resume-command";
import { sessionCommand, sessionContext } from "../../lib/session-context";
import type { DetailData, HealthData, QueryResult } from "../../lib/queries";
import { CommandPanels } from "../../mobile/screens/small-apps";
import { MobileOnly } from "../../mobile/slots";

/** 선택한 세션의 조회 명령과 다음 대화에 붙여넣을 한 줄, 원본 도구의 재개 명령을 터미널 화면처럼 보여 준다. */
export function CommandWindow({ detail, health, copy }: {
  detail: QueryResult<DetailData>; health?: HealthData; copy: (value: string) => void;
}) {
  const shell = useUI((state) => state.shell);
  const setShell = useUI((state) => state.setShell);
  const session = detail.data?.session;
  const command = session ? sessionCommand(session, health?.dataDirectory, shell) : null;
  const context = session ? sessionContext(session, { shell, storeDirectory: health?.dataDirectory }) : null;
  const resume = session ? resumeCommand(session, shell) : null;
  const prompt = <span className="term-prompt">relay@local ~ %</span>;
  return <Window id="command" bodyClassName="terminal-body" header={
    <WindowTitleBar id="command" compact={<div className="shell-picker">
      <label htmlFor="command-shell-kind">셸 종류</label>
      <NativeSelect id="command-shell-kind" size="sm" value={shell} onChange={(event) => setShell(event.target.value as typeof shell)}>
        <NativeSelectOption value="powershell">PowerShell</NativeSelectOption><NativeSelectOption value="bash">Bash</NativeSelectOption>
      </NativeSelect></div>} />}>
    <MobileOnly><CommandPanels session={session} rows={[
      ...(command ? [{ id: "show", title: "조회 명령 복사", onClick: () => copy(command) }] : []),
      ...(context ? [{ id: "context", title: "세션 컨텍스트 복사", note: "다음 대화에 붙여넣을 이어받기 안내", onClick: () => copy(context) }] : []),
      ...(resume ? [{ id: "resume", title: "원본 세션 재개 명령 복사", onClick: () => copy(resume) }] : []),
    ]} /></MobileOnly>
    <div className="term-line">{prompt}<span>relay --version</span></div>
    <div className="term-line term-output">{health?.appVersion ?? "—"}</div>
    {command && context ? <>
      <div className="term-line">{prompt}<span className="term-value">{command}</span>
        <Button size="xs" variant="secondary" onClick={() => copy(command)}>이 명령 복사</Button></div>
      <div className="term-line term-comment"># 다음 대화에 붙여넣을 이어받기 안내</div>
      <div className="term-line"><span className="term-value term-block">{context}</span>
        <Button size="xs" variant="secondary" onClick={() => copy(context)}>컨텍스트 복사</Button></div>
      {resume && <>
        <div className="term-line term-comment"># 원본 대화를 그 도구에서 다시 열기</div>
        <div className="term-line">{prompt}<span className="term-value">{resume}</span>
          <Button size="xs" variant="secondary" onClick={() => copy(resume)}>재개 명령 복사</Button></div>
      </>}
    </> : <>
      <div className="term-line term-comment"># 세션 창에서 세션을 선택하면 조회 명령이 여기에 표시됩니다.</div>
      <div className="term-line">{prompt}<span>relay record --help</span><span className="term-cursor" /></div>
    </>}
  </Window>;
}
