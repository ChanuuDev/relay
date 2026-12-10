s = None

def patch(p, pairs):
    s = open(p, encoding='utf-8').read()
    for old, new in pairs:
        if old not in s:
            raise SystemExit(p + ' NOT FOUND: ' + old[:90])
        s = s.replace(old, new)
    open(p, 'wb').write(s.encode('utf-8'))
    print('patched', p)

patch('src/web/lib/app-config.ts', [
    ('export type AppId = "sessions" | "guide" | "command" | "notes" | "files" | "calculator" | "settings" | "youtube";',
     'export type AppId = "sessions" | "guide" | "command" | "notes" | "files" | "viewer" | "calculator" | "settings" | "youtube";'),
    ('export const APP_IDS: AppId[] = ["sessions", "guide", "command", "notes", "files", "calculator", "settings", "youtube"];',
     'export const APP_IDS: AppId[] = ["sessions", "guide", "command", "notes", "files", "viewer", "calculator", "settings", "youtube"];'),
    ('''  calculator: { id: "calculator", title: "계산기", min: { w: 300, h: 460 },''',
     '''  viewer: { id: "viewer", title: "뷰어", min: { w: 420, h: 320 },
    box: (W, H) => { const w = Math.min(960, W - 120); return { x: Math.round((W - w) / 2) + 24, y: 88, w, h: Math.min(680, free(H) - 40) }; } },
  calculator: { id: "calculator", title: "계산기", min: { w: 300, h: 460 },'''),
])

patch('src/web/lib/desktop-store.ts', [
    ('files: make("files", false, 0), calculator: make("calculator", false, 0),',
     'files: make("files", false, 0), viewer: make("viewer", false, 0), calculator: make("calculator", false, 0),'),
])

patch('src/web/assets.ts', [
    ('import iconFiles from "./public/icons/files.png" with { type: "file" };',
     'import iconFiles from "./public/icons/files.png" with { type: "file" };\nimport iconViewer from "./public/icons/viewer.png" with { type: "file" };\nimport pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs" with { type: "file" };'),
    ('  ["/icons/files.png", image(iconFiles, "image/png")],',
     '  ["/icons/files.png", image(iconFiles, "image/png")],\n  ["/icons/viewer.png", image(iconViewer, "image/png")],\n  // PDF 미리 보기(pdf.js)의 작업 스레드. 화면 스크립트와 같은 출처라 CSP(script-src \'self\')가 허용한다.\n  ["/pdf.worker.mjs", { file: pdfWorker, type: "text/javascript; charset=utf-8", cache: "public, max-age=86400" }],'),
])

patch('src/web/public/sw.js', [
    ('"/icons/files.png", "/icons/calculator.png"]', '"/icons/files.png", "/icons/viewer.png", "/icons/calculator.png"]'),
])

patch('src/web/components/apps/note-editor.tsx', [
    ('const extensions = [\n  StarterKit.configure({', 'export const extensions = [\n  StarterKit.configure({'),
])

patch('src/web/client.tsx', [
    ('import { FilesWindow } from "./components/apps/files-window";',
     'import { FilesWindow } from "./components/apps/files-window";\nimport { ViewerWindow } from "./components/apps/viewer-window";'),
    ('      <FilesWindow />\n', '      <FilesWindow />\n      <ViewerWindow />\n'),
])

patch('tests/desktop.spec.ts', [
    ('test("데스크톱 기본 배치: Dock 여덟 앱, 세션·가이드 창이 열린다"', 'test("데스크톱 기본 배치: Dock 아홉 앱, 세션·가이드 창이 열린다"'),
    ('await expect(page.locator(".dock-item")).toHaveCount(8);', 'await expect(page.locator(".dock-item")).toHaveCount(9);'),
    ('for (const name of ["세션", "가이드", "명령", "메모", "파일 탐색기", "계산기", "설정", "YouTube"])', 'for (const name of ["세션", "가이드", "명령", "메모", "파일 탐색기", "뷰어", "계산기", "설정", "YouTube"])'),
    ('await expect(page.locator(".dock-label")).toHaveCount(8);', 'await expect(page.locator(".dock-label")).toHaveCount(9);'),
])
s = open('tests/desktop.spec.ts', encoding='utf-8').read()
s = s.replace('[32, 32, 32, 32, 32, 32, 32, 32]', '[32, 32, 32, 32, 32, 32, 32, 32, 32]').replace('[48, 48, 48, 48, 48, 48, 48, 48]', '[48, 48, 48, 48, 48, 48, 48, 48, 48]')
open('tests/desktop.spec.ts', 'wb').write(s.encode('utf-8'))
print('patched dock sizes')
