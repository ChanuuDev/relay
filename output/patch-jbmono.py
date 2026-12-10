"""JetBrains Mono를 코드 글꼴로 쓴다: @font-face, --font-mono, 자산 서빙, 서비스 워커 보관 목록, 자산 테스트."""
def patch(path, pairs):
    b = open(path, "rb").read()
    for old, new in pairs:
        old, new = old.encode(), new.encode()
        assert b.count(old) == 1, (path, old[:60])
        b = b.replace(old, new)
    open(path, "wb").write(b)

LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD"
LATIN_EXT = "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF"

def face(file, style, rng):
    return ('@font-face {\n  font-family: "JetBrains Mono";\n  font-weight: 100 800;\n  font-style: %s;\n  font-display: swap;\n'
            '  src: url("/fonts/%s") format("woff2-variations");\n  unicode-range: %s;\n}\n') % (style, file, rng)

faces = ("/* 코드 글꼴: JetBrains Mono(OFL). 라틴·라틴 확장만 담고 한글은 Pretendard로 떨어진다. */\n"
         + face("JetBrainsMono-latin.woff2", "normal", LATIN) + face("JetBrainsMono-latin-italic.woff2", "italic", LATIN)
         + face("JetBrainsMono-latin-ext.woff2", "normal", LATIN_EXT) + face("JetBrainsMono-latin-ext-italic.woff2", "italic", LATIN_EXT))

patch("src/web/styles.css", [
    ('  src: local("Pretendard Variable"), url("/fonts/PretendardVariable.woff2") format("woff2-variations");\n}\n',
     '  src: local("Pretendard Variable"), url("/fonts/PretendardVariable.woff2") format("woff2-variations");\n}\n' + faces),
    ('  --font-mono: "SF Mono", "Cascadia Code", "Cascadia Mono", Consolas, ui-monospace, monospace;',
     '  --font-mono: "JetBrains Mono", "SF Mono", "Cascadia Code", "Cascadia Mono", Consolas, ui-monospace, monospace;'),
])

font = lambda name: '  ["/fonts/%s.woff2", { file: %s, type: "font/woff2", cache: "public, max-age=31536000, immutable" }],\n'
patch("src/web/assets.ts", [
    ('import pretendard from "./public/fonts/PretendardVariable.woff2" with { type: "file" };\n',
     'import pretendard from "./public/fonts/PretendardVariable.woff2" with { type: "file" };\n'
     'import monoLatin from "./public/fonts/JetBrainsMono-latin.woff2" with { type: "file" };\n'
     'import monoLatinItalic from "./public/fonts/JetBrainsMono-latin-italic.woff2" with { type: "file" };\n'
     'import monoLatinExt from "./public/fonts/JetBrainsMono-latin-ext.woff2" with { type: "file" };\n'
     'import monoLatinExtItalic from "./public/fonts/JetBrainsMono-latin-ext-italic.woff2" with { type: "file" };\n'),
    ('  ["/fonts/PretendardVariable.woff2", { file: pretendard, type: "font/woff2", cache: "public, max-age=31536000, immutable" }],\n',
     '  ["/fonts/PretendardVariable.woff2", { file: pretendard, type: "font/woff2", cache: "public, max-age=31536000, immutable" }],\n'
     '  // 코드 글꼴(JetBrains Mono, 가변 굵기). 라틴·라틴 확장, 정체·이탤릭.\n'
     '  ["/fonts/JetBrainsMono-latin.woff2", { file: monoLatin, type: "font/woff2", cache: "public, max-age=31536000, immutable" }],\n'
     '  ["/fonts/JetBrainsMono-latin-italic.woff2", { file: monoLatinItalic, type: "font/woff2", cache: "public, max-age=31536000, immutable" }],\n'
     '  ["/fonts/JetBrainsMono-latin-ext.woff2", { file: monoLatinExt, type: "font/woff2", cache: "public, max-age=31536000, immutable" }],\n'
     '  ["/fonts/JetBrainsMono-latin-ext-italic.woff2", { file: monoLatinExtItalic, type: "font/woff2", cache: "public, max-age=31536000, immutable" }],\n'),
])

patch("src/web/public/sw.js", [
    ('"/fonts/PretendardVariable.woff2",\n',
     '"/fonts/PretendardVariable.woff2",\n  "/fonts/JetBrainsMono-latin.woff2", "/fonts/JetBrainsMono-latin-italic.woff2", "/fonts/JetBrainsMono-latin-ext.woff2", "/fonts/JetBrainsMono-latin-ext-italic.woff2",\n'),
])

patch("tests/desktop.spec.ts", [
    ('["/fonts/PretendardVariable.woff2", "font/woff2"]] as const) {',
     '["/fonts/PretendardVariable.woff2", "font/woff2"], ["/fonts/JetBrainsMono-latin.woff2", "font/woff2"], ["/fonts/JetBrainsMono-latin-italic.woff2", "font/woff2"]] as const) {'),
])
print("patched")
