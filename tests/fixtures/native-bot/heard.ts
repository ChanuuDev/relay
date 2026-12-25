const NOTE = /\s*\(Relay Chat에서 사용자가 직접 보낸 대화입니다\.[\s\S]*?따로 회신하지 않습니다\.\)\s*/;
/** 이번에 한 말. 앞에 붙는 안내와, 새 세션으로 시작할 때 함께 가는 지난 대화를 뺀다. */
export const askedOf = (text: string) => text.replace(/^[\s\S]*?\n(?:\[(?:현재 요청|이번 사용자 요청)\]|\(여기까지가 앞선 대화입니다\. 아래가 이번 말입니다\.\)\n)\n/, "");
/**
 * 가짜 에이전트가 되읽을 말. 화면 시험(FAKE_AGENT_PLAIN=1)에서는 첫 말과 각 요청에 붙는 안내를 뺀다.
 * 사람이 쓴 글이 아니어서 스크린샷에 실제 답처럼 보이기 때문이다. 안내가 실제로 가는지는 단위 시험이 그대로 되읽게 해서 본다.
 */
export const heardOf = (text: string) => process.env.FAKE_AGENT_PLAIN === "1"
  ? askedOf(text).replace(/\n\n\(Relay Chat · 이번 요청은 메모 링크 지원\.[^\n]+?를 씁니다\.\)/g, "").replace(NOTE, (_, at: number) => (at ? "\n\n" : "")).trim()
  : text;
