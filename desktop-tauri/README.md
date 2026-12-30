# Relay Windows 앱

Windows 앱은 Rust/Tauri와 WebView2를 사용합니다. 제품 버전은 루트 package.json에서 읽습니다. 배포 방법은 [설치 파일 안내](../installer/README.md)를 참고하세요. [시험 목록](cases.md)과 [이전 시험 결과](results.md)는 전환 과정의 기록입니다.

## Windows 독립 시험 패키지

`package-preview.ps1`이 만든 `dist/preview/Relay-Preview-<버전>-win-x64.zip`을 쓰기 가능한 새 폴더에 풀고 `start-preview.cmd`를 실행합니다. Windows x64와 WebView2가 필요합니다. 최초 실행 시 임시 폴더에 동봉된 CLI를 설치하고 로컬 서버 설정을 엽니다. 기본 실행은 본 창과 독바만 준비합니다. 다섯 창을 동시에 여는 개발 시험은 실행기가 `RELAY_TRIAL_FIVE_WINDOWS`를 지정합니다.

같은 압축 해제 폴더에서 다시 실행하면 `trial-id.txt`가 가리키는 임시 폴더의 설정과 WebView2 프로필을 재사용합니다. 임시 파일 정리로 삭제될 수 있으므로 시험 자료만 사용하세요. 기존 Relay의 데이터, 로그인 등록, 프로토콜을 인계하지 않습니다.

데이터 폴더의 relay-desktop.lock은 앱이 종료되면 잠금이 풀립니다. 파일은 지울 필요가 없습니다.

시험 로그인은 기본적으로 꺼져 있습니다. 봇 또는 서버 설정에서 켠 뒤 앱을 종료하고 압축 해제 폴더에서 `powershell -NoProfile -ExecutionPolicy Bypass -File .\start-preview.ps1 -Login`을 실행하면 트레이에서 시작합니다. 끄면 로그인 실행은 서버를 시작하지 않고 끝납니다. 실제 Windows 시작 프로그램은 바꾸지 않습니다.

## 개발 환경에서 실행

Windows x64, WebView2, Rust와 Windows 링커, Node와 저장소의 npm 의존성이 필요합니다. 루트 PowerShell에서 실행합니다.

```powershell
npm run build
cargo build --locked --manifest-path desktop-tauri/Cargo.toml
powershell -NoProfile -File desktop-tauri/package-preview.ps1
node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs --startup
```

## Windows 설치·제거 시험

