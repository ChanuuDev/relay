import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('AGENTS.md')
P.rep('''이 저장소에서 작업 단위를 끝내면 사용자에게 따로 묻지 않고 **검증 → 커밋 → 다시 설치 → 푸시**까지 무조건 수행한다. 문서만 바꾼 작업도 같다. 재설치나 푸시를 건너뛴 채 작업을 끝냈다고 보고하지 않는다.''',
      '''이 저장소에서 작업 단위를 끝내면 사용자에게 따로 묻지 않고 **검증 → 커밋 → 다시 설치 → 설치 파일 갱신 → 푸시**까지 무조건 수행한다. 문서만 바꾼 작업도 같다. 재설치·설치 파일 갱신·푸시를 건너뛴 채 작업을 끝냈다고 보고하지 않는다.''')
P.rep('''4. **푸시**: `git push origin main`. 원격이 앞서 있으면 `git pull --rebase` 뒤 다시 검증하고 푸시한다. 강제 푸시는 하지 않는다.
5. **보고**: 커밋 해시, 설치와 서버 재시작 결과, 푸시 범위(`이전..이후`)를 짧게 알린다.''',
      '''4. **설치 파일 갱신**: 3단계와 같은 빌드로 `npm run dist -w @relay/desktop`을 실행해 `installer/`의 `Relay-Setup-<버전>.exe`·`relay.exe`·`install-cli.ps1`·`install.cmd`를 새로 만든다. 이 명령은 `relay.exe`를 다시 빌드하지 않고 `dist/relay.exe`를 담으므로, 끝나면 `installer/relay.exe`가 설치한 `~/.local/bin/relay.exe`와 같은 내용(해시)인지 확인한다. 설치된 Windows 앱은 다시 설치하지 않는다. 앱은 동봉한 `relay.exe`가 더 나중에 빌드됐을 때만 CLI를 바꾸므로 새 CLI를 되돌리지 않는다. `installer/`는 Git에서 제외한 배포물이라 커밋하지 않는다.
5. **푸시**: `git push origin main`. 원격이 앞서 있으면 `git pull --rebase` 뒤 다시 검증하고 푸시한다. 강제 푸시는 하지 않는다.
6. **보고**: 커밋 해시, 설치와 서버 재시작 결과, 설치 파일 갱신 결과, 푸시 범위(`이전..이후`)를 짧게 알린다.''')
P.save()
