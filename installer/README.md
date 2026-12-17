# 설치 파일

이 폴더에는 **공개한 운영 버전**의 파일만 둡니다. 저장소 루트에서 아래 명령을 실행하면 지금 운영 버전의 파일을 받아 서명된 목록의 해시와 대조합니다. GitHub CLI(`gh`)에 로그인되어 있어야 합니다.

```powershell
node_modules/.bin/bun.cmd scripts/release/manage.ts pull --production
```

- `Relay-Setup-<버전>.exe`: Windows용 Tauri 앱 설치 파일입니다. CLI도 함께 설치합니다.
- `relay.exe`: CLI와 로컬 웹 서버가 들어 있는 단독 실행 파일입니다.
- `install.cmd`: 같은 폴더의 CLI를 설치합니다. 훅·스킬·Windows 프로토콜도 등록합니다.
- `install-cli.ps1`·`release-gate.ps1`·`release-keys.json`: `install.cmd`가 쓰는 스크립트와 공개키입니다. `relay.exe`와 같은 폴더에 두세요.

작업을 저장하고 기존 Relay 앱을 트레이에서 종료한 뒤 Setup EXE를 실행하세요. 앱을 제거해도 CLI와 데이터는 남습니다. 실행 파일과 설치 스크립트는 Git에 넣지 않습니다.

## 이미 설치된 Relay를 바꿀 때

Setup EXE는 자기 안의 파일이 공개된 운영 버전인지 서명된 목록으로 확인한 뒤에만 설치된 Relay를 바꿉니다. 목록을 받을 수 없거나 공개하지 않은 빌드면 아무것도 바꾸지 않고 끝납니다. 처음 설치하는 PC에서는 이 확인을 하지 않습니다. CLI만 바꿀 때는 목록을 함께 줍니다.

```powershell
.\relay.exe release fetch --out releases.json
.\install-cli.ps1 -Force -Release .\releases.json
```

설치는 독립 PowerShell 프로세스가 맡아 새 CLI를 준비하고 기존 웹 서버의 포트와 저장소를 확인합니다. 교체 뒤 버전·빌드·저장소 확인이 실패하면 이전 실행 파일로 되돌립니다. 도중에 PC가 꺼졌다면 같은 설치 명령을 다시 실행하세요. 설치 폴더의 `relay-update.json`에 마지막 상태가 남습니다. 실행 파일 복구는 데이터베이스 변경을 되돌리지 않습니다.

## 설치 파일 만들기

배포할 파일은 CI의 `candidate` 작업이 만듭니다. 이 PC에서 만들어 보려면 Rust Windows 빌드 환경과 NSIS 3(`makensis.exe`를 PATH에 두거나 `MAKENSIS`로 지정)를 준비하고, 루트에서 `npm run build` 후 `npm run dist -w @relay/desktop`을 실행합니다. 결과는 빌드마다 따로 `dist/candidates/<버전>-<커밋>/`에 모이며 이 폴더를 바꾸지 않습니다.