`npm run dist -w @relay/desktop`으로 설치 파일을 만든 뒤 저장소 루트에서 별도 PowerShell 프로세스로 실행합니다. NSIS 3가 필요합니다. 선택 인자 `-PreviousCli`에 이전 버전의 CLI를 지정하면 파일 잠금 중에 CLI가 교체되지 않는지도 비교합니다.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File desktop-tauri/trial-setup.ps1 -PreviousCli .local/previous-relay.exe
```

시험은 설치 경로, 시작 메뉴 링크, 레지스트리와 사용자 홈을 임시 위치로 바꾸고 그 자리에서 만든 시험 키를 넣어 Setup을 다시 컴파일합니다. 서명된 목록이 없거나 목록에 없는 파일이면 설치된 것을 바꾸지 않는지도 봅니다. PATH와 프로토콜 등록은 생략합니다. 실제 배포 EXE를 사용자 계정에 설치하는 시험은 별도입니다.

## 운영 앱과 시험 앱을 함께 띄우는 시험

`npm run build`와 release 빌드를 마친 뒤 실행합니다. 임시 사용자 폴더에 설치본과 시험 환경을 만들고 두 앱을 숨은 데스크톱에 함께 띄워, 시험 앱을 설치·열기·직접 실행·닫기·삭제하는 동안 운영 쪽 프로세스와 파일, 자동 실행, 링크 등록이 그대로인지 봅니다.

```powershell
cargo build --locked --release --manifest-path desktop-tauri/Cargo.toml
npm run test:stage -w @relay/desktop
```

앱은 실행 파일 옆의 `relay-environment.json`(설치 표식)을 읽어 운영·시험·개발 빌드를 구분합니다. 시험 환경의 구조와 명령은 루트 [README](../README.md#시험-환경)에 있습니다.

## 서버 교체 시험

루트에서 위의 빌드를 마친 뒤 다음 명령을 실행합니다. 두 번째 명령의 마지막 인자는 이전 버전의 CLI 실행 파일 경로입니다. 임시 복사본을 새 빌드로 교체하며 운영 데이터와 설치된 CLI는 변경하지 않습니다.

```powershell
node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs --runtime
node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs --live-update .local/previous-relay.exe
```

## 저장 요청 확인

데스크톱에서는 메모·업무·일정·블루프린트·계산 기록의 저장 요청 원본을 해당 웹 프로필의 localStorage에 보관합니다. 서버와 대조되지 않은 기록은 일반 대기열이 비어도 인계와 저장 모드 변경을 막습니다. 저장 공간 부족으로 사본을 만들 수 없으면 해당 요청을 보내지 않습니다.

**설정 → 저장소 → 서버와 대조**에서 서버에 반영된 기록을 정리할 수 있습니다. 대조 작업은 데이터를 다시 보내지 않습니다. 남은 원본은 필요한 내용을 복사한 뒤 직접 확인 기록을 삭제할 수 있습니다. 일반 대기열에 남아 있는 요청은 기존 규칙대로 처리합니다.

## 독바 아이콘과 폴더 메뉴

독바의 앱과 파일은 우클릭으로 기존 폴더나 새 폴더에 넣습니다. 열린 폴더에서는 항목을 꺼내거나 다른 폴더로 옮깁니다. 최상위는 40개, 각 그룹은 60개까지 저장합니다. 제한을 넘는 변경은 전체를 보류합니다.

Windows 아이콘은 창 없는 Rust 보조 프로세스에서 읽습니다. 핀 그림은 시험 데이터의 `preview-icons`에 경로·수정 시각·파일 크기·요청 크기로 구분해 저장합니다. 요청이 12초 안에 끝나지 않으면 보조 프로세스를 종료하고, 20초 동안 요청이 없을 때도 종료합니다. 추출에 실패하면 기본 그림을 유지합니다.

PC 폴더는 폴더를 먼저 정렬하고 한국어 숫자 순서로 최대 300개까지 표시합니다. 숨김 이름과 임시 파일, desktop.ini, thumbs.db는 제외합니다. 폴더 창을 닫거나 탐색하면 이전 목록의 늦은 그림과 열기 요청을 무시합니다.

## 트레이와 작업 완료 알림

같은 Preview 압축 배포판을 다시 실행하거나 트레이 아이콘을 두 번 누르면 현재 모드에 따라 통합 화면 또는 독바가 표시됩니다. 최초 설정 중 다시 실행하면 설정 창을 표시합니다. 로그인이나 숨김 실행이 중복되면 기존 창 상태를 유지합니다. 트레이 오른쪽 메뉴에서 앱 실행, 화면 전환, 독바 설정, 창 위치 초기화, 포트 변경, 직접 시작한 시험 서버 재시작, 종료를 선택할 수 있습니다.

본 창을 불러오지 못하면 서버가 정상인지 확인하고 한 번 다시 시도합니다. 또 실패하면 서버 설정에서 연결 상태를 확인한 뒤 **Relay 열기**를 누르세요. 자동 재기동 때 다른 프로그램이 포트를 사용 중이었다면 해당 프로그램이 포트를 반환한 뒤 Preview를 다시 실행하세요. 외부에서 시작한 서버는 직접 다시 시작해야 합니다.

서버 설정에서 **Preview를 종료해도 직접 시작한 서버 유지**를 켜면 정상 종료 후에도 같은 서버에 연결할 수 있습니다. 기본값은 꺼짐입니다. 트레이로 숨기면 설정과 관계없이 계속 실행합니다. 비정상 종료 시 직접 시작한 서버는 Windows가 정리합니다.

진행 중인 채팅 답변이나 대기·실행 중인 봇 작업이 있으면 Preview는 소유 서버 종료, 재시작, 포트·저장 모드 변경과 프로필 인계를 보류합니다. 답변이 끝난 뒤 다시 요청하세요. 외부 서버를 사용하거나 서버 유지가 켜져 있으면 서버를 남기고 창을 닫을 수 있습니다.

1.57.0부터 서버는 상태 응답의 `Relay-Activity` 헤더에 `idle`, `busy`, `unknown` 중 하나만 표시합니다. `relay web --reload`는 작업 중이거나 상태를 읽지 못하면 교체를 보류합니다. 3.39.1부터는 다시 떠도 끊기는 일이 없으면 `Relay-Restart: safe`를 함께 알립니다. 봇은 서버와 떨어져 돌고 다시 뜬 서버가 이어 읽으므로, 설치기와 직접 누른 업데이트는 이 값이 있으면 봇이 작업 중이어도 교체합니다. Git 실행이나 보내는 중인 메시지가 있으면 `hold`를 알리고 교체를 보류합니다. 헤더가 없는 구버전은 기존 방식으로 동작하므로 교체 전에 직접 답변 상태를 확인해야 합니다. 수동 `relay web --close`는 명시적인 종료 명령입니다.

남겨 둔 서버는 다음 실행부터 외부 서버로 취급합니다. 설정을 꺼도 외부 서버는 종료하지 않습니다. 직접 정리하려면 설정 화면에서 시험 포트와 데이터 폴더를 확인하고 Preview 종료 후 데이터 폴더의 상위 폴더에서 `.\relay.exe web --close --port <시험 포트> --data-dir .\data`를 실행하세요.

별도 앱 창과 독바 설정창은 Windows에 아크릴 배경을 요청합니다. Windows가 아크릴을 받아들이고도 단색으로 칠하는지 화면 가장자리의 4픽셀짜리 시험 창으로 확인합니다. 단색이면 아크릴과 시스템 배경을 걷고 뒤쪽 창을 흐림 없이 비춥니다. 바탕화면 파일을 읽지 않습니다. 10분이 지난 뒤 창에 초점이 오면 다시 확인합니다. 설정에서 「Relay 배경」을 고른 경우에만 앱 배경을 표시합니다. `trial.mjs --desktop-glass`는 단색 판정을 흉내 내고 WebView의 투명도를 검사합니다. 본 창은 화면의 테마 색상을 제목 표시줄에 반영합니다.

시험 실행 인자 `--hidden`은 트레이가 준비되면 본 창을 숨깁니다. 분리 모드에서는 독바를 유지합니다. 로그인 시 자동 실행을 등록하지 않습니다.

본 창과 독바가 같은 완료 목록을 보내면 Rust가 최근 ID 1,024개를 기준으로 중복을 거릅니다. 처음 받은 목록은 알리지 않습니다. Windows 알림을 클릭하면 통합 화면에서는 본 창으로, 분리 모드에서는 블루프린트 창으로 전달합니다.

격리 시험에서는 실제 트레이 아이콘과 알림을 표시하지 않습니다. 아래 두 명령은 Windows 클릭 메시지를 모의합니다.

```powershell
node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs --inbox
node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs --hidden-inbox
```

## CLI 교체 중단 시험

기능 확인 옵션이 없던 1.37.0의 신뢰할 수 있는 빌드 복사본을 아래 명령의 마지막 인자로 사용합니다. Preview 빌드 시점의 dist/relay.exe 해시를 고정하므로 CLI를 다시 빌드하면 cargo build도 다시 실행합니다.

```powershell
node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/maintenance.mjs .local/preview-before-1.38.exe
```

- 서버 설정에서 훅이나 스킬을 다시 설치하면 임시 시험 폴더의 `integrations`를 사용자 홈으로 사용합니다. 훅 실행용 파일은 시험 CLI 옆에 둡니다. 기존 스킬 내용이 다르면 강제로 덮어쓰지 않고 해당 호스트와 스킬 이름을 표시합니다.
일반 시작에서는 설치된 시험 CLI에 `version --json --capabilities`를 요청합니다. 서버 상태, Preview 브리지, 원격 표준 입력의 지원 여부와 실제 서버의 버전·빌드를 대조합니다. CLI가 없거나 호환되지 않으면 관리 명령이 없는 안내 창을 표시합니다.

실행기가 임시 폴더에 한해 `--trial-install`을 지정하면 교체 또는 중단된 작업의 복구를 실행합니다. relay-preview-cli.json에 진행 단계를 기록합니다. 기존 CLI·데스크톱·인계 저널은 읽기만 합니다. 시험용 설치는 PATH, 프로토콜, 훅, 자동 시작을 등록하지 않습니다.

## 시험 환경

GNU 빌드에서는 MinGW-w64의 gcc와 windres가 필요합니다. 이 PC에서 검증한 설정은 다음과 같습니다. 위 명령을 실행하기 전에 같은 PowerShell에서 적용합니다. WebView2Loader.dll은 빌드 결과 옆에 둡니다.

```powershell
$env:Path = "$PWD\.local\mingw64\bin;$env:Path"
$env:RUSTUP_TOOLCHAIN = "1.95.0-x86_64-pc-windows-gnu"
$env:CARGO_PROFILE_DEV_DEBUG = "0"
```

- 시험은 숨김 데스크톱에서만 실행합니다. CLI 복사본과 임시 데이터 폴더를 만들고 포트, PID, 저장소, 앱 버전을 확인한 뒤 창을 엽니다. 시험 종료 시 실행한 자식만 닫습니다.
- WebView2의 CDP 연결은 시험 실행기에만 있습니다. 세 창에서 남긴 performance.mark의 추적 PID와 공유 저장값을 확인합니다. Windows 입력 영역은 GetWindowRgn과 WindowFromPoint로 확인합니다.
- 독바와 설정 창은 WebView2 파일 객체 또는 Windows 선택 창으로 파일을 받습니다. 시험 데이터의 `preview-dock.json`에 순서와 폴더 구성을 저장합니다. 같은 시험 데이터로 다시 실행하면 복원되며 시험 실행기가 임시 폴더를 정리하면 함께 삭제됩니다.
- 일반 파일은 원본을 참조하고, 폴더를 가리키는 .lnk는 대상 폴더를 탐색합니다. 그 외 .lnk와 .url은 `dock-links`에 복사하며 HTTP(S) 링크는 .url로 만듭니다. 핀 저장 시 임시 목록을 다시 읽고 ID·그룹·대상을 비교합니다. 직전 목록은 `preview-dock.previous.json`에 남기고 현재 목록과 직전 목록 모두에서 빠진 관리 사본만 정리합니다. 백업 교체가 잠기면 `preview-dock.recovery.json`을 남기고 다음 저장 전에 백업 교체를 다시 시도합니다.
- 폴더 창은 이름과 종류를 받아 표시하고 선택한 순번을 Rust에 보냅니다. 파일을 누르면 Windows 연결 프로그램이 실행되므로 신뢰하는 항목만 여세요. 다중 파일과 URL 드롭 경계 시험은 `node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs --drop-limits`로 실행합니다. 독바 재시작 시험은 `node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs --pins`로 실행합니다.
- 3단계에서 앱 창 위치와 독바 설정을 시험 데이터의 `preview-windows.json`에 저장합니다. 독바 분리 모드로 바꾸면 본 창을 숨기고 통합 화면을 선택하면 다시 표시합니다. 앱 창을 닫을 때 웹 화면의 미저장 확인을 먼저 거칩니다.
- 실행기가 RELAY_TRIAL_SETUP을 지정하면 서버 없이 초기 설정 창을 엽니다. 빈 포트를 확인하고 임시 폴더에 설정을 새로 만든 뒤 서버를 시작합니다. 서버 기동에 실패하면 같은 창에서 동일 설정으로 다시 시도할 수 있습니다.
- 실행기가 루프백 시험 서버를 지정한 경우 서버 설정의 **저장 모드와 자료 이관**에서 직접 구동한 서버의 저장 모드를 바꿀 수 있습니다. 원격 전환 시 기기를 등록하고 설정을 저장한 뒤 서버를 재시작합니다. 전환만으로 자료를 보내지 않습니다. 별도 저장소 설정이 있으면 전환을 차단합니다.
- **이관 미리 보기**는 세션·이력·메모·계산·이미지 건수를 읽습니다. 전송 버튼을 누르면 설정과 건수를 다시 대조한 뒤 CLI 이관을 실행합니다. 건수가 같은 내용 변경까지 감지하지는 않습니다. 10분 초과, 응답 유실 등으로 결과가 불분명하면 시험 데이터 폴더의 `migration.pending`이 재전송을 차단합니다. 원격 반영 여부를 확인하기 전에는 이 파일을 지우지 마세요.
- 원격 시험은 실행기가 RELAY_TRIAL_REMOTE_PORT로 지정한 루프백 주소에서만 진행합니다. 임시 NestJS/PGlite 서버에서 발급한 시험용 인증값을 사용합니다. 기기 등록은 연결 확인 때 이루어지며 설정 저장과 구분됩니다. 운영 계정이나 기존 DB를 사용하지 마세요.
- CLI의 `relay remote test --stdin`은 url, token, deviceName을 담은 JSON 객체를 표준 입력에서 읽습니다. 지정한 서버에 기기를 등록하며 기존 설정을 읽거나 수정하지 않습니다. --url, --token 옵션과 함께 쓸 수 없습니다.
- 서버가 종료되면 창과 서버 간 통신을 차단하고 3초 뒤 한 번 재확인합니다. 직접 실행한 서버만 빈 포트에서 재시작합니다. 외부 서버는 조건이 맞을 때만 연결하며 앱 종료 시 그대로 둡니다.
- 본 창에서 Ctrl+Shift+쉼표를 누르면 서버 설정 창이 열립니다. 연결 상태와 버전, 저장 모드를 확인하고 시험 데이터와 로그 폴더를 열 수 있습니다. 직접 시작한 서버는 재시작하고 외부 서버는 재연결합니다. 원격 시험 모드에서는 전송 대기·실패 건수를 확인하고 대기 항목을 다시 보낼 수 있습니다.
- 직접 시작한 로컬 시험 서버만 포트를 변경할 수 있습니다. 기존 창의 입력을 잠그고 허용된 화면 설정과 채팅 초안을 복사합니다. 미분류 키와 이전 메모 백업은 원본에 남깁니다. 미전송 항목, 계정 정보, 손상된 초안, 별도 데이터베이스 또는 대상 주소에 기존 자료가 있으면 전환을 보류합니다.
- 배경 이미지는 기존 ID와 파일 이름, 등록 시각을 유지합니다. 새 주소의 IndexedDB에서 내용을 다시 읽어 SHA-256을 대조한 뒤 배경 선택값을 적용합니다. 새 창이 준비되면 원본 변경 여부를 확인하고 포트를 저장합니다. 이 경로는 같은 시험 프로필 안에서만 동작합니다. Electron 프로필의 자동 이전은 지원하지 않습니다.
- 기본 설치, 프로토콜, 자동 시작, 실제 사용자 자료와 원격 연결은 전환하지 않습니다. 시험은 WebView2에 파일과 URL을 주입합니다. 탐색기나 브라우저에서 직접 끌어 놓는 사용자 시험과 구분합니다.
