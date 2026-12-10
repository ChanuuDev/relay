import pathlib
p = pathlib.Path("src/web/server.ts")
s = p.read_bytes().decode("utf-8")
crlf = "
" in s
s = s.replace("
", "
")
def rep(old, new, count=1):
    global s
    assert s.count(old) == count, (old, s.count(old))
    s = s.replace(old, new)
rep('import { exportFileName, NoteStore, parseBatch, parseExport } from "../notes/notes.store";',
    'import { exportFileName, MAX_IMAGE_UPLOAD_BYTES, NOTE_IMAGES_PATH, NoteStore, parseBatch, parseExport, parseExportImages, parseImageUpload } from "../notes/notes.store";')
rep('export const NOTES_IMPORT_PATH = "/api/v1/notes/import";\n',
    'export const NOTES_IMPORT_PATH = "/api/v1/notes/import";\n/** 메모 그림 한 장. 주소의 id는 내용의 sha256이라 내용이 바뀌지 않으므로 오래 보관해도 된다. */\nexport const NOTE_IMAGE = /^\/api\/v1\/notes\/images\/([0-9a-f]{64})$/;\n')
rep('  /** 메모 저장(POST /api/v1/notes)·내보내기·가져오기(POST /api/v1/notes/import) */',
    '  /** 메모 저장(POST /api/v1/notes)·내보내기·가져오기(POST /api/v1/notes/import)·그림 올리기(POST /api/v1/notes/images)와 보기(GET /api/v1/notes/images/:id) */')
rep('''      return Response.json(target.merge(parseExport(await readBody(request))), { headers });
    } catch (error) { return failed(error, "POST"); }
  };''', '''      const body = await readBody(request);
      return Response.json(target.merge(parseExport(body), parseExportImages(body)), { headers });
    } catch (error) { return failed(error, "POST"); }
  };
  /** 붙여 넣거나 고른 그림 한 장을 base64 JSON으로 받는다. 쓰기 검사는 같고 크기 상한만 그림에 맞춘다. */
  const saveImage = async (request: Request) => {
    try {
      checkWrite(request, config.webPort, MAX_IMAGE_UPLOAD_BYTES);
      if (new URL(request.url).search) throw new RelayError("INVALID_ARGUMENT", "그림 올리기는 query를 받지 않습니다.");
      const target = store();
      const { data } = parseImageUpload(await readBody(request));
      return Response.json(target.saveImage(Buffer.from(data, "base64")), { headers });
    } catch (error) { return failed(error, "POST"); }
  };
  /** 그림 보기. 파일 내용처럼 이 화면(같은 출처)에서만 읽고, 문서로 열어도 아무것도 실행하지 않게 격리한다. */
  const readImage = (request: Request, url: URL, id: string) => {
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin" && site !== "none") throw new RelayError("FORBIDDEN", "이 화면에서 보낸 요청만 받습니다.", 2, 403);
    if (url.search) throw new RelayError("INVALID_ARGUMENT", "그림 보기는 query를 받지 않습니다.");
    const tag = `"${id}"`;
    const cache = { ETag: tag, "Cache-Control": "private, max-age=31536000, immutable" };
    if (request.headers.get("if-none-match") === tag) return new Response(null, { status: 304, headers: { ...headers, ...cache } });
    const image = store().image(id);
    if (!image) throw new RelayError("NOT_FOUND", "그림이 없습니다.", 3, 404);
    return new Response(image.data, { headers: { ...headers, ...cache, "Content-Type": image.type, "Content-Security-Policy": "default-src 'none'; sandbox" } });
  };''')
rep('''      const importPath = Boolean(notes) && url.pathname === NOTES_IMPORT_PATH;
''', '''      const importPath = Boolean(notes) && url.pathname === NOTES_IMPORT_PATH;
      const uploadPath = Boolean(notes) && url.pathname === NOTE_IMAGES_PATH;
      const image = notes ? NOTE_IMAGE.exec(url.pathname) : null;
''')
rep('''      if (importPath || actionPath || (filesPath && FILES_WRITE_PATHS.has(url.pathname))) allow = "POST";''',
    '''      if (importPath || uploadPath || actionPath || (filesPath && FILES_WRITE_PATHS.has(url.pathname))) allow = "POST";''')
rep('''`${importPath ? "가져오기" : actionPath''', '''`${importPath ? "가져오기" : uploadPath ? "그림 올리기" : actionPath''')
rep('''      if (exportPath) return exportNotes(url);
''', '''      if (exportPath) return exportNotes(url);
      if (image) return readImage(request, url, image[1]!);
''')
rep('''      if (notes && pathname === NOTES_IMPORT_PATH) return importNotes(request);
''', '''      if (notes && pathname === NOTES_IMPORT_PATH) return importNotes(request);
      if (notes && pathname === NOTE_IMAGES_PATH) return saveImage(request);
''')
rep('''  let server;
  try {
    server = Bun.serve({ hostname: config.webHost, port: config.webPort,
      fetch: handler(service, config, { notes: new NoteStore(writeDb), files:''', '''  const notes = new NoteStore(writeDb);
  // 어느 메모도 가리키지 않은 지 오래된 그림은 서버를 켤 때 정리한다. 실패해도 화면은 연다.
  try { notes.pruneImages(); } catch { /* 다음에 켤 때 다시 정리한다. */ }
  let server;
  try {
    server = Bun.serve({ hostname: config.webHost, port: config.webPort,
      fetch: handler(service, config, { notes, files:''')
p.write_bytes((s.replace("
", "
") if crlf else s).encode("utf-8"))
