# 들여온 코드

다른 프로젝트의 소스를 옮겨 와 Relay에 맞게 고친 것이다. 각 폴더의 LICENSE와 NOTICE를 지우거나 고치지 않는다.

| 폴더 | 원본 | 커밋·버전 | 라이선스 | 쓰는 곳 |
|---|---|---|---|---|
| `ide-diff/core` | https://github.com/akmalyf/ide-diff `packages/core/src` | 0c25b282968f24879d49167e5071cfb45cd42d8c | Apache-2.0 | 비교 엔진 |
| `ide-diff/viewer` | 같은 저장소 `packages/viewer/src` | 같음 | Apache-2.0 | 좌우·통합·3단 병합 화면 |
| `gitnut/graph`, `gitnut/changes` | https://github.com/flyingart/gitnut `packages/commons/src` | efb71a53d2e43f0ad6223dc783404eba5ecacd79 | Apache-2.0 | 커밋 그래프, 여러 커밋의 변경 합치기 |
| `style-mod` | npm `style-mod` | 4.1.5 | MIT | CodeMirror의 CSS 넣기 |

두 프로젝트 모두 JetBrains의 intellij-community(Apache-2.0)를 TypeScript로 옮긴 것이다.

## Relay에서 고친 것

- 패키지 이름을 상대 경로로, 시험의 `vitest`를 `bun:test`로 바꿨다.
- 틀 CSS를 `src/web/diff.css`로, 접힌 줄의 물결 그림을 `src/web/public/diff-wave-*.svg`로 뺐다(화면의 CSP를 풀지 않으려고).
- `style-mod`: 문서에서도 `adoptedStyleSheets`를 쓰고, 규칙을 `@layer codemirror`에 넣는다.
- 뷰어 설정에 `sideExtensions`·`softWraps`·`showWhitespaces`·`showLineNumbers`를, 밖으로 내는 함수에 `lineMapsOf`·`setLineMaps`·`getEditors`를 더했다. 다음·이전 변경으로 옮기는 함수는 옮겼는지를 돌려준다. 몇 번째 변경으로 바로 가는 `goToChange`와 캐럿이 든 변경을 알려 주는 `getChange`를 더했다.
- 두 글을 한 번에 바꾸는 `setTexts`를 더했다. 달라진 줄만 바꾸고(`lineChanges`) 접힌 줄까지 다시 정한 뒤 맨 윗줄을 제자리에 되돌려(`keepPlace`) 읽던 자리를 지킨다. 통합 보기를 다시 만들 때도 같다.
- 좌우와 통합을 오갈 때 보던 곳과 지금 변경을 잇는다(`getPlace`·`setPlace`).
- 3단 병합: 풀던 것을 꺼내고 도로 넣는 `getState`·`setState`와 설정 `states`를 더해, 창을 닫았다 열어도 이어서 풀 수 있다. 충돌이 아닌 변경을 받아 둔 채로 열면 그것이 처음 모습이다(원본은 실행 취소의 한 걸음이었다). 첫 충돌이나 마지막 충돌로 가는 `revealChange`, 칸마다 확장을 주는 `sideExtensions`, `softWraps`·`showWhitespaces`를 더했고, 남은 수에 자동으로 합칠 수 있는 충돌의 수(`simple`)를 넣었다. 합치는 규칙(`merge/model.ts`)은 원본 그대로이고 좁은 창의 카드(`src/web/lib/merge-model.ts`)도 함께 쓴다.
- 읽기 전용이어도 초점을 받아 키로 옮길 수 있다. CodeMirror의 영어 찾기 창은 빼고, 접힌 줄을 펴는 `revealFold`를 더해 찾기 막대(`git-find.tsx`)가 쓴다.
- 화면에 보이는 문구를 한국어로, 아이콘을 lucide로 바꿨다.
- 그래프에서 지금 커밋을 두르는 고리의 폭을 줄 높이가 아니라 점의 크기에 맞춘다. 줄이 높고 점이 작은 휴대폰에서 안쪽 원의 크기가 음수가 되어 그리다 멈췄다.
- 쓰지 않는 값과 가져오기를 지워 Relay의 타입 검사를 통과시켰다. 시험 파일은 원본 그대로라 `tsconfig.json`의 `exclude`로 타입 검사에서만 뺀다(실행은 한다).

원본이 바뀌면 통째로 덮지 않는다. 두 커밋 사이의 차이를 보고 필요한 고침만 옮기고 위 표의 커밋을 고친다.
