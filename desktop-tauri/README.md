# Relay Preview Windows 시험

설계 묶음 1.4의 1단계 시험 앱에 2단계의 서버 관리, 로컬·원격 초기 설정과 CLI 호환 검사를 적용했습니다. [시험 목록](cases.md)은 메모 03의 항목이며, [실행 결과](results.md)는 별도로 기록합니다. Tauri의 제품 버전은 루트 package.json에서 읽습니다. Cargo 패키지는 배포하지 않습니다.

## Windows 독립 시험 패키지

`installer/Relay-Preview-<버전>-win-x64.zip`을 쓰기 가능한 새 폴더에 풀고 `start-preview.cmd`를 실행합니다. Windows x64와 WebView2가 필요합니다. 최초 실행 시 임시 폴더에 동봉된 CLI를 설치하고 로컬 서버 설정을 엽니다. 기본 실행은 본 창과 독바만 준비합니다. 다섯 창을 동시에 여는 개발 시험은 실행기가 `RELAY_TRIAL_FIVE_WINDOWS`를 지정합니다.

같은 압축 해제 폴더에서 다시 실행하면 `trial-id.txt`가 가리키는 임시 폴더의 설정과 WebView2 프로필을 재사용합니다. 임시 파일 정리로 삭제될 수 있으므로 시험 자료만 사용하세요. 기존 Relay의 데이터, 로그인 등록, 프로토콜을 인계하지 않습니다.

시험 로그인은 기본적으로 꺼져 있습니다. 봇 또는 서버 설정에서 켠 뒤 앱을 종료하고 압축 해제 폴더에서 `powershell -NoProfile -ExecutionPolicy Bypass -File .\start-preview.ps1 -Login`을 실행하면 트레이에서 시작합니다. 끄면 로그인 실행은 서버를 시작하지 않고 끝납니다. 실제 Windows 시작 프로그램은 바꾸지 않습니다.

## 개발 환경에서 실행

Windows x64, WebView2, Rust와 Windows 링커, Node와 저장소의 npm 의존성이 필요합니다. 루트 PowerShell에서 실행합니다.

```powershell
npm run build
cargo build --locked --manifest-path desktop-tauri/Cargo.toml
powershell -NoProfile -File desktop-tauri/package-preview.ps1
node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs --startup
```

## Electron 시험 프로필에서 최초 인계

개발 빌드에서 `node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs --handoff`를 실행합니다. 숨김 데스크톱에서 합성 자료를 가진 임시 Electron 프로필과 비어 있는 WebView2 프로필을 같은 로컬 시험 서버에 연결합니다. 설치된 Electron 앱의 데이터는 열지 않습니다. 이 도구는 개발 저장소에만 있고 독립 시험 ZIP은 기존 앱에서 자료를 가져오지 않습니다.

- `handoff/export.cjs`는 같은 시험 폴더의 Electron 프로필에서 허용된 설정, 채팅 초안과 이미지 원본을 읽어 표준 입력으로 전달합니다. 미전송 자료나 계정 저장소가 있으면 중단합니다. 이미지 합계는 48 MiB, 인코딩한 전체 묶음은 80 MiB까지 지원합니다.
- `--trial-handoff`는 사용자 계정 범위의 Windows DPAPI로 내용을 보호하고 다시 읽어 대조한 뒤 `preview-transfer.bin`을 확정합니다. 배경을 먼저 복원하고 선택값을 마지막에 적용합니다. 기존 자료가 있는 대상은 덮어쓰지 않습니다.
- 진행 중인 묶음은 일반 실행과 새 인계를 차단합니다. 같은 시험 폴더·포트·서버 프로세스에서 `--trial-resume`을 사용하면 이미 반영한 항목은 대조하고 빠진 값만 채웁니다. 완료 후 암호화된 파일 이름을 `preview-transfer.done`으로 바꿔 재적용을 막습니다. 서버가 바뀌거나 대상이 수정된 경우 자동으로 이어가지 않습니다.

## 시험 프로필 복귀

