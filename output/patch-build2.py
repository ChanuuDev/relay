import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('scripts/build-web.ts')
P.rep('''  if (!diagram.success) throw new AggregateError(diagram.logs, "WEB diagram build failed");
''', '''  if (!diagram.success) throw new AggregateError(diagram.logs, "WEB diagram build failed");
  // 수식(KaTeX)도 수식을 처음 그릴 때만 받도록 따로 묶는다.
  const math = await Bun.build({
    entrypoints: ["src/web/katex-entry.ts"], outdir: "src/web/generated", naming: "katex.js",
    target: "browser", format: "esm", minify: true, define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!math.success) throw new AggregateError(math.logs, "WEB math build failed");
''')
P.save()

P = Patch('src/assets.d.ts')
P.rep('''declare module "*mermaid-frame.js" { const text: string; export default text; }''', '''declare module "*mermaid-frame.js" { const text: string; export default text; }
declare module "*katex.js" { const text: string; export default text; }''')
P.save()

P = Patch('src/web/assets.ts')
P.rep('''import mermaidFrameJs from "./generated/mermaid-frame.js" with { type: "text" };''', '''import mermaidFrameJs from "./generated/mermaid-frame.js" with { type: "text" };
import katexJs from "./generated/katex.js" with { type: "text" };''')
P.rep('''\\0${mermaidFrameJs}\\0''', '''\\0${mermaidFrameJs}\\0${katexJs}\\0''')
P.rep('''  ["/mermaid-frame.js", { body: mermaidFrameJs, type: "text/javascript; charset=utf-8" }],''', '''  ["/mermaid-frame.js", { body: mermaidFrameJs, type: "text/javascript; charset=utf-8" }],
  ["/katex.js", { body: katexJs, type: "text/javascript; charset=utf-8" }],''')
P.save()

P = Patch('src/web/security.ts')
P.rep('''/** 메인 화면과 API의 보안 헤더. 유튜브 창을 위해 localhost 출처의 플레이어 래퍼(iframe)·섬네일·oEmbed만 바깥에서 받는다. */''',
      '''/** 메인 화면과 API의 보안 헤더. 유튜브 창을 위해 localhost 출처의 플레이어 래퍼(iframe)·oEmbed만 바깥에서 받는다.
 *  그림은 GitHub Markdown처럼 https 주소(README의 배지·외부 그림)도 보인다. 그림은 스크립트를 실행하지 못한다. */''')
P.rep('''img-src 'self' blob: https://i.ytimg.com;''', '''img-src 'self' blob: https:;''')
P.save()
