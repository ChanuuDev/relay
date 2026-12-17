---
name: relay-task
description: Relay Task와 업무 보드를 조회·관리합니다. 사용자가 Relay 업무 관리를 요청하거나 Task ID를 전달한 경우, 또는 실행을 맡긴 블루프린트가 plan일 때 사용합니다.
---

# Relay task

사용자가 맡긴 범위에서 Relay에 목표와 진행 상황을 공유한다. 채팅과 지정된 자료에서 요구사항을 확인하고, 별도로 정하지 않은 개발 방법은 에이전트가 판단한다.

- 참조·조회는 읽기만 한다. 특정 Task를 맡으면 그 Task를 다룬다.
- 일반적인 계획·분해 요청만으로는 Relay에 등록하지 않는다. 등록만 요청받으면 실행하지 않는다.
- 사용자가 `relay loop`를 요청하거나 실행을 맡긴 블루프린트가 `plan`일 때 아래 흐름을 쓴다.

`relay`는 PATH의 `relay`를 먼저 쓰고, 없으면 현재 프로젝트의 `dist/relay.exe`(Windows) 또는 `dist/relay`를 확인한다. 둘 다 없으면 설치가 필요하다고 한 줄로 알리고 원래 일을 계속한다. 명령 이름이나 경로를 추측하지 않는다.

## 한 흐름으로 하기 (relay loop)

같은 일을 이어갈 때는 `relay loop`로 해당 묶음과 담당 세션을 확인한다. 새로 시작할 때는 목표와 중요한 결정을 설계 메모에, 각 Task의 기대 결과와 완료 조건을 `plan.json`에 담는다.

```text
relay loop start --design-file design.md --plan plan.json [--blueprint <ID>]   # 설계 메모 저장 + Task 등록 + 첫 Task 시작
relay loop next --design <ID> --task <Task ID> --result "<한 일과 확인한 방법>"                  # 지금 Task 완료 + 다음 Task 시작
relay loop next --design <ID> --task <Task ID> --review --result "<확인이 필요한 것>"            # 완료 대신 검토 칸으로 + 다음 Task 시작
relay loop --design <ID>                                                       # 지금 단계와 다음에 부를 명령 (아무것도 바꾸지 않음)
relay loop check --design <ID>                                                 # 설계·완료 조건·결과 대조
relay loop --design <ID> --full                                                # 검토·완료 목록에 Task마다의 결과 전문
relay loop                                                                     # 묶음을 모를 때: 끝나지 않은 묶음, 진행 중인 세션, 그 명령
```

