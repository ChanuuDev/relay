import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('src/web/lib/notes.ts')
P.rep('''import { create } from "zustand";
''', '''import { create } from "zustand";
import { labelOf as coreLabel, memoReference, plainLine } from "@relay/core";
''')
start = P.text.index('/** 글로 보이지 않는 줄: 코드 울타리, 구분선, 표 구분 줄. */')
end = P.text.index('/** 메모 카드의 미리 보기(서식 기호 없이).')
P.text = P.text[:start] + '''// 이름 규칙과 「메모 ID 복사」 문구는 `relay memo` CLI와 같이 쓰므로 공용 코어에 있다.
export { memoReference, plainLine };
/** 트리와 카드에 보일 이름. 메모는 제목이 없으면 본문 첫 줄을 쓴다. */
export const labelOf: (item: Item) => string = coreLabel;
''' + P.text[end:]
P.save()
