import sys, pathlib
sys.path.insert(0, 'output')
from patchlib import Patch
part = pathlib.Path("output/api-images.test.part.ts").read_text(encoding="utf-8").replace("\r\n", "\n")
P = Patch('tests/api.test.ts')
P.rep('import { NoteStore } from "../src/notes/notes.store";', 'import { IMAGE_GRACE_MS, NoteStore } from "../src/notes/notes.store";')
P.rep('\ndescribe("Session actions API: tidying records from the list", () => {', part + '\ndescribe("Session actions API: tidying records from the list", () => {')
P.save()
