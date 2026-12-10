import sys
sys.path.insert(0, 'output')
from patchlib import Patch
P = Patch('src/remote/migrate.ts')
P.rep('''      const notes = new NoteStore(db).exportAll().items;
      const calculations = new CalculatorStore(db).list().items;
      return { sessions, updates, notes, calculations };''', '''      const exported = new NoteStore(db).exportAll();
      const calculations = new CalculatorStore(db).list().items;
      return { sessions, updates, notes: exported.items, calculations, images: exported.images ?? [] };''')
P.rep('''        results.push(await client.json("/api/v1/import", { [key]: rows.slice(offset, offset + 1000) }, crypto.randomUUID()));
      }
    }''', '''        results.push(await client.json("/api/v1/import", { [key]: rows.slice(offset, offset + 1000) }, crypto.randomUUID()));
      }
    }
    // 메모가 가리키는 그림은 한 장씩 올린다. id가 내용의 해시라 다시 올려도 한 장만 남는다.
    for (const image of data.images) results.push(await client.json("/api/v1/notes/images", { data: image.data }, crypto.randomUUID()));''')
P.save()
