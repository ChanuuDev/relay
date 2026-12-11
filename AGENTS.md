# Relay

## 절대 우선순위로 지켜야할 사항

- 작업 중 사용한 원격 서버 관련 정보와 pem 파일을 깃에 커밋 하거나, 관련 접속 정보를 로그로 남기지 않는다.
- 필요할 경우 사용자에게 접속 정보를 묻는다.
- 개인 식별 표기와 실제 서비스 도메인을 문서 예시·앱 식별자·저작권 표기·커밋 작성자에 사용하지 않는다. 중립적인 프로젝트 명칭을 쓴다.
- 실제 배포 주소와 이미지 경로는 Git에서 제외한 서버 환경 설정으로 관리하고, 검사 결과에는 원문 값을 출력하지 않는다.
- 커밋 전 `.githooks/pre-commit`(`scripts/secret-scan.mjs`)이 공인 IP·개인키·토큰·pem 경로·비밀 파일·실제 서비스 식별자를 막는다. 막히면 `--no-verify`로 우회하지 말고 값을 빼거나 비공개 설정으로 옮긴다. 훅은 `npm install` 때 `core.hooksPath`로 켜지고, 금지어는 원문 대신 `node scripts/secret-scan.mjs --hash <낱말>`의 해시를 `scripts/secret-scan.hashes.json`에 더한다.

## 세션 기록 지침

이 프로젝트의 Agent 세션은 Relay에 기록한다. `relay`가 없거나 기록이 실패하면 한 줄로 알리고 원래 작업을 계속한다. 기록 때문에 사용자의 작업을 멈추지 않는다.

- **세션 ID**: 현재 Agent의 실제 세션 ID를 셸 변수로 그대로 전달한다. Claude Code는 `$CLAUDE_CODE_SESSION_ID`, Codex는 `$CODEX_THREAD_ID`, Grok은 `$GROK_SESSION_ID`, Antigravity(Gemini)는 `$ANTIGRAVITY_CONVERSATION_ID`이다. Cursor는 환경변수가 없으므로 시작 훅이 맥락에 넣어 준 `sessionId`를 쓴다. 값을 임의로 만들지 않는다.
- **압축 뒤**: 컨텍스트가 압축된 뒤 시작 안내가 기록을 다시 읽으라고 하면 `relay show <ID> --provider <회사 식별자> --history --json`으로 자신의 기록을 확인하고, 빠진 맥락을 `update`로 보완한다.
- **첫 기록**: 첫 작업 전에 `relay show <ID> --provider <회사 식별자> --json`으로 확인한다. 기록이 없을 때만 아래를 실행한다.
  ```text
  relay record --provider <anthropic|openai|xai|cursor|google> --agent <claude-code|codex|grok|cursor-agent|antigravity> --session-id <ID> --session-name <작업 주제> --summary <다음 대화에 필요한 첫 요약>
  ```

  이미 기록이 있으면 `record`를 다시 부르지 말고 `relay update --session-id <ID> --summary <현재까지의 맥락>`으로 갱신한다. 훅이 먼저 기록해 둔 경우에도 같은 규칙을 따른다.
