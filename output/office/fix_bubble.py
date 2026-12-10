from pathlib import Path

p = Path(__file__).resolve().parents[2] / "src" / "web" / "lib" / "office" / "bubble.ts"
b = p.read_bytes()
bad = b"const line = summary.split(/\r?\n/).map"
good = b"const line = summary.split(/" + b"\\" + b"r?" + b"\\" + b"n/).map"
assert b.count(bad) == 1
p.write_bytes(b.replace(bad, good))
print("fixed")
