import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('tests/notes.spec.ts')
P.rep('''  "<p align=\\"center\\"><b>가운데</b></p>",
  "",
  "<!-- 숨은 주석 -->",''', '''  "<p align=\\"center\\"><b>가운데</b></p>",
  "",
  "<div align=\\"center\\">",
  "",
  "#### 감싼 제목",
  "",
  "</div>",
  "",
  "<!-- 숨은 주석 -->",''')
P.rep('''  await expect(prose.locator(".md-html-chip")).toHaveText("HTML 주석");''', '''  await expect(prose.locator(".md-html-chip")).toHaveText("HTML 주석");
  // <div align="center"> 안의 Markdown은 그 정렬을 따른다.
  await expect(prose.locator('.md-container-body[align="center"] h4')).toHaveText("감싼 제목");
  await expect.poll(() => prose.locator(".md-container-body h4").evaluate((node) => getComputedStyle(node).textAlign)).toBe("center");''')
P.rep('''"<p align=\\"center\\"><b>가운데</b></p>", "<!-- 숨은 주석 -->",''', '''"<p align=\\"center\\"><b>가운데</b></p>", "<div align=\\"center\\">\\n\\n#### 감싼 제목\\n\\n</div>", "<!-- 숨은 주석 -->",''')
P.save()

P = Patch('README.md')
P.rep('''| **메모** | 생각과 할 일을 Markdown으로 쓰고, 그림을 붙여 넣거나 Mermaid 다이어그램을 그리며, 폴더와 하위 폴더로 정리하고, 검색·내보내기·가져오기를 합니다. |''',
      '''| **메모** | 생각과 할 일을 GitHub Markdown으로 쓰고(표·수식·알림 상자·각주·접기·Mermaid·지도 등), 그림을 붙여 넣으며, 폴더와 하위 폴더로 정리하고, 검색·내보내기·가져오기를 합니다. |''')
P.rep('''- **Mermaid 다이어그램**: 서식 도구의 다이어그램 단추를 누르거나 ```` ```mermaid ```` 코드 블록을 쓰면 흐름도·시퀀스·간트 등을 그림으로 보여 줍니다. 다이어그램을 누르면 아래에 코드가 열리고 고치는 대로 다시 그리며, `Esc`로 닫습니다. 원문은 코드 블록 그대로라 Markdown 보기·내려받기에서도 같습니다. 다이어그램 도구(약 5MB)는 다이어그램을 처음 그릴 때만 불러옵니다.
''', '''- **Mermaid 다이어그램**: 서식 도구의 다이어그램 단추를 누르거나 ```` ```mermaid ```` 코드 블록을 쓰면 흐름도·시퀀스·간트 등을 그림으로 보여 줍니다. 다이어그램을 누르면 아래에 코드가 열리고 고치는 대로 다시 그리며, `Esc`로 닫습니다. 원문은 코드 블록 그대로라 Markdown 보기·내려받기에서도 같습니다. 다이어그램 도구(약 5MB)는 다이어그램을 처음 그릴 때만 불러옵니다.
- **GitHub Markdown 양식**: GitHub가 README에서 그리는 양식을 대부분 그대로 그리고 원문 그대로 저장합니다. 서식 도구의 **더 넣기(+)** 로 넣거나 원문을 직접 씁니다. 파일 뷰어의 Markdown 보기도 같은 규칙으로 그리며, 상대 경로 그림은 그 파일 옆에서 읽고 상대 링크는 뷰어로 엽니다.

  | 양식 | 원문 예 |
  | --- | --- |
  | 제목 1~6과 앵커 링크 | `## 설치` → `[설치로](#설치)` (편집 중에는 `Ctrl`+클릭) |
  | 표와 칸 정렬 | `\\| :--- \\| :---: \\| ---: \\|` (표 편집 메뉴의 열 정렬) |
  | 알림 상자 | `> [!NOTE]` · `[!TIP]` · `[!IMPORTANT]` · `[!WARNING]` · `[!CAUTION]` (제목을 누르면 종류가 바뀜) |
  | 수식(KaTeX → MathML) | `$E=mc^2$`, `` $`\\sqrt{2}`$ ``, `$$ … $$`, ```` ```math ```` (인라인 수식은 눌러서 고침) |
  | 각주 | `문장[^1]` 과 `[^1]: 설명` (번호를 누르면 설명으로 이동) |
  | 접기 | `<details><summary>제목</summary> … </details>` |
  | 코드 블록 색 | ```` ```ts ```` 등 highlight.js 언어 |
  | 지도·3D | ```` ```geojson ````, ```` ```topojson ```` (배경 지도 없이 도형), ```` ```stl ```` (ASCII, 끌어서 회전) |
  | 그림 | `[![배지](https://…)](링크)` 여러 장 한 줄, `<img src="…" width="200" align="right">`, 테마별 `<picture>` |
  | 원문 HTML | `<p align="center">`, `<div align="center">`(빈 줄로 감싼 Markdown도 정렬), `<!-- 주석 -->` 등. GitHub처럼 허용한 태그·속성만 그림 |
  | 글자 서식 | `<kbd>`, `<sub>`, `<sup>`, `<mark>`, `<ins>`, 이모지 `:rocket:`, 인라인 코드의 색 견본 `` `#0969DA` `` |

  바깥(https) 그림은 GitHub처럼 그 주소에서 바로 받습니다. 스크립트·인라인 스타일·틀(iframe)은 어디서도 실행하지 않습니다.
''')
P.save()
