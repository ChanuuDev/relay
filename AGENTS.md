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

Relay는 사람과 에이전트가 목표와 진행 상황을 공유하는 도구다. 채팅과 사용자가 지정한 메모·컨텍스트에서 요구사항을 확인하고, 명시되지 않은 개발 방법은 에이전트가 판단한다.

일반적인 계획·분해 요청이나 ID 참조만으로 Relay에 업무를 등록하지 않는다. 특정 Task는 요청한 범위에서 다룬다. 사용자가 직접 `relay loop`를 요청하거나 실행을 맡긴 블루프린트가 `plan`일 때만 `relay-task` 스킬에 따라 진행 상황을 공유한다. Relay 기록이 실패하면 한 줄로 알리고 원래 작업을 계속한다.

## 버전 관리 지침

Relay의 버전은 SemVer(`MAJOR.MINOR.PATCH`, `X.Y.Z`)를 따르며, 루트 `package.json`, `@relay/core`, `@relay/server`, `@relay/desktop`, `package-lock.json`을 항상 같은 값으로 유지한다.

- **수정 전제 원칙**: 실제 제품 코드에 수정 내용이 있을 때만 버전을 올린다. 단순 질의·응답, 코드 조사, 설계·계획 논의, 메모 기록만 수행한 경우(저장소 코드 변경이 없는 경우)에는 버전을 올리지 않으며, 질의 단계에서 선제적으로 버전을 올리지 않는다. 버전을 올리기 전에 실제 코드 변경분(`git diff`)을 확인한다.
- **단일 명령으로 상향**: `package.json`이나 `package-lock.json`의 버전을 손으로 고치지 말고 반드시 `npm run version:bump -- <patch|minor|major|X.Y.Z>`를 실행한다. `npm run version:check`가 `npm run check`에 포함되어 패키지·락파일 버전 불일치를 막는다.
- **버전 올림 기준 (`X.Y.Z`)**:
  - `MAJOR` (`(X+1).0.0`): 대규모 업데이트, 아키텍처 전면 개편, 하위 호환이 깨지는 변경(반드시 사용자 확인 후 상향)
  - `MINOR` (`X.(Y+1).0`): 기능 추가(새 앱·기능·CLI 명령·API 추가, 주요 UX 확장, DB 스키마 변경)
  - `PATCH` (`X.Y.(Z+1)`): 버그 수정, UI·성능 개선, 작은 UX 보완, 내부 리팩터링
  - **동결(올리지 않음)**: 실제 제품 코드 수정이 없는 단순 질의·조사·설계 논의·메모 작업, 그리고 문서(`README.md`, `AGENTS.md` 등)·테스트·CI만 바뀐 작업
- **변경 이력 기록**: 버전을 올릴 때는 [CHANGELOG.md](CHANGELOG.md) 맨 위에 해당 버전(`## X.Y.Z (YYYY-MM-DD)`) 항목과 핵심 변경을 한두 줄로 덧붙인다.
- **묶음 작업**: 한 작업 단위를 여러 커밋으로 나누더라도 마무리(배포) 시점에 변경 범위를 종합해 한 번만 올린다.

## 테스트 실행 지침

- **Playwright 테스트는 무조건 헤드리스 모드로, 백그라운드에서 돌린다.** 사용자 화면에 창이 뜨거나 깜빡이거나 초점을 빼앗으면 안 된다. `--headed`·`--ui`·`--debug`·`PWDEBUG`·`headless: false`를 쓰지 않는다. 화면 확인용 스크린샷을 찍을 때도 같다.
- **Tauri(데스크톱 앱) 시험**은 헤드리스 모드가 없으므로 사용자에게 보이지 않는 Windows 데스크톱에서 돌린다. `npm run check`와 `npm test -w @relay/desktop`이 `scripts/full-speed.ts`를 거쳐 그렇게 띄운다. 이 명령을 거치지 않고 electron이나 데스크톱 시험을 직접 띄우지 않는다.

## 작업 마무리 지침

이 저장소에서 파일(코드 또는 문서)을 실제로 수정하는 작업 단위를 끝내면 사용자에게 따로 묻지 않고 **버전 올리기(제품 코드 변경 시) → 검증 → 커밋 → 다시 설치 → 설치 파일 갱신 → 푸시 → Windows 앱 갱신(앱 코드 변경 시)**까지 무조건 수행한다. 단순 질의·조사·설계 논의처럼 저장소 변경이 없는 작업은 이 절차를 수행하지 않는다. 문서만 바꾼 작업은 버전 올리기와 Windows 앱 갱신만 생략하고 나머지 단계는 모두 수행한다. 재설치·설치 파일 갱신·푸시와 필요한 Windows 앱 갱신을 건너뛴 채 작업을 끝냈다고 보고하지 않는다.

