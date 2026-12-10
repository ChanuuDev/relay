"""Exact-string patch helper that keeps each file's line endings (LF or CRLF)."""
import pathlib


class Patch:
    def __init__(self, path):
        self.path = pathlib.Path(path)
        raw = self.path.read_bytes().decode("utf-8")
        self.crlf = "\r\n" in raw
        self.text = raw.replace("\r\n", "\n")

    def rep(self, old, new, count=1):
        found = self.text.count(old)
        if found != count:
            raise SystemExit(f"{self.path}: expected {count} match(es), found {found}:\n{old[:200]}")
        self.text = self.text.replace(old, new)
        return self

    def save(self):
        out = self.text.replace("\n", "\r\n") if self.crlf else self.text
        self.path.write_bytes(out.encode("utf-8"))
        print(f"patched {self.path}")
