import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('scripts/build-web.ts')
P.rep('''  if (!result.success) throw new AggregateError(result.logs, "WEB JavaScript build failed");
''', '''  if (!result.success) throw new AggregateError(result.logs, "WEB JavaScript build failed");
  // Mermaid(약 5MB)는 메모에 다이어그램이 있을 때만 숨은 틀이 받도록 따로 묶는다.
  const diagram = await Bun.build({
    entrypoints: ["src/web/mermaid-frame.ts"], outdir: "src/web/generated", naming: "mermaid-frame.js",
    target: "browser", format: "esm", minify: true, define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!diagram.success) throw new AggregateError(diagram.logs, "WEB diagram build failed");
''')
P.save()

P = Patch('src/web/assets.ts')
P.rep('''import js from "./generated/app.js" with { type: "text" };
''', '''import js from "./generated/app.js" with { type: "text" };
import mermaidFrameJs from "./generated/mermaid-frame.js" with { type: "text" };
import mermaidFrame from "./public/mermaid-frame.html" with { type: "text" };
''')
P.rep('''export const buildId = Bun.hash(`${html as unknown as string}\\0${js}\\0${css}\\0${serviceWorker}\\0${process.env.RELAY_BUILD_REVISION ?? ""}`).toString(36);''',
      '''export const buildId = Bun.hash(`${html as unknown as string}\\0${js}\\0${css}\\0${serviceWorker}\\0${mermaidFrameJs}\\0${process.env.RELAY_BUILD_REVISION ?? ""}`).toString(36);

/** 메모의 Mermaid 다이어그램을 그리는 숨은 틀. 서버가 이 틀에만 맞는 보안 헤더를 붙여 보낸다(security.ts의 diagramHeaders). */
export const mermaidFrameHtml = mermaidFrame as unknown as string;''')
P.rep('''  ["/app.js", { body: js, type: "text/javascript; charset=utf-8" }],
''', '''  ["/app.js", { body: js, type: "text/javascript; charset=utf-8" }],
  ["/mermaid-frame.js", { body: mermaidFrameJs, type: "text/javascript; charset=utf-8" }],
''')
P.save()

P = Patch('src/web/security.ts')
P.rep('''/** 메모 저장 한 번에 받는 최대 크기.''', '''/** Mermaid 다이어그램을 그리는 숨은 틀의 보안 헤더. mermaid가 SVG에 넣는 <style>·style 속성으로 글자 크기를 재므로 인라인 스타일만 더 허용한다.
 *  스크립트는 이 서버의 것만 쓰고 바깥과 연결하지 않으며, 이 화면(같은 출처)만 틀로 넣을 수 있다. */
export function diagramHeaders() {
  return {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
    "Referrer-Policy": "no-referrer",
  };
}

/** 메모 저장 한 번에 받는 최대 크기.''')
P.save()

P = Patch('src/web/server.ts')
P.rep('''import { assets } from "./assets";''', '''import { assets, mermaidFrameHtml } from "./assets";''')
P.rep('''import { checkRequest, checkWrite, MAX_IMPORT_BYTES, playerHeaders, securityHeaders } from "./security";''',
      '''import { checkRequest, checkWrite, diagramHeaders, MAX_IMPORT_BYTES, playerHeaders, securityHeaders } from "./security";''')
P.rep('''import { PLAYER_PATH } from "./youtube-shared";
''', '''import { PLAYER_PATH } from "./youtube-shared";
import { MERMAID_FRAME_PATH } from "./lib/mermaid";
''')
P.rep('''      if (player) return new Response(playerHtml(playerTarget(url)), { headers: { ...playerHeaders(config.webPort), ...pid, "Content-Type": "text/html; charset=utf-8" } });''',
      '''      if (player) return new Response(playerHtml(playerTarget(url)), { headers: { ...playerHeaders(config.webPort), ...pid, "Content-Type": "text/html; charset=utf-8" } });
      if (url.pathname === MERMAID_FRAME_PATH) return new Response(mermaidFrameHtml, { headers: { ...diagramHeaders(), ...pid, "Content-Type": "text/html; charset=utf-8" } });''')
P.save()
