import pathlib

p = pathlib.Path('packages/core/src/notes.ts')
raw = p.read_bytes()
old = b'/&nbsp;|\xc2\xa0/g'
new = b'/&nbsp;|\\u00a0/g'
assert raw.count(old) == 1, raw.count(old)
p.write_bytes(raw.replace(old, new))
print('fixed')

# 이번에 고친 파일 전체에서 보이지 않는 글자(NBSP·U+FFFF 등)가 새로 들어갔는지 본다.
import subprocess
files = subprocess.run(['git', 'diff', '--name-only'], capture_output=True, text=True).stdout.split() + [
    'src/notes/memo.ts', 'skills/relay-memo/SKILL.md', 'skills/relay-memo/agents/openai.yaml']
for name in files:
    text = pathlib.Path(name).read_bytes().decode('utf-8')
    odd = sorted({hex(ord(c)) for c in text if ord(c) in (0xa0, 0xfeff, 0xffff, 0x200b) or 0xfff0 <= ord(c) <= 0xffff})
    if odd: print(name, odd)
