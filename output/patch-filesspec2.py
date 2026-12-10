import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('tests/files.spec.ts')
P.rep('''| `build` | 빌드 |\\n");''', '''| `build` | 빌드 |\\n\\n<p align=\\"center\\"><a href=\\"docs/guide.md\\">HTML 링크</a></p>\\n");''')
P.rep('''  await viewer.locator(".viewer-prose a", { hasText: "처음으로" }).click();
  await expect(viewer.locator(".window-title")).toHaveText("README.md");''', '''  await viewer.locator(".viewer-prose a", { hasText: "처음으로" }).click();
  await expect(viewer.locator(".window-title")).toHaveText("README.md");
  // 원문 HTML 안의 상대 링크도 같다.
  await viewer.locator('.viewer-prose .md-html p[align="center"] a', { hasText: "HTML 링크" }).click();
  await expect(viewer.locator(".window-title")).toHaveText("guide.md");''')
P.save()
