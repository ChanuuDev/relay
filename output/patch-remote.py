import sys
sys.path.insert(0, 'output')
from patchlib import Patch
P = Patch('src/remote/web.ts')
P.rep('import { checkRequest, checkWrite, MAX_IMPORT_BYTES, securityHeaders } from "../web/security";',
      'import { MAX_IMAGE_UPLOAD_BYTES } from "@relay/core";\nimport { checkRequest, checkWrite, MAX_IMPORT_BYTES, securityHeaders } from "../web/security";')
P.rep('      const client = new RemoteClient(config, url.pathname.includes("files") ? 120_000 : 8000);',
      '      // 그림 올리기(최대 16MB)와 파일은 오래 걸릴 수 있다.\n      const image = url.pathname.startsWith("/api/v1/notes/images");\n      const client = new RemoteClient(config, url.pathname.includes("files") || image ? 120_000 : 8000);')
P.rep('notes(?:\/export|\/import)?|calculator\/history)$/',
      'notes(?:\/export|\/import|\/images(?:\/[0-9a-f]{64})?)?|calculator\/history)$/')
P.rep('        const limit = /\/(import|save)$/.test(url.pathname) ? MAX_IMPORT_BYTES : 8 * 1024 * 1024;',
      '        const limit = /\/(import|save)$/.test(url.pathname) ? MAX_IMPORT_BYTES : image ? MAX_IMAGE_UPLOAD_BYTES : 8 * 1024 * 1024;')
P.rep('''      if (url.pathname.endsWith("/content")) outgoing.set("Content-Security-Policy", "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");''',
      '''      if (url.pathname.endsWith("/content")) outgoing.set("Content-Security-Policy", "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
      // 메모 그림은 내용이 바뀌지 않으므로 원격 서버가 정한 보관 기간을 따르고, 문서로 열어도 아무것도 실행하지 않게 한다.
      if (image && request.method === "GET") {
        const cache = response.headers.get("cache-control");
        if (cache) outgoing.set("Cache-Control", cache);
        outgoing.set("Content-Security-Policy", "default-src 'none'; sandbox");
      }''')
P.save()
