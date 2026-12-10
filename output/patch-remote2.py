import sys
sys.path.insert(0, 'output')
from patchlib import Patch
P = Patch('src/remote/web.ts')
P.rep('''      if ((fileApi || explicitFiles) && request.method === "GET") {''', '''      if ((fileApi || explicitFiles || image) && request.method === "GET") {''')
P.save()
