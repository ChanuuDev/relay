import sys, pathlib
sys.path.insert(0, 'output')
from patchlib import Patch
part = pathlib.Path("output/notes-gfm.spec.part.ts").read_text(encoding="utf-8").replace("\r\n", "\n")
P = Patch('tests/notes.spec.ts')
P.text = P.text.rstrip("\n") + "\n" + part
P.save()