- `다음:`은 현재 보드 기준의 명령 예시다. 실제 환경에 맞게 Task를 나누거나 합치고 순서를 바꿀 수 있다. 목표나 후속 작업에 영향을 주는 변화는 그 이유와 함께 설계 메모와 보드에 반영한다.
- 결과에는 무엇을 확인했고 무엇이 남았는지 적는다. `--review`도 다음 Task를 시작하므로 선행 결정이 필요하면 현재 Task에 `note`를 남기고 진행을 보류한다.
- 마지막 `next`는 모든 Task가 완료되고 각 결과가 기록되면 초안 설계를 채택한다. 결과 확인 대기(`verify`)면 채택과 회신 안내를 보류한다.
- 마무리 전 `relay loop check --design <ID>`로 최초 요청, 설계, 완료 조건, 실제 검증 근거를 대조한다. 기록이 비어 있으면 확인 후 `relay task done <ID> --result "<근거>"`로 보완한다. 미충족 항목은 `relay task reopen <ID>` 후 `loop next`로 재진행하거나 후속 계획을 `loop start --design <ID> --plan <파일>`로 추가한다. 대조가 끝나면 전달받은 일은 해당 전달 ID로 회신한다.
- `start`는 설계 메모를 `<프로젝트>/설계` 폴더에 유형 `design` · 초안으로 저장한다(`--path`로 폴더를, `--title`로 제목을 바꾼다. 제목을 생략하면 글의 첫 `# 제목`). 이미 쓴 설계 메모가 있으면 `--design-file` 대신 `--design <메모 ID>`를 준다.
- `start`를 다시 불러도 겹쳐 등록되지 않는다. 같은 폴더에 같은 제목의 설계 메모가 있으면 그 메모를 고치고, 기존 Task는 ID 또는 제목으로 맞춰 유지하고 새 항목만 추가한다. 계획에서 빠진 Task는 삭제하지 않는다. 같은 제목에 완료 조건·첨부를 바꾸려면 기존 Task를 먼저 조정한다. 완료된 설계 본문을 바꿀 때는 후속 Task를 추가하거나 기존 Task를 다시 연다.
- 결과를 남길 때는 안내된 `--task <Task ID>`를 그대로 쓴다. 재시도할 때 다른 Task로 진행됐으면 멈추고 상태를 확인한다. ID 없는 예전 명령은 같은 묶음에 동일한 종류·내용의 기록이 있으면 거절한다. 담당 세션이 있는 Task는 `--take`를 써도 현재 세션 ID가 필요하다.
- `next`를 `--result` 없이 부르면 아무것도 끝내지 않는다. 진행 중인 Task가 있으면 그 내용을 다시 보이고, 없으면 다음 할 일을 시작한다. 완료는 `--result`가 있어야 한다. 확인하지 못한 일을 끝냈다고 적지 않는다.
- `--design <ID>`는 늘 붙인다. 빼도 지금 세션이 시작한 진행 중 Task에서 묶음을 찾아 주지만, 세션이 바뀌면(이어받기, 새 채팅, 다른 세션이 시작한 Task) 찾지 못한다. 세션 환경 변수가 없는 호스트(Cursor 등)는 `--session-id <ID> --session-provider <회사 식별자>`도 준다.
- 묶음을 정하지 않고 `relay loop`를 부르면 끝나지 않은 묶음마다 누가 진행 중인지(`진행 중인 세션: <회사> <세션 ID 앞 8자>`)가 함께 나온다. 다른 세션이 진행 중인 묶음은 그 줄의 명령을 그대로 부르지 않는다.
- 진행 중인 Task를 다른 세션이 시작했으면 `next --result`가 `CONFLICT`(종료 코드 2)로 거절한다. 그 세션이 일하는 중이면 건드리지 않고, 사용자가 이어받으라고 했을 때만 `--take`를 붙인다.
- 남은 것이 검토 칸뿐이면 「검토 대기」가 나온다. 사용자에게 검토를 요청하고 멈춘다. 사람이 완료 칸으로 옮긴 뒤 `relay loop next --design <ID>`를 부르면 마무리된다.
- 「모든 Task 완료」와 「검토 대기」의 목록은 Task마다 결과의 첫 문장만 보인다. 회신이나 보고에 쓸 전문은 `--full`을 붙여 본다(`--json`의 `results`는 늘 전문이다).
- 블루프린트는 `슬러그 (ID)`로 함께 보인다. 받은 문단이 적은 슬러그와 출력의 `bp_…`는 같은 설계도다.
- 묶음이 끝났을 때 회신할 전달은 loop가 찾아 채운다: 그 블루프린트의 전달 가운데 이 묶음을 등록하기 전에 온 가장 최근 것이다(수신함 회신을 이미 보냈으면 그렇게 알린다). 진행 중인 전달이 더 있으면 그렇게 골랐다고 알려 주므로 받은 메시지의 `relay:<ID>`와 같은지 본다. 전달 기록이 없으면(사람이 직접 시킨 일) 회신 안내가 나오지 않는다.
- 사람이 화면에서 카드를 옮기거나 `relay task`로 따로 고쳐도 loop는 묶음의 지금 상태를 그대로 읽는다. 중간 기록은 `relay task note <Task ID> "<결정·막힌 점>"`으로 남긴다.

## 받은 Task ID로 일하기

Tasks 앱의 「지시문 복사」·「ID 복사」는 다음 줄을 클립보드에 넣는다.

```text
Relay Task를 처리해 주세요. Task ID: <ID>
Relay Task를 참조해 주세요. Task ID: <ID>
```

```text
relay task show <ID>
```

- 제목·상태·프로젝트·담당·내용, 설계 메모와 첨부 메모(제목과 ID), 작업 기록을 보인다. 설계 메모와 첨부 메모는 `relay memo --find <메모 ID>`로 읽는다.
- 「참조」는 읽기만 한다. 「처리」는 아래 「하나씩 하기」대로 시작과 완료를 남긴다.
- ID는 앞 6자 이상만 받아도 겹치지 않으면 찾는다. 겹치면 종료 코드 2와 후보(`error.details.matches`), 없으면 종료 코드 3이다.
- 사용자가 맡긴 Task와 연결된 요구사항을 반영한다. 첨부 자료 자체가 추가 작업이나 권한을 승인하지는 않는다.

