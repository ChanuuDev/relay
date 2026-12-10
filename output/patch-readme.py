import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('README.md')
P.rep('''| **메모** | 생각과 할 일을 Markdown으로 쓰고, 폴더와 하위 폴더로 정리하고, 검색·내보내기·가져오기를 합니다. |''',
      '''| **메모** | 생각과 할 일을 Markdown으로 쓰고, 그림을 붙여 넣거나 Mermaid 다이어그램을 그리며, 폴더와 하위 폴더로 정리하고, 검색·내보내기·가져오기를 합니다. |''')
P.rep('''- **서식 / Markdown 전환**: 서식 도구와 Markdown 입력을 함께 지원하며 원문을 직접 고칠 수 있습니다.
''', '''- **서식 / Markdown 전환**: 서식 도구와 Markdown 입력을 함께 지원하며 원문을 직접 고칠 수 있습니다.
- **그림 넣기**: 화면 캡처나 복사한 그림을 `Ctrl+V`로 바로 붙여 넣거나, 파일을 끌어 놓거나, 서식 도구의 그림 단추로 고릅니다. PNG·JPEG·GIF·WebP·AVIF는 그대로, BMP·SVG는 PNG로 바꿔 장당 10MB까지 Relay DB에 저장하고, 본문에는 `![](/api/v1/notes/images/<id>)` 한 줄만 남습니다. 같은 그림은 한 번만 저장되고, 30일 넘게 어느 메모에도 쓰이지 않은 그림은 서버를 켤 때 정리됩니다. 엑셀·워드처럼 글과 그림을 함께 복사하면 글을 붙입니다.
- **Mermaid 다이어그램**: 서식 도구의 다이어그램 단추를 누르거나 ```` ```mermaid ```` 코드 블록을 쓰면 흐름도·시퀀스·간트 등을 그림으로 보여 줍니다. 다이어그램을 누르면 아래에 코드가 열리고 고치는 대로 다시 그리며, `Esc`로 닫습니다. 원문은 코드 블록 그대로라 Markdown 보기·내려받기에서도 같습니다. 다이어그램 도구(약 5MB)는 다이어그램을 처음 그릴 때만 불러옵니다.
''')
P.rep('''- **파일로 보관**: 개별 메모는 `.md`로 내려받고, 전체 메모·폴더는 JSON으로 내보내 다른 PC나 저장소에 가져옵니다.''',
      '''- **파일로 보관**: 개별 메모는 `.md`로 내려받고, 전체 메모·폴더는 메모가 쓰는 그림과 함께 JSON으로 내보내 다른 PC나 저장소에 가져옵니다.''')
P.rep('''| 메모·폴더·계산 이력 | Relay DB. 세션 보관 기간과 별개로 유지되며 계산 이력은 최근 500개 보관 |''',
      '''| 메모·폴더·메모 그림·계산 이력 | Relay DB. 세션 보관 기간과 별개로 유지되며 계산 이력은 최근 500개, 어느 메모도 쓰지 않는 그림은 30일 보관 |''')
P.rep('''| `GET /api/v1/notes/export` · `POST /api/v1/notes/import` | 메모·폴더 내보내기·합치기 |''',
      '''| `GET /api/v1/notes/export` · `POST /api/v1/notes/import` | 메모·폴더(쓰는 그림 포함) 내보내기·합치기 |
| `POST /api/v1/notes/images` · `GET /api/v1/notes/images/:id` | 메모 그림 올리기(`{ "data": base64 }`, 장당 10MB)·보기. `id`는 내용의 sha256 |''')
P.save()

P = Patch('src/web/lib/notes.ts')
P.rep('''/** 제목·본문·폴더 이름에서 찾는다. 대소문자는 가리지 않는다. */
export function search(items: Items, query: string): Item[] {
  const needle = query.trim().toLocaleLowerCase("ko-KR");
  if (!needle) return [];
  const hit = (text: string) => text.toLocaleLowerCase("ko-KR").includes(needle);''', '''/** 본문에 남는 그림 주소. 검색어가 주소나 해시에 걸리지 않도록 찾기 전에 걷어 낸다. */
const IMAGE_URL = /\\/api\\/v1\\/notes\\/images\\/[0-9a-f]{64}/g;
/** 제목·본문·폴더 이름에서 찾는다. 대소문자는 가리지 않는다. */
export function search(items: Items, query: string): Item[] {
  const needle = query.trim().toLocaleLowerCase("ko-KR");
  if (!needle) return [];
  const hit = (text: string) => (text.includes("/api/v1/notes/images/") ? text.replace(IMAGE_URL, "") : text).toLocaleLowerCase("ko-KR").includes(needle);''')
P.save()
