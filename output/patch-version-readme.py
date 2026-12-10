import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('README.md')
P.rep('''Electron 앱과 제목 표시줄 변경은 최신 **Setup EXE**로 업데이트하면 반영됩니다. CLI 업데이트에는 `installer/install.cmd`를 사용합니다.''',
      '''Electron 앱과 제목 표시줄 변경은 최신 **Setup EXE**로 업데이트하면 반영됩니다. CLI 업데이트에는 `installer/install.cmd`를 사용합니다. 앱은 켤 때 동봉한 `relay.exe`가 설치된 것보다 **나중에 빌드된 경우에만** CLI를 바꿉니다(`relay version --json`의 빌드 시각으로 비교). 그래서 소스에서 `install-cli.ps1`로 더 새 CLI를 설치한 뒤 옛 Setup EXE로 설치한 앱을 켜도 CLI가 되돌아가지 않습니다.''')
P.rep('''| `relay install-hooks [--bin-dir <경로>]` |''', '''| `relay version` | 실행 파일의 버전·커밋·빌드 시각. `--json`이면 `{ version, revision, builtAt }`(소스 실행은 `null`) |
| `relay install-hooks [--bin-dir <경로>]` |''')
P.save()
