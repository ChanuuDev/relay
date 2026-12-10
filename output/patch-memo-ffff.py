import pathlib

p = pathlib.Path('src/index.ts')
raw = p.read_bytes()
old = b'[\\u007f-\xef\xbf\xbf]'
new = b'[\\u007f-\\uffff]'
assert raw.count(old) == 1, raw.count(old)
p.write_bytes(raw.replace(old, new))
print('fixed')
