export const SESSION_START_PROMPT = `세션의 첫 작업 전에 relay-session 스킬을 읽고, 그 절차에 따라 현재 세션 정보를 Relay에 기록한다.

명령을 추측하지 않는다. 스킬을 찾지 못하면 relay --help로 확인한다.

호스트가 제공한 실제 세션 ID만 사용하고, 기존 기록을 먼저 확인해 없을 때만 생성한다. 시작 훅이 먼저 기록했으면 record를 반복하지 않고 update로 맥락을 갱신한다.

이전 작업을 이어받으면 continue로 출처를 연결하고, 작업 단위가 끝나면 짧은 진행 단서를 갱신한다.

중간 작업 내용 또한 Relay 도구로 기록해 맥락을 파악할 수 있도록 한다. 목표·현재 상태·변경 파일·검증 결과·남은 위험이나 다음 작업을 짧게 요약한다.

요약은 한 줄에 몰아 쓰지 않는다. 첫 문단에 지금 어디까지 왔는지를 한두 문장으로 쓰고, 빈 줄 뒤에 "- 변경: …", "- 검증: …", "- 남은 일: …"처럼 "- 항목: 내용" 개조식을 3~6줄 쓴다. 전체는 600자 안팎이다. 여러 줄은 따옴표 안에서 실제로 줄을 바꾸거나 --summary-file <파일>로 넘긴다(\\n이라고 적으면 그 글자가 그대로 저장된다).

update에 --session-name으로 작업 주제를, --status working|blocked|handoff|done으로 마지막 작업 상태를 함께 남긴다. 막히면 blocked, 남은 일을 다음 세션에 넘기면 handoff, 끝났으면 done이다.

훅 자동 기록만 남은 세션은 종료 시 삭제되므로 첫 작업 단위가 끝나면 반드시 update로 갱신한다.

relay가 없거나 기록에 실패하면 한 줄로 알리고 원래 작업을 계속한다.`;

/** Delivered when a host starts the session again after compacting its context: the record is now the fuller memory. */
export const SESSION_COMPACT_PROMPT = `컨텍스트가 압축되어 앞선 대화의 세부가 요약으로 대체되었다. 작업을 계속하기 전에 relay show <실제 세션 ID> --provider <회사 식별자> --history --json으로 자신의 Relay 기록을 다시 읽는다.

압축으로 사라졌을 수 있는 맥락(변경 파일·검증 결과·남은 위험·다음 작업)을 아직 기록하지 않았다면 relay update --session-id <실제 세션 ID> --summary <보완한 요약>으로 바로 보완한다. 요약은 한두 문장 뒤 빈 줄, 그 뒤 "- 항목: 내용" 개조식으로 나눠 쓴다. 기록이 없으면 relay-session 스킬 절차대로 record한다.

호스트가 제공한 실제 세션 ID만 사용하고 임의 ID를 만들지 않는다. relay가 없거나 기록에 실패하면 한 줄로 알리고 원래 작업을 계속한다.`;

/** Antigravity tells hooks neither that a session ended nor that its context was compacted, so the start guidance says what no later hook will. */
export const ANTIGRAVITY_SESSION_NOTE = `Antigravity에는 세션 종료와 컨텍스트 압축을 알리는 훅이 없다. 위의 종료 시 삭제가 일어나지 않아 훅 자동 기록이 그대로 남으므로, 첫 작업 단위가 끝나면 update로 실제 맥락을 채운다. 컨텍스트가 압축된 뒤에는 relay show <실제 세션 ID> --provider google --history --json으로 자신의 기록을 다시 읽고, 압축으로 사라졌을 수 있는 맥락을 update로 보완한다.`;

export const GROK_RULE_MARKER = "<!-- Relay managed session-start instructions -->";
export const GROK_SESSION_RULE = `${GROK_RULE_MARKER}
# Relay 세션 기록

이 지침은 현재 호스트가 Grok일 때 적용한다.

${SESSION_START_PROMPT}

Grok의 provider는 xai, agent는 grok이다. 현재 호스트가 제공한 GROK_SESSION_ID 환경변수를 그대로 사용한다. 실제 ID를 확인할 수 없으면 임의로 만들지 말고 한 줄로 알린 뒤 원래 작업을 계속한다.

컨텍스트가 압축된 뒤에는 relay show $GROK_SESSION_ID --provider xai --history --json으로 자신의 기록을 다시 읽고, 압축으로 사라졌을 수 있는 맥락을 update로 보완한다.
`;