- **맥락 갱신**: 의미 있는 작업 단위가 끝날 때마다 `relay update --session-id <ID> --summary <다음 대화에 필요한 진행 요약>`. 훅 자동 기록만 남은 세션은 종료 시 삭제되므로 첫 작업 단위가 끝나면 반드시 갱신한다. 훅이 기록한 세션은 이름이 폴더명이므로 첫 갱신에 `--session-name <작업 주제>`를 붙이고, `--status working|blocked|handoff|done`으로 마지막 작업 상태를 남긴다. 막히면 `blocked`, 남은 일을 다음 세션에 넘기면 `handoff`, 끝났으면 `done`이다. 상태는 다음 `--status`까지 유지된다.
- **이어받기**: 이전 기록을 확인하고 작업을 이어받으라는 요청이면 현재 세션을 별도로 `record`하지 말고 `relay continue <이전 Provider Session ID> --parent-provider <이전 회사 식별자> --provider <현재 회사 식별자> --agent <현재 도구 식별자> --session-id <현재 실제 Session ID> --summary <확인한 사실과 이어갈 작업>`을 먼저 실행한다. 부모 기록의 종료 상태를 확인하거나 요구하지 않는다. 훅이 현재 세션을 이미 기록해 둔 경우에도 같은 명령을 그대로 쓴다. 부모가 없는 기존 기록이면 출처가 연결되고, 이미 다른 세션에 연결돼 있으면 `PARENT_CONFLICT`이니 임의로 다시 연결하지 말고 사용자에게 알린다. Relay 요약은 줄여 쓴 참고용이므로, 요구사항은 원본 세션(실제 대화 기록)에 직접 들어가 원문대로 확인한 뒤 이어서 작업한다(`relay-session` 스킬의 이어받기 절차).
- **스킬 부재**: `relay-session` 스킬이 목록에 없거나 링크 문제로 읽히지 않으면 이 지침의 절차를 그대로 따르고, `relay install-skills`로 다시 설치하라고 한 줄로 알린다. 스킬 폴더를 심볼릭 링크나 정션으로 만들지 않는다.
- 요약은 다음 대화에서 바로 쓸 사실을 중심으로 짧게 쓴다. 목표·현재 상태·변경 파일·검증 결과·남은 위험이나 다음 작업을 담고, 전체 채팅·reasoning·키·로그인 정보·파일 전문은 넣지 않는다.
- **요약의 꼴**: 한 줄에 몰아 쓰지 않는다. 첫 문단에 지금 어디까지 왔는지를 한두 문장으로 쓰고, 빈 줄 뒤에 `- 변경: …`, `- 검증: …`, `- 남은 일: …`처럼 `- 항목: 내용` 개조식을 3~6줄 쓴다. 전체는 600자 안팎이다. 여러 줄은 따옴표 안에서 실제로 줄을 바꾸거나 `--summary-file <파일>`로 넘긴다. 저장 뒤 `참고:`(`--json`은 `advice`)가 나오면 다음 기록부터 그 안내를 따른다.

이전 세션을 이어받을 때는 `relay-session` 스킬을 사용한다.

## 업무 절차 지침

**설계 메모 → Task → 업무 보드** 절차(`relay loop`·`relay task`)는 **쓰라고 할 때만** 쓴다. 사용자가 그렇게 진행하라고 했거나(「Task로 쪼개서 진행해 줘」, 「relay loop로 해 줘」, Task ID를 붙여 넣음), 받은 블루프린트·지시문에 「작업 절차 (Relay 업무)」 문단이 있을 때다. 요청이 없으면 일이 여러 단계여도 설계 메모나 Task를 스스로 만들지 않고 바로 작업한다. 절차를 쓸 때는 아래대로 하며, 사람은 메모·Tasks·업무 화면에서 같은 내용을 본다. `relay task`가 없거나 실패하면 한 줄로 알리고 원래 작업을 계속한다. 자세한 절차는 `relay-task` 스킬에 있다.

- **이어서 하기**: 먼저 `relay loop`로 이어 갈 묶음(이 세션이 하던 일, 끝나지 않은 묶음)을 본다. 있으면 새로 만들지 않고 `relay loop next --design <설계 메모 ID>`로 이어서 한다.
- **설계와 분해**: 어떻게 할지(목표·범위·결정·Task 분해·검증·위험)를 Markdown 파일로, Task 분해를 JSON 파일 `{ "project", "tasks": [{ "title", "memo" }] }`로 쓴다. Task마다 완료 조건을 `memo`에 적는다.
- **한 번에 등록하고 시작**: `relay loop start --design-file <설계.md> --plan <plan.json>`. 설계 메모를 `<프로젝트>/설계`에 남기고, Task를 업무 보드 「할 일」 칸에 순서대로 올리고, 첫 Task를 시작해 보인다. 출력의 설계 메모 ID가 이 일의 묶음 열쇠다. 블루프린트로 받은 일이면 `--blueprint <ID>`를 붙인다.
- **진행**: Task 하나를 끝내고 확인할 때마다 `relay loop next --design <설계 메모 ID> --result "<한 일과 확인한 방법>"`(출력의 `다음:` 줄 그대로). 그 Task가 완료 칸으로 가고 다음 Task가 시작되어 나온다. 「모든 Task 완료」가 나올 때까지 되풀이하며, 몰아서 옮기지 않는다. 확인하지 못했거나 사람의 결정이 필요하면 `--review`를 붙여 검토 칸에 둔다.
- **마무리**: 설계가 바뀌면 메모를 먼저 고친다(`relay memo write --note <ID>`). 마지막 `next`가 설계 메모를 채택으로 바꾼다. 세션 요약에는 설계 메모 ID를 적는다.
- **따로 쓰기**: Task 하나만 다루거나 순서를 바꿀 때는 `relay task`(`plan`·`start`·`note`·`done`·`reopen`)와 `relay board`를 쓴다.

