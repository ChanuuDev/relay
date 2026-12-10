import sys
sys.path.insert(0, 'output')
from patchlib import Patch
P = Patch('src/web/lib/note-images.ts')
P.rep('''  `그림${count > 1 ? " 일부" : ""}를 넣지 못했습니다: ${error instanceof Error ? error.message : "알 수 없는 오류입니다."}`;''',
      '''  `${count > 1 ? "그림 일부를" : "그림을"} 넣지 못했습니다: ${error instanceof Error ? error.message : "알 수 없는 오류입니다."}`;''')
P.save()
