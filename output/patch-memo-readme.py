import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('README.md')
P.rep('''2. 설치가 끝나면 Relay를 엽니다. 첫 실행에서 CLI·Agent 훅·`relay-session` 스킬도 함께 구성됩니다.''',
      '''2. 설치가 끝나면 Relay를 엽니다. 첫 실행에서 CLI·Agent 훅·`relay-session`·`relay-memo` 스킬도 함께 구성됩니다.''')
P.rep('''사용자 PATH, `relay://` 링크, Agent 훅과 `relay-session` 스킬을 구성합니다.''',
      '''사용자 PATH, `relay://` 링크, Agent 훅과 `relay-session`·`relay-memo` 스킬을 구성합니다.''')

P.rep('''- **파일로 보관**: 개별 메모는 `.md`로 내려받고, 전체 메모·폴더는 메모가 쓰는 그림과 함께 JSON으로 내보내 다른 PC나 저장소에 가져옵니다.
''', '''- **파일로 보관**: 개별 메모는 `.md`로 내려받고, 전체 메모·폴더는 메모가 쓰는 그림과 함께 JSON으로 내보내 다른 PC나 저장소에 가져옵니다.
- **AI 에이전트에 넘기기**: 왼쪽 트리에서 메모나 폴더를 우클릭해 **메모 ID 복사**·**폴더 ID 복사**를 누르거나, 오른쪽 내용 막대 끝의 **ID 복사**를 누릅니다(막대를 우클릭해도 같은 메뉴가 열립니다). 클립보드에는 `Relay 메모를 참조해 주세요. 메모 ID: <ID>` 한 줄이 들어가므로, Agent 대화창에 붙여 넣기만 하면 Agent가 아래 [메모를 AI 맥락으로 쓰기](#메모를-ai-맥락으로-쓰기)의 방법으로 읽습니다.
''')
P.rep('''가져오기는 기존 메모에 합치는 방식입니다. 없는 항목은 추가하고, 같은 ID는 더 최근에 수정한 쪽을 남기며, 기존 항목을 삭제하지 않습니다.
''', '''가져오기는 기존 메모에 합치는 방식입니다. 없는 항목은 추가하고, 같은 ID는 더 최근에 수정한 쪽을 남기며, 기존 항목을 삭제하지 않습니다.

#### 메모를 AI 맥락으로 쓰기

Agent는 `relay memo`로 메모를 읽고, 사용자가 요청하면 메모 API로 쓰거나 고칩니다. 방법은 [skills/relay-memo](skills/relay-memo/SKILL.md) 스킬에 있고 `relay install-skills`가 함께 설치하므로, 복사한 한 줄을 붙여 넣으면 Agent가 스스로 스킬을 따릅니다.

```powershell
relay memo --list                      # 폴더 트리와 메모 ID (본문 없음)
relay memo --list --folder <폴더 ID>    # 그 폴더 아래만
relay memo --find <메모 ID>             # 제목·위치·수정 시각과 Markdown 본문
relay memo --find <폴더 ID>             # 폴더 목록과 그 아래 모든 메모의 본문
relay memo --search "배포 일정"          # 폴더 이름·제목·본문 검색(낱말이 모두 든 항목과 맞은 줄)
```

- ID는 앞 6자 이상만 줘도 겹치지 않으면 찾습니다. 순서는 메모 앱 트리와 같습니다.
- `--json`이면 `item`이 메모 API와 같은 모양이라 고쳐서 그대로 다시 보낼 수 있습니다. 한글은 `\\uXXXX`로 적혀 Windows PowerShell 5.1에서 읽어도 깨지지 않습니다. `api`는 쓰기에 쓸 이 PC의 Relay 웹 서버 주소입니다.
- 쓰기·고치기는 `POST /api/v1/notes`에 `{"upserts": [항목], "deletes": [ID]}`를 `Content-Type: application/json`, `Origin: http://127.0.0.1:<포트>` 헤더와 함께 보냅니다. 열어 둔 메모 앱은 3초 안팎으로 바뀐 내용을 그립니다.
- 원격 모드로 설정한 PC에서는 원격 서버의 메모를 읽고, 쓰기도 이 PC의 Relay 웹 서버를 거쳐 원격 서버에 저장됩니다.
''')

P.rep('''[skills/relay-session](skills/relay-session/SKILL.md)은 Agent가 Relay를 기록·조회·이어받는 절차를 담은 스킬입니다. `relay install-skills`가 이 스킬을 세 도구의 사용자 스킬 폴더에 실제 사본으로 설치하므로 모든 프로젝트에서 바로 쓸 수 있습니다.''',
      '''[skills/relay-session](skills/relay-session/SKILL.md)은 Agent가 Relay를 기록·조회·이어받는 절차를, [skills/relay-memo](skills/relay-memo/SKILL.md)는 메모 앱에서 복사한 ID로 메모를 읽고 메모 API로 쓰는 방법을 담은 스킬입니다. `relay install-skills`가 두 스킬을 세 도구의 사용자 스킬 폴더에 실제 사본으로 설치하므로 모든 프로젝트에서 바로 쓸 수 있습니다.''')