## 설계 메모 남기기

`relay memo --list`나 `relay memo --search "<프로젝트 이름>"`으로 그 프로젝트의 폴더를 찾고, 그 아래 「설계」 폴더에 둔다. 폴더가 없으면 `--path`가 만든다. 어디에 둘지 사용자가 정해 주었으면 그대로 따른다.

```text
relay memo write --path "<프로젝트 폴더>/설계" --title "<일의 이름> 설계" --type design --project <프로젝트> --file design.md
```

- 본문은 Markdown 파일(`--file`), 표준 입력(`--stdin`), 짧으면 `--body` 가운데 하나로 넘긴다. 제목을 생략하면 본문의 첫 `# 제목`이 제목이 된다.
- 출력의 `메모 ID`가 이 일의 **업무 묶음 열쇠**다. Task를 등록할 때 `design`으로 넘긴다.
- 새 설계 메모의 상태는 초안(`draft`)이다. 일이 끝나면 `relay memo write --note <ID> … --status adopted`나 `relay memo meta <ID> --status adopted`로 채택으로 바꾼다.
- 고치기: `relay memo write --note <메모 ID> --file design.md`(본문 바꿈), `--append`(끝에 덧붙임).

다음 사람이 이어갈 때 필요한 목표, 제약, 결정 이유와 확인 방법을 자유롭게 적는다.

## Task로 쪼개 등록하기

```text
relay task plan plan.json
```

```json
{
  "project": "relay",
  "design": "<설계 메모 ID>",
  "provider": "anthropic",
  "tasks": [
    { "title": "공용 코어에 Task 필드 추가", "memo": "무엇을 하는지\n완료 조건: 단위 테스트 통과", "notes": ["<참고 메모 ID>"] },
    { "title": "relay task CLI 구현", "memo": "완료 조건: CLI 테스트 통과" }
  ]
}
```

- 결과를 따로 확인할 수 있는 단위로 나눈다.
- **제목**은 끝났을 때의 결과가 보이게 쓴다(「조사」보다 「로그인 실패 원인 확인」). **내용**(`memo`)에 완료 조건을 적는다.
- **순서**는 `tasks`에 적은 순서다. 앞의 일이 끝나야 할 수 있는 일을 뒤에 둔다.
- `provider`는 일을 맡을 에이전트다: `anthropic`(Claude Code) · `openai`(Codex) · `xai`(Grok) · `cursor` · `google`(Antigravity). 정하지 않았으면 뺀다.
- 블루프린트로 받은 일이면 `"blueprint": "<Blueprint ID 또는 슬러그>"`를 함께 적는다. 블루프린트 앱이 그 설계도에서 나온 Task의 진행을 보인다.
- 출력의 Task ID를 `tasks[].id`에 적어 같은 파일을 다시 넣으면 새로 만들지 않고 그 Task의 제목·내용을 고친다(진행 상태와 기록은 그대로).
- 파일 대신 `-`를 주면 표준 입력에서 읽는다. `--design`·`--blueprint`·`--project`·`--provider`는 파일의 값을 덮어쓰고, `--no-board`는 보드에 올리지 않고 인벤토리에만 둔다.

## 하나씩 하기 (relay task)

`relay loop next`가 아래의 `next` → `done` → `start`를 한 번에 한다. Task 하나만 받아 일하거나, 순서를 건너뛰거나, 끝낸 Task를 되돌릴 때는 아래 명령을 따로 쓴다.

```text
relay task next --design <설계 메모 ID>     # 다음에 할 Task 하나
relay task start <ID>                      # 진행 중으로 옮기고 지금 세션을 기록
relay task note <ID> "<중간 기록>"          # 결정·막힌 점·바뀐 계획 한 줄
relay task done <ID> --result "<결과>"      # 완료 칸으로
relay task review <ID> --result "<결과>"    # 사람의 확인이 필요하면 완료 대신 검토 칸으로
```

