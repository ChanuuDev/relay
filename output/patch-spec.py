import sys, pathlib
sys.path.insert(0, 'output')
from patchlib import Patch
part = pathlib.Path("output/notes-media.spec.part.ts").read_text(encoding="utf-8").replace("\r\n", "\n")
P = Patch('tests/notes.spec.ts')
P.rep('import { ready, useRelayServer } from "./web-helpers";', 'import { env, ready, useRelayServer } from "./web-helpers";')
P.text = P.text.rstrip("\n") + "\n" + part
P.save()