개발 환경에서 `node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs --return`으로 합성 자료를 사용한 왕복 인계를 실행합니다. 내보내기 도구의 `--return`은 Tauri의 `--trial-return`과 전용 파이프로 통신합니다. 최초 인계와 같은 Windows 사용자, 임시 폴더, 서버 프로세스와 포트가 필요합니다.

- 최초 인계본과 두 프로필의 현재 값을 비교합니다. 설정은 키, 초안은 대화 ID, 배경은 이미지 ID 단위로 한쪽의 변경이나 같은 변경만 반영합니다. 서로 다르게 수정하거나 수정과 삭제가 겹치면 자동 복귀를 멈춥니다. 별도 충돌 선택 화면은 없습니다.
- 복귀 결과가 초안 60개, 이미지 20개 또는 이미지 합계 48 MiB를 넘거나 30일이 지난 초안이 있으면 임의로 제외하지 않고 보류합니다. 종료 코드 5는 충돌 또는 재적용, 8은 초안 만료, 9는 용량·건수 초과입니다.
- 쓰기 전에 Electron 대상 자료와 Tauri 원본의 무결성 값을 암호화해 `preview-return.bin`에 보관합니다. 중단 후에는 같은 명령으로 재개합니다. 원본이 바뀌거나 대상에 예상하지 않은 변경이 있으면 덮어쓰지 않습니다. Electron에서 복원 결과를 확인하면 `preview-return.done`으로 확정합니다. 현재 한 시험 폴더에서 최초 인계와 복귀를 한 차례씩 지원합니다.

## 독바 아이콘과 폴더 메뉴

독바의 앱과 파일은 우클릭으로 기존 폴더나 새 폴더에 넣습니다. 열린 폴더에서는 항목을 꺼내거나 다른 폴더로 옮깁니다. 최상위는 40개, 각 그룹은 60개까지 저장합니다. 제한을 넘는 변경은 전체를 보류합니다.

Windows 아이콘은 창 없는 Rust 보조 프로세스에서 읽습니다. 핀 그림은 시험 데이터의 `preview-icons`에 경로·수정 시각·파일 크기·요청 크기로 구분해 저장합니다. 요청이 12초 안에 끝나지 않으면 보조 프로세스를 종료하고, 20초 동안 요청이 없을 때도 종료합니다. 추출에 실패하면 기본 그림을 유지합니다.

PC 폴더는 폴더를 먼저 정렬하고 한국어 숫자 순서로 최대 300개까지 표시합니다. 숨김 이름과 임시 파일, desktop.ini, thumbs.db는 제외합니다. 폴더 창을 닫거나 탐색하면 이전 목록의 늦은 그림과 열기 요청을 무시합니다.

## 트레이와 작업 완료 알림

Windows 시험 앱의 트레이 아이콘을 두 번 누르면 본 창이 열립니다. 오른쪽 메뉴에서 앱 실행, 화면 전환, 독바 설정, 창 위치 초기화, 포트 변경, 직접 시작한 시험 서버 재시작, 종료를 선택할 수 있습니다. 통합 화면을 닫을 때 트레이로 보낼지도 여기서 바꿉니다.

별도 앱 창과 독바 설정창은 Windows 11 22H2 이상에서 아크릴 배경을 요청합니다. Windows에서 적용을 확인한 경우에만 웹 배경을 투명하게 바꿉니다. 본 창은 화면의 테마 색상을 제목 표시줄에 반영합니다.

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
- 일반 파일은 원본을 참조하고, 폴더를 가리키는 .lnk는 대상 폴더를 탐색합니다. 그 외 .lnk와 .url은 `dock-links`에 복사하며 HTTP(S) 링크는 .url로 만듭니다. 핀 삭제 시 관리하는 복사본만 지웁니다.
- 폴더 창은 이름과 종류를 받아 표시하고 선택한 순번을 Rust에 보냅니다. 파일을 누르면 Windows 연결 프로그램이 실행되므로 신뢰하는 항목만 여세요. 독바 재시작 시험은 `node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs --pins`로 실행합니다.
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
