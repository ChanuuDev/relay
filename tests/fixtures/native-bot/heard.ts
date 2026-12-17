const NOTE = /\s*\(Relay Chat에서 사용자가 직접 보낸 대화입니다\.[\s\S]*?따로 회신하지 않습니다\.\)\s*/;
/**
 * 가짜 에이전트가 되읽을 말. 화면 시험(FAKE_AGENT_PLAIN=1)에서는 채팅의 첫 말에 붙는 안내(CHAT_FIRST_NOTE)를 뺀다.
 * 사람이 쓴 글이 아니어서 스크린샷에 실제 답처럼 보이기 때문이다. 안내가 실제로 가는지는 단위 시험이 그대로 되읽게 해서 본다.
 */
export const heardOf = (text: string) => (process.env.FAKE_AGENT_PLAIN === "1" ? text.replace(NOTE, (_, at: number) => (at ? "\n\n" : "")).trim() : text);
