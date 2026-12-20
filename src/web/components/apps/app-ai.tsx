import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS } from "@relay/core";
import { openApp } from "../../lib/app-intent";
import { useNativeBots } from "../../lib/native-bots";
import { PanelSlot, useMobileApp } from "../../mobile/slots";
import { WindowIcons } from "../desktop/window-title-bar";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { OptionSelect } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Overlay } from "./tool-dialog";

const menus = {
  sessions: {
    name: "세션", guide: "relay list, show, chain으로 기록과 이어받은 흐름을 확인하고 메모는 relay memo로 남겨 주세요.",
    examples: [
      ["세션 찾기", "최근 일주일간 오류를 해결한 세션을 찾아 원인과 해결 방법을 정리해 줘."],
      ["인계 정리", "관련 세션을 시간순으로 묶고 완료한 일과 남은 일을 구분해 줘."],
      ["메모로 남기기", "관련 세션의 결정 사항과 후속 작업을 출처 ID와 함께 새 메모로 남겨 줘."],
    ],
  },
  activity: {
    name: "잔디", guide: "잔디의 기록 횟수와 세션 수를 구분하고, 필요한 이력은 relay list와 relay show --history로 확인해 주세요.",
    examples: [
      ["활동 통계", "표시 기간의 활동일 수와 활동일당 평균 기록 횟수, 최장 연속 활동일을 정리해 줘."],
      ["이력 추적", "선택한 날 어떤 프로젝트에서 무슨 작업을 했는지 시간순으로 추적해 줘."],
      ["추세 비교", "표시 기간의 월별 기록 횟수를 비교하고 변화가 큰 달을 짚어 줘."],
    ],
  },
  notes: {
    name: "메모", guide: "relay memo와 relay graph로 대상과 연결 관계를 확인하고 원문 출처를 남겨 주세요.",
    examples: [
      ["분류 정리", "관련 메모를 주제별로 분류하고 폴더별 이동 계획을 보여 줘."],
      ["메모 취합", "관련 메모의 중복 내용을 합쳐 원문 링크가 있는 새 메모로 정리해 줘."],
      ["중복 삭제", "중복 메모를 찾아 남길 원본과 삭제할 목록을 보여 주고 내 확인 후 삭제해 줘."],
    ],
  },
  blueprint: {
    name: "블루프린트", guide: "relay blueprint로 기존 구성을 확인하고 초안과 실제 변경을 구분해 주세요.",
    examples: [
      ["파이프라인 초안", "기획, 구현, 검토, 배포 단계별 입력과 산출물을 연결한 파이프라인 초안을 작성해 줘."],
      ["자동화 구성", "구현 후 검토 결과에 따라 수정과 완료로 분기하는 블루프린트를 만들어 줘."],
      ["흐름 점검", "연결이 끊긴 단계와 빠진 완료 조건을 찾아 수정안을 제안해 줘."],
    ],
  },
  messenger: {
    name: "메신저", guide: "relay bot list로 참여 가능한 봇을 확인하고 Messenger의 새 대화방 설정에 옮길 수 있게 작성해 주세요. 이 채팅에서는 방을 만들거나 메시지를 보내지 마세요.",
    examples: [
      ["새 방 구성", "신규 프로젝트 대화방의 이름, 목적, 매니저, 참여 봇과 각자의 역할을 정해 줘."],
      ["공통 지침", "참여 봇들이 지킬 발언 순서와 의사결정 기준을 공통 지침으로 작성해 줘."],
      ["첫 주제", "첫 회의에서 정할 내용과 봇별 질문을 담은 첫 주제와 시작 메시지를 써 줘."],
    ],
  },
  bots: {
    name: "봇", guide: "relay bot으로 구성을 확인하고 도구 등록·배정은 relay-inventory 스킬로 채팅에서 진행하세요. 권한이나 인증 설정은 바꾸지 마세요.",
    examples: [
      ["역할 점검", "봇별 역할과 담당 업무를 비교하고 중복되거나 비어 있는 역할을 찾아 줘."],
      ["성격과 규칙", "담당 업무에 맞는 봇의 성격과 작업 규칙 초안을 작성해 줘."],
      ["새 봇 설계", "코드 검토를 전담할 봇의 이름과 역할, 필요한 스킬과 최소 권한을 제안해 줘."],
    ],
  },
  tasks: {
    name: "태스크", guide: "relay task와 세션 기록을 대조해 주세요. 완료 근거가 없는 태스크는 완료로 처리하지 마세요.",
    examples: [
      ["진행 추적", "진행 중인 태스크별로 마지막 작업과 막힌 이유, 다음 할 일을 정리해 줘."],
      ["완료 대조", "세션에서 이미 끝났지만 아직 열린 태스크를 찾아 근거와 함께 상태 변경안을 보여 줘."],
      ["미착수 찾기", "등록 후 작업 이력이 없는 태스크를 찾아 우선순위와 첫 작업을 제안해 줘."],
    ],
  },
  calendar: {
    name: "일정", guide: "relay event와 세션 이력을 대조하고 같은 날짜에 이미 기록된 작업은 중복 등록하지 마세요.",
    examples: [
      ["작업일지", "선택한 날의 세션과 완료한 태스크를 찾아 실제로 한 일을 일정에 기록해 줘."],
      ["주간 정리", "선택한 날짜가 속한 주의 작업 이력을 날짜별로 정리해 줘."],
      ["누락 일정", "보고 있는 달의 세션 기록과 일정을 비교해 빠진 작업만 등록해 줘."],
    ],
  },
} as const;