1. **버전 올리기**: 앱·CLI·웹 화면·서버·데스크톱·스킬·공용 코어에 실제 수정 내용이 있을 때만 위 기준(`patch` 버그 수정 / `minor` 기능 추가 / `major` 대규모 업데이트·사용자 확인 후)에 따라 `npm run version:bump -- <patch|minor|major>`로 버전을 올리고 `CHANGELOG.md`를 갱신한다. 단순 질의·논의나 문서·테스트·CI만 바꾼 경우 생략한다.
2. **검증**: 수정하지 않은 코드와 기능은 이전 회차의 결과를 유지하며 다시 테스트하지 않는다. 변경한 부분 중 결과가 불확실하거나 실제 실패 위험이 있는 동작만 선별 검증한다. 통과가 예상되는 검사는 생략한다. 다른 부분에서 실제 오류가 발생하면 해당 오류를 수정하고 같은 조건만 재검증한다. 전체 테스트는 1.4 같은 대규모 버전 전환의 최종 릴리스 때만 한 번 실행한다. 개발 중간 단계와 일반적인 minor·patch 버전 상향은 이에 해당하지 않는다. 평소에는 `npm run check`를 실행하지 않는다. Tauri만 수정했으면 Tauri 변경분만 대상으로 삼는다. 이번 변경으로 발생한 오류를 해결하지 못하면 커밋·설치·푸시하지 않고 알린다. 배포에 필요한 빌드와 커밋 보안 훅은 유지한다.
3. **커밋**: `main`에 바로 커밋한다. 브랜치나 PR은 사용자가 요청할 때만 만든다.
4. **다시 설치**: 현재 커밋으로 `npm run build`를 다시 돌린 뒤 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-cli.ps1 -Force`로 `~/.local/bin/relay.exe`와 훅·스킬을 바꾼다. 서버를 미리 닫지 않는다. 스크립트가 실행 중이라 잠긴 옛 파일을 옆으로 옮겨 교체하고, 옛 파일로 떠 있던 `relay web`을 같은 포트·저장소로 `relay web --reload` 해 출력에 `Web server restarted`를 남긴다. 그 줄이 없거나 `restart failed`면 `relay web --reload [--port <포트>]`를 직접 실행한다. 끝나면 `/api/v1/health`가 200이고 `appVersion`·`build`가 새 값인지 확인한다(열린 화면은 그 값을 보고 스스로 새로 고친다).
5. **설치 파일 갱신**: Rust Windows 빌드 환경과 NSIS 3(경로는 PATH 또는 MAKENSIS)를 준비하고 4단계와 같은 빌드로 `npm run dist -w @relay/desktop`을 실행해 `installer/`의 `Relay-Setup-<버전>.exe`·`relay.exe`·`install-cli.ps1`·`install.cmd`를 새로 만든다(이전 버전 `Relay-Setup-*.exe`는 스크립트가 자동 정리한다). 이 명령은 `relay.exe`를 다시 빌드하지 않고 `dist/relay.exe`를 담으므로, 끝나면 `installer/relay.exe`가 설치한 `~/.local/bin/relay.exe`와 같은 내용(해시)인지 확인한다. `installer/`는 Git에서 제외한 배포물이라 커밋하지 않는다.
6. **푸시**: `git push origin main`. 원격이 앞서 있으면 `git pull --rebase` 뒤 다시 검증하고 푸시한다. 강제 푸시는 하지 않는다.
7. **Windows 앱 갱신**: 이 PC에 Tauri 앱(%LOCALAPPDATA%\Programs\RelayTauri\Relay.exe)이 설치되어 있으면 CLI와 같은 버전으로 갱신한다.
   - 진행 중인 봇 응답과 미저장 문서를 확인한 뒤 설치 경로의 앱만 종료한다. CLI 서버는 이름으로 멈추지 않는다.
   - 5단계에서 만든 Setup EXE 또는 powershell -NoProfile -ExecutionPolicy Bypass -File desktop-tauri/install-tauri.ps1 -Profile release 로 설치한다.
   - 기존에 실행 중이었던 경우에만 다시 실행하고 트레이에만 있었으면 --hidden을 붙인다. 앱 버전과 /api/v1/health 응답을 확인한다.
8. **보고**: 버전(`이전 → 이후` 또는 동결), 커밋 해시, 설치와 서버 재시작 결과, 설치 파일 갱신 결과, 푸시 범위(`이전..이후`), Windows 앱 갱신 결과(건너뛰었으면 그 까닭)를 짧게 알린다.
