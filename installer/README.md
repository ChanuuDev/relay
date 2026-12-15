# 설치 파일

Rust Windows 빌드 환경과 NSIS 3가 필요합니다. makensis.exe를 PATH에 추가하거나 MAKENSIS 환경 변수에 실행 파일 경로를 지정하세요. 저장소 루트에서 `npm run build` 후 `npm run dist -w @relay/desktop`을 실행하면 설치 배포물을 이 폴더에 모읍니다.

- `Relay-Setup-<버전>.exe`: Windows용 Tauri 앱 설치 파일입니다.
- `relay.exe`: CLI와 로컬 웹 서버가 들어 있는 단독 실행 파일입니다.
- `install.cmd`: 같은 폴더의 CLI를 설치합니다. 훅·스킬·Windows 프로토콜도 등록합니다.
- `install-cli.ps1`: PowerShell에서 설치 옵션을 지정할 때 사용합니다.

작업을 저장하고 기존 Relay 앱을 트레이에서 종료한 뒤 Setup EXE를 실행하세요. 앱 제거 시 CLI와 데이터는 보존합니다. CLI만 쓰려면 이 폴더의 `install.cmd`를 실행하세요. `relay.exe`와 설치 스크립트는 같은 폴더에 두세요.

실행 파일과 생성된 설치 스크립트는 Git에 넣지 않습니다. 개발·검증용 중간 산출물은 `dist/`에 남습니다.

## 실행 중인 Relay 갱신

기존 설치에 `install.cmd -Force`를 실행하면 독립 PowerShell 프로세스가 새 CLI를 준비하고 기존 웹 서버의 포트와 저장소를 확인합니다. 서비스 교체 후 버전·빌드·저장소 확인이 실패하면 이전 실행 파일로 되돌립니다. 도중에 PC가 꺼졌다면 데스크톱을 다시 열거나 같은 설치 명령을 다시 실행하세요. 복구가 끝나면 새 버전을 다시 설치할 수 있습니다. 설치 폴더의 `relay-update.json`에 마지막 상태가 남습니다. 실행 파일 복구는 데이터베이스 변경을 되돌리지 않습니다.

저장소에서 Windows 앱까지 갱신할 때는 CLI 설치 후 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/update-desktop.ps1 -Installer installer/Relay-Setup-<버전>.exe -Port <포트>`를 실행합니다. 내장 봇에서 실행하면 별도 프로세스가 인계받고 즉시 반환합니다. 진행 중인 봇이 모두 끝난 뒤 앱을 바꾸고 서버 상태를 확인합니다. 인계 후 설치 파일을 유지하고 설치 폴더의 `relay-desktop-update.json`에서 completed를 확인하세요.