P.rep('''| Claude Code | `~/.claude/skills/relay-session` | `argument-hint` 포함 |
| Grok | `$GROK_HOME/skills/relay-session` (기본 `~/.grok/skills/relay-session`) | `argument-hint` 포함 |
| Codex | `~/.codex/skills/relay-session` (`CODEX_HOME`이 설정돼 있으면 그 폴더에도) | `agents/openai.yaml` 포함 |''',
      '''| Claude Code | `~/.claude/skills/relay-session`, `~/.claude/skills/relay-memo` | `argument-hint` 포함 |
| Grok | `$GROK_HOME/skills/<스킬>` (기본 `~/.grok/skills/<스킬>`) | `argument-hint` 포함 |
| Codex | `~/.codex/skills/<스킬>` (`CODEX_HOME`이 설정돼 있으면 그 폴더에도) | `agents/openai.yaml` 포함. `relay-memo`는 Codex가 스스로 불러 쓸 수 있음 |''')
P.rep('''각각 `.agents/skills/relay-session`, `.claude/skills/relay-session`, `.grok/skills/relay-session`에 배치됩니다.''',
      '''각각 `.agents/skills/`, `.claude/skills/`, `.grok/skills/` 아래 `relay-session`과 `relay-memo`로 배치됩니다.''')
P.rep('''스킬을 인식한 Codex에서는 `$relay-session grok`, Claude Code와 Grok에서는 `/relay-session grok`으로 Grok 기록을 조회할 수 있습니다.''',
      '''스킬을 인식한 Codex에서는 `$relay-session grok`, Claude Code와 Grok에서는 `/relay-session grok`으로 Grok 기록을 조회하고, `$relay-memo <메모 ID>`·`/relay-memo <메모 ID>`로 메모를 읽힐 수 있습니다.''')

P.rep('''| `relay notes export <파일>` / `relay notes import <파일>` |''', '''| `relay memo --list [--folder <폴더 ID>]` | 메모 폴더 트리와 메모·폴더 ID(본문 없음). AI 에이전트가 메모를 찾을 때 |
| `relay memo --find <ID>` | 메모의 제목·위치·본문, 폴더면 그 아래 모든 메모. ID 앞 6자 이상도 받음 |
| `relay memo --search <낱말>` | 폴더 이름·메모 제목·본문 검색(띄어 쓴 낱말이 모두 든 항목과 맞은 줄) |
| `relay notes export <파일>` / `relay notes import <파일>` |''')
P.rep('''| `relay install-skills [--force]` | `relay-session` 스킬을 세 도구의 사용자 스킬 폴더에 실제 사본으로 설치. 링크는 사본으로 교체 |''',
      '''| `relay install-skills [--force]` | `relay-session`·`relay-memo` 스킬을 세 도구의 사용자 스킬 폴더에 실제 사본으로 설치. 링크는 사본으로 교체 |''')
P.rep('''`3` 기록 없음(`SESSION_NOT_FOUND`)''', '''`3` 기록·메모 없음(`SESSION_NOT_FOUND`, `NOTE_NOT_FOUND`)''')

P.rep('''쓰기 요청은 같은 출처의 JSON POST로 제한하며, 파일 조회도 다른 출처의 요청을 제한합니다.''',
      '''쓰기 요청은 같은 출처의 JSON POST로 제한하며(`Origin`이 서버 주소와 같아야 합니다. curl 같은 도구는 `Origin: http://127.0.0.1:<포트>`를 붙여 보냅니다), 파일 조회도 다른 출처의 요청을 제한합니다.''')
P.rep('''| `GET /api/v1/notes` · `POST /api/v1/notes` | 메모 트리 조회·변경 묶음 저장 |''',
      '''| `GET /api/v1/notes` · `POST /api/v1/notes` | 메모 트리 조회·변경 묶음 저장(`{ "upserts": [항목], "deletes": [ID] }`). AI 에이전트의 쓰기·고치기도 이 API를 씁니다 |''')
P.rep('''사용자 스킬 폴더의 `relay-session`을 삭제합니다.''', '''사용자 스킬 폴더의 `relay-session`·`relay-memo`를 삭제합니다.''')
P.rep('''| `relay-session` 스킬이 없거나 링크 오류 | `relay install-skills`로 실제 사본 설치. 프로젝트 사본은 `scripts/install-skill.ps1` 사용 |''',
      '''| `relay-session` 스킬이 없거나 링크 오류 | `relay install-skills`로 실제 사본 설치. 프로젝트 사본은 `scripts/install-skill.ps1` 사용 |
| Agent가 복사한 메모 ID를 못 읽음 | `relay memo --find <ID>`가 되는지 확인하고, `relay-memo` 스킬이 없으면 `relay install-skills`. 쓰기가 403이면 `Origin` 헤더가 서버 주소와 같은지 확인 |''')
P.save()
