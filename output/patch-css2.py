import sys
sys.path.insert(0, 'output')
from patchlib import Patch
P = Patch('src/web/styles.css')
P.rep('''.note-prose img.note-image.ProseMirror-selectednode { outline: 2px solid var(--notes-accent); outline-offset: 3px; }''',
      '''.ProseMirror-focused img.note-image.ProseMirror-selectednode { outline: 2px solid var(--notes-accent); outline-offset: 3px; }''')
P.rep('''.note-diagram.is-editing, .note-diagram.ProseMirror-selectednode { box-shadow:''', '''.note-diagram.is-editing, .ProseMirror-focused .note-diagram.ProseMirror-selectednode { box-shadow:''')
P.save()