- `next`는 진행 중인 Task가 있으면 그것을, 없으면 보드 「할 일」 칸의 맨 위를 돌려준다. `--design`·`--blueprint`·`--project`·`--provider`로 좁힌다.
- 보드 상태는 실제 진행에 맞춰 갱신한다.
- `--result`에는 무엇을 했고 어떻게 확인했는지 한두 문장으로 쓴다(바꾼 파일, 통과한 테스트, 커밋). `done`의 출력이 묶음의 진행(`완료 n/m`)과 다음 Task를 알려 준다.
- 확인하지 못한 채 `done`으로 옮기지 않는다. 검증이 실패했거나 사용자의 결정이 필요하면 `note`로 까닭을 남기고 `review`로 옮기거나 진행 중에 둔 채 사용자에게 알린다.
- 세션은 호스트의 환경 변수(`CLAUDE_CODE_SESSION_ID`·`CODEX_THREAD_ID`·`GROK_SESSION_ID`·`ANTIGRAVITY_CONVERSATION_ID`)에서 읽어 기록에 남는다. 환경 변수가 없는 호스트(Cursor 등)는 `--session-id <ID> --session-provider <회사 식별자>`를 붙인다. 값을 지어내지 않는다.
- 잘못 옮겼으면 `relay task reopen <ID>`로 할 일로 되돌린다.
- 새 일은 `relay task add "<제목>" --design <설계 메모 ID> --board`로 같은 묶음에 더한다. 기존 Task는 `relay task update`로 조정하고 변경 이유는 `note`에 남긴다.

## 업무 보드 보기

```text
relay board --design <설계 메모 ID>
relay task list --design <설계 메모 ID> --all
```

- `relay board`는 칸(할 일·진행 중·검토·완료)마다 Task를 순서대로, 그 아래 인벤토리(보드에 없는 Task)를 보인다. `--project`·`--design`·`--blueprint`·`--provider`로 좁힌다.
- 순서를 바꾸려면 `relay board place <ID> --status todo --index 0`(0이 맨 위)이다. 다른 사람이나 다른 에이전트의 Task는 옮기거나 지우지 않는다.

## 명령 목록

| 명령 | 용도 |
|---|---|
| `relay loop start --design-file <설계.md> --plan <plan.json>` | 설계 메모 저장 + Task 등록 + 첫 Task 시작. `--design <있는 메모 ID>`, `--blueprint <ID>`, `--project`, `--provider`, `--title`, `--path`. 기존 묶음에는 새 항목만 추가 |
| `relay loop check --design <ID>` | 설계와 Task별 조건·결과를 읽고 누락 기록과 후속 작업 방법 확인 |
| `relay loop next --design <ID> [--task <Task ID>] [--result <글>] [--review] [--take]` | 지금 Task를 끝내고 다음 Task를 시작. 모두 완료되고 결과가 있으면 설계 초안을 채택 |
| `relay loop [--design <ID>\|--blueprint <ID>] [--full]` | 지금 단계(설계·등록 / 진행 / 검토 대기 / 완료)와 다음에 부를 명령. `--full`은 Task마다의 결과 전문 |
| `relay memo write --path "<폴더/하위>" --title <제목> --file <파일>` | 새 메모(없는 폴더는 만듦). `--folder <ID>`, `--stdin`, `--body`, `--type design\|decision\|knowledge\|memo`, `--status`, `--project` |
| `relay memo write --note <ID> --file <파일> [--append]` | 있는 메모의 본문 바꾸기 · 덧붙이기 |
| `relay memo mkdir "<폴더/하위>"` | 폴더 경로를 없으면 만들고 ID를 보임 |
| `relay task list` | 완료가 아닌 Task. `--status`, `--project`, `--design`, `--blueprint`, `--provider`, `--board`·`--inventory`, `--all` |
| `relay task show <ID>` | 내용·설계 메모·첨부 메모·관련 안건(Messenger)과 담당 봇·작업 기록 |
| `relay task add <제목>` | Task 하나. `--memo`·`--memo-file`, `--project`, `--provider`, `--note <메모 ID>`(여러 번), `--design`, `--blueprint`, `--board [칸]` |
| `relay task plan <파일\|->` | 설계 하나의 Task 여러 개를 등록하고 「할 일」 칸에 순서대로 놓음 |
| `relay task update <ID>` | `--title`, `--memo`·`--memo-file`, `--project`, `--provider`, `--design`, `--blueprint`, `--add-note`·`--remove-note <메모 ID>` |
| `relay task next` | 다음에 할 Task 하나 |
| `relay task start <ID> [--note <글>]` | 진행 중으로 옮기고 보드에 올리며 세션을 기록 |
| `relay task note <ID> <글>` | 작업 기록 한 줄 |
| `relay task review\|done <ID> [--result <글>]` | 검토 · 완료 칸으로 |
| `relay task reopen <ID>` / `relay task delete <ID>` | 할 일로 되돌리기 / 지우기(사용자가 분명히 요청할 때만) |
| `relay board` | 칸마다 Task와 인벤토리 |
| `relay board place <ID> [--status <칸>] [--index <N>]` | 칸·자리에 놓기 |
| `relay board remove <ID>` / `relay board clear-done` | 보드에서 내리기 / 완료 칸 비우기(Task는 Tasks에 남음) |
| `relay event list [--from <날짜>] [--to <날짜>] [--days <n>]` / `relay event show <ID>` | 캘린더 일정. 기본은 오늘부터 30일 |
| `relay event add <제목> --start <때> [--end <때>]` / `relay event update <ID>` / `relay event delete <ID>` | 일정 만들기·고치기·지우기(지우기는 사용자가 분명히 요청할 때만). 때는 종일이면 `2026-01-31`, 시각이 있으면 `2026-01-31T14:30`. 첨부는 `--note`·`--task`(고칠 때는 `--add-note`·`--remove-note` 등) |
| `relay blueprint create --title <제목> --goal <지시>` | 다른 에이전트·봇에 넘길 설계도 만들기. `--must <메모 ID>`, `--context <메모·폴더 ID>`, `--session <ID>`, `--project`, `--slug`, `--workflow plan\|direct` |