## 버전 관리 지침

Relay의 버전은 SemVer(`MAJOR.MINOR.PATCH`)를 따르며, 루트 `package.json`, `@relay/core`, `@relay/server`, `@relay/desktop`, `package-lock.json`을 항상 같은 값으로 유지한다.

- **단일 명령으로 상향**: `package.json`이나 `package-lock.json`의 버전을 손으로 고치지 말고 반드시 `npm run version:bump -- <patch|minor|major|X.Y.Z>`를 실행한다. `npm run version:check`가 `npm run check`에 포함되어 패키지·락파일 버전 불일치를 막는다.
- **버전 올림 기준**:
  - `minor` (`X.(Y+1).0`): 새 앱·기능·CLI 명령·API 추가, 주요 UX 확장, DB 스키마 변경
  - `patch` (`X.Y.(Z+1)`): 버그 수정, UI·성능 개선, 작은 UX 보완, 내부 리팩터링
  - `major` (`(X+1).0.0`): 하위 호환이 깨지는 대규모 개편(사용자 확인 후 상향)
  - **동결**: 문서(`README.md`, `AGENTS.md` 등)·테스트·CI만 바뀐 작업에서는 버전을 올리지 않는다.
- **변경 이력 기록**: 버전을 올릴 때는 [CHANGELOG.md](CHANGELOG.md) 맨 위에 해당 버전(`## X.Y.Z (YYYY-MM-DD)`) 항목과 핵심 변경을 한두 줄로 덧붙인다.
- **묶음 작업**: 한 작업 단위를 여러 커밋으로 나누더라도 마무리(배포) 시점에 한 번만 올린다.

## 테스트 실행 지침

- **Playwright 테스트는 무조건 헤드리스 모드로, 백그라운드에서 돌린다.** 사용자 화면에 창이 뜨거나 깜빡이거나 초점을 빼앗으면 안 된다. `--headed`·`--ui`·`--debug`·`PWDEBUG`·`headless: false`를 쓰지 않는다. 화면 확인용 스크린샷을 찍을 때도 같다.
- **Electron(데스크톱 앱) 시험**은 헤드리스 모드가 없으므로 사용자에게 보이지 않는 Windows 데스크톱에서 돌린다. `npm run check`와 `npm test -w @relay/desktop`이 `scripts/full-speed.ts`를 거쳐 그렇게 띄운다. 이 명령을 거치지 않고 electron이나 데스크톱 시험을 직접 띄우지 않는다.

## 작업 마무리 지침

이 저장소에서 작업 단위를 끝내면 사용자에게 따로 묻지 않고 **버전 올리기(코드 변경 시) → 검증 → 커밋 → 다시 설치 → 설치 파일 갱신 → 푸시 → Windows 앱 갱신(앱 코드 변경 시)**까지 무조건 수행한다. 문서만 바꾼 작업도 버전 올리기와 Windows 앱 갱신만 생략하고 나머지 단계는 모두 수행한다. 재설치·설치 파일 갱신·푸시와 필요한 Windows 앱 갱신을 건너뛴 채 작업을 끝냈다고 보고하지 않는다.