type Props = { app: keyof typeof menus; context?: { label: string; info: string } };

export function AppAi({ app, context }: Props) {
  const mobile = useMobileApp();
  const [dialog, setDialog] = useState<Props | null>(null);
  const trigger = {
    "aria-label": "AI로 구성", "aria-haspopup": "dialog" as const,
    onClick: () => setDialog({ app, context }),
    children: <Sparkles aria-hidden="true" />,
  };
  return <>
    {mobile
      ? <PanelSlot side="top"><button type="button" className="m-round" {...trigger} /></PanelSlot>
      : <WindowIcons id={app}><Button type="button" size="icon-sm" variant="ghost" title="AI로 구성" {...trigger} /></WindowIcons>}
    {dialog && <RequestDialog {...dialog} close={() => setDialog(null)} />}
  </>;
}

function RequestDialog({ app, context, close }: Props & { close: () => void }) {
  const menu = menus[app];
  const bots = useNativeBots((s) => s.items).filter((bot) => bot.enabled);
  const error = useNativeBots((s) => s.listError);
  const available = useNativeBots((s) => s.available);
  const [loading, setLoading] = useState(true);
  const [assistant, setAssistant] = useState("");
  const [include, setInclude] = useState(true);
  const [prompt, setPrompt] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const refresh = async () => {
    setLoading(true);
    await useNativeBots.getState().refresh();
    setLoading(false);
  };
  useEffect(() => { void refresh(); }, []);
  const bot = bots.find((b) => b.id === assistant) ?? (!assistant && bots.length === 1 ? bots[0] : undefined);
  const send = () => {
    if (!bot || !prompt.trim()) return;
    const request = [
      `[Relay · ${menu.name}] ${prompt.trim()}`,
      include && context && `화면 참고 정보: ${context.info}`,
      menu.guide,
      "요청 범위에서만 작업하고 대상이 불분명하거나 삭제가 필요하면 먼저 확인해 주세요.",
    ].filter(Boolean).join("\n");
    void openApp("chat", { bot: bot.id, name: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine], request });
    close();
  };
  return <Overlay title={menu.name + " · AI로 구성"} close={close}>
    {loading ? <p role="status">봇을 불러오는 중…</p>
      : error || !available ? <div className="iv-control"><span role="alert">{error || "봇 목록을 불러올 수 없습니다."}</span>
        <Button size="sm" variant="outline" onClick={refresh}>다시 시도</Button></div>
      : !bots.length ? <div className="iv-control">사용할 수 있는 봇이 없습니다.
        <Button size="sm" variant="outline" onClick={() => { close(); void openApp("bots"); }}>봇 관리 열기</Button></div>
      : <OptionSelect label="요청할 봇" value={bot?.id ?? ""} onChange={setAssistant}
        options={[{ value: "", label: "요청할 봇 선택", disabled: true }, ...bots.map((b) => ({ value: b.id, label: b.name + " · " + NATIVE_BOT_ENGINE_LABELS[b.engine] }))]} />}
    {context && <label className="iv-all"><Checkbox checked={include} onChange={(e) => setInclude(e.target.checked)} />
      <span className="min-w-0 flex-1 truncate" data-tooltip={context.info}>{context.label} 포함</span></label>}
    <div className="iv-control" role="group" aria-label="요청 예시">
      {menu.examples.map(([label, example]) => <Button key={label} size="sm" variant="outline" onClick={() => {
        setPrompt((text) => menu.examples.some(([, value]) => value === text) || !text.trim() ? example : text + "\n" + example);
        input.current?.focus();
      }}>{label}</Button>)}
    </div>
    <Textarea ref={input} aria-label="요청 내용" placeholder={menu.examples[0][1]} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
    <small>채팅에서 내용을 확인하고 직접 보내세요. 비밀값은 적지 마세요.</small>
    <Button size="sm" disabled={loading || !!error || !available || !bot || !prompt.trim()} onClick={send}>Chat에서 요청 확인</Button>
  </Overlay>;
}
