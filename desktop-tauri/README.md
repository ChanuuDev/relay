# Relay Preview Windows 시험

설계 묶음 1.4의 1단계입니다. [시험 목록](cases.md)은 메모 03의 항목이며, 실행 결과는 별도로 기록합니다. Tauri의 제품 버전은 루트 package.json에서 읽습니다. Cargo 패키지는 배포하지 않습니다.

## 실행

Windows x64, WebView2, Rust와 Windows 링커, Node와 저장소의 npm 의존성이 필요합니다. 루트 PowerShell에서 실행합니다.

```powershell
npm run build
cargo test --locked --manifest-path desktop-tauri/Cargo.toml
cargo build --locked --manifest-path desktop-tauri/Cargo.toml
node_modules/.bin/bun.cmd scripts/full-speed.ts node desktop-tauri/trial.mjs
```

GNU 빌드에서는 MinGW-w64의 gcc와 windres가 필요합니다. 이 PC에서 검증한 설정은 다음과 같습니다. 위 명령을 실행하기 전에 같은 PowerShell에서 적용합니다. WebView2Loader.dll은 빌드 결과 옆에 둡니다.

```powershell
$env:Path = "$PWD\.local\mingw64\bin;$env:Path"
$env:RUSTUP_TOOLCHAIN = "1.95.0-x86_64-pc-windows-gnu"
$env:CARGO_PROFILE_DEV_DEBUG = "0"
```

- 시험은 숨김 데스크톱에서만 실행합니다. CLI 복사본과 임시 데이터 폴더를 만들고 포트, PID, 저장소, 앱 버전을 확인한 뒤 창을 엽니다. 시험 종료 시 실행한 자식만 닫습니다.
- WebView2의 CDP 연결은 시험 실행기에만 있습니다. 세 창에서 남긴 performance.mark의 추적 PID와 공유 저장값을 확인합니다. Windows 입력 영역은 GetWindowRgn과 WindowFromPoint로 확인합니다.
- 독바와 설정 창에서 파일 경로는 WebView2 파일 객체로 받습니다. UI에 표시되는 값은 이름과 ID입니다. 시험용 핀은 메모리에만 둡니다. 실제 바로가기 실행과 설정 저장은 지원하지 않습니다.
- 기본 설치, 프로토콜, 자동 시작, 실제 사용자 자료와 원격 연결은 전환하지 않습니다. 시험은 WebView2에 파일과 URL을 주입합니다. 탐색기나 브라우저에서 직접 끌어 놓는 사용자 시험과 구분합니다.