1. **버전 올리기**: 앱·CLI·웹 화면·서버·데스크톱·스킬·공용 코어에 변화가 있으면 위 기준에 따라 `npm run version:bump -- <patch|minor>`로 버전을 올리고 `CHANGELOG.md`를 갱신한다. 문서·테스트·CI만 바꾼 경우 생략한다.
2. **검증**: `npm run check`(secret scan → version check → typecheck → test → build → test:web → server → desktop)가 통과해야 한다. 실패하면 고친 뒤 다시 돌린다. 끝내 고치지 못하면 커밋·설치·푸시하지 않고 실패 내용을 그대로 알린다.
3. **커밋**: `main`에 바로 커밋한다. 브랜치나 PR은 사용자가 요청할 때만 만든다.
4. **다시 설치**: 현재 커밋으로 `npm run build`를 다시 돌린 뒤 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-cli.ps1 -Force`로 `~/.local/bin/relay.exe`와 훅·스킬을 바꾼다. 서버를 미리 닫지 않는다. 스크립트가 실행 중이라 잠긴 옛 파일을 옆으로 옮겨 교체하고, 옛 파일로 떠 있던 `relay web`을 같은 포트·저장소로 `relay web --reload` 해 출력에 `Web server restarted`를 남긴다. 그 줄이 없거나 `restart failed`면 `relay web --reload [--port <포트>]`를 직접 실행한다. 끝나면 `/api/v1/health`가 200이고 `appVersion`·`build`가 새 값인지 확인한다(열린 화면은 그 값을 보고 스스로 새로 고친다).
5. **설치 파일 갱신**: 4단계와 같은 빌드로 `npm run dist -w @relay/desktop`을 실행해 `installer/`의 `Relay-Setup-<버전>.exe`·`relay.exe`·`install-cli.ps1`·`install.cmd`를 새로 만든다(이전 버전 `Relay-Setup-*.exe`는 스크립트가 자동 정리한다). 이 명령은 `relay.exe`를 다시 빌드하지 않고 `dist/relay.exe`를 담으므로, 끝나면 `installer/relay.exe`가 설치한 `~/.local/bin/relay.exe`와 같은 내용(해시)인지 확인한다. `installer/`는 Git에서 제외한 배포물이라 커밋하지 않는다.
6. **푸시**: `git push origin main`. 원격이 앞서 있으면 `git pull --rebase` 뒤 다시 검증하고 푸시한다. 강제 푸시는 하지 않는다.
7. **Windows 앱 갱신**: 이 PC에 설치된 앱(`%LOCALAPPDATA%\Programs\@relaydesktop\Relay.exe`)의 버전 이후로 앱 코드(`desktop/src`·`desktop/resources`·`desktop/electron-builder.yml`·Electron 버전)가 바뀌었으면, 5단계의 설치 파일로 앱도 갱신한다. 그렇지 않거나 앱이 설치돼 있지 않으면 건너뛴다(화면과 서버는 4단계의 CLI가 맡고, 옛 앱이 새 CLI를 되돌리지도 않는다). 앱 창이 닫혔다 다시 열리고 서버도 잠깐 내려가므로 아래 순서를 지킨다.
   - **답변 확인**: 채팅에서 봇이 답하는 중이면 끝난 뒤에 한다. 설치하면 답변이 끊긴다.
   - **앱 멈추기**: 위 경로에서 실행 중인 프로세스만 멈춘다. CLI 서버 `relay.exe`와 대소문자만 다르므로 이름으로 멈추지 않는다.
   - **설치**: `installer/Relay-Setup-<버전>.exe /S`를 실행하고 끝날 때까지 기다린다.
   - **다시 켜기**: 설치기가 CLI 서버까지 내리므로 PowerShell `Start-Process 'relay://web?port=<포트>'`로 다시 켠다. 앱은 켜져 있었을 때만 다시 켜고, 창 없이 트레이에만 있었으면 `--hidden`을 붙인다.
   - **확인**: 앱의 버전이 새 값이고 `/api/v1/health`가 200인지 본다.
8. **보고**: 버전(`이전 → 이후` 또는 동결), 커밋 해시, 설치와 서버 재시작 결과, 설치 파일 갱신 결과, 푸시 범위(`이전..이후`), Windows 앱 갱신 결과(건너뛰었으면 그 까닭)를 짧게 알린다.