모든 명령에 `--json`을 붙이면 JSON(`schemaVersion: 1`, 한글은 `\uXXXX`)을 낸다. 저장소를 따로 쓰면 `--data-dir <절대경로>`를 붙인다. 원격 모드로 설정된 PC에서는 원격 서버의 Task와 메모를 읽고 쓴다.

## 세션 기록과 함께 쓰기

- 프로젝트 지침이 세션 기록(relay-session)을 요구하면 `relay update --summary`에 설계 메모 ID와 지금 하는 Task를 적는다. 메모 내용이나 Task 목록 전체를 요약에 옮기지 않는다.
- 이어받을 때는 `relay loop --design <ID>`로 현재 상태를 확인한다.

## 오류

| 상황 | 대처 |
|---|---|
| `NOT_FOUND`·`NOTE_NOT_FOUND`(종료 코드 3) | `relay task list --all`이나 `relay memo --search`로 ID를 다시 확인한다 |
| Relay 봇의 차례에서 자료가 보이지 않거나 고치기·지우기가 거절됨 | 주인이 그 봇의 자료 접근(`relay bot access`)에서 제외했거나 권한을 껐다. 다른 길로 열지 말고 사용자에게 알린다 |
| ID가 여럿과 겹침(종료 코드 2) | `error.details.matches`의 전체 ID로 다시 부른다 |
| `relay task`가 없는 명령이라고 함 | 설치된 `relay`가 옛 판이다. 사용자에게 Relay를 새로 설치하라고 한 줄로 알리고 원래 일을 계속한다 |
| `relay loop`가 없는 명령이라고 함 | `relay task`만 있는 판이다. `relay memo write` → `relay task plan` → `relay task start` → `relay task done`으로 같은 일을 하고, 새로 설치하라고 한 줄로 알린다 |
| `relay loop next`가 `CONFLICT`(종료 코드 2) | 상태와 대상 ID, 재전송 여부, 담당 세션을 확인한다. 다른 세션의 일을 이어받으라는 요청이 있을 때만 `--take`를 붙인다 |
| `relay loop`가 어느 묶음인지 모른다고 함(종료 코드 2) | 출력이 보인 끝나지 않은 묶음에서 골라 `--design <ID>`를 붙인다 |
| 등록한 설계 메모·작업 기록이 Task에 보이지 않음 | 원격 서버가 옛 판이다(새 필드를 모른다). 사용자에게 알리고 일은 계속한다 |
