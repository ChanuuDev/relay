import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('src/assets.d.ts')
P.rep('''declare module "*app.js" { const text: string; export default text; }''',
      '''declare module "*app.js" { const text: string; export default text; }
declare module "*mermaid-frame.js" { const text: string; export default text; }''')
P.save()

P = Patch('src/index.ts')
P.rep('''import { EXPORT_FORMAT, NoteStore, parseExport } from "./notes/notes.store";''',
      '''import { EXPORT_FORMAT, NoteStore, parseExport, parseExportImages, type NoteItem } from "./notes/notes.store";''')
P.rep('''    const items = parseExport(readExport(path.resolve(file)));
    return withNotes(c, true, async store => {
      const result = await store.merge(items);''', '''    const raw = readExport(path.resolve(file));
    const items = parseExport(raw);
    const images = parseExportImages(raw);
    return withNotes(c, true, async store => {
      const result = await store.merge(items, images);''')
P.rep('''async function withNotes(command: Command, write: boolean, action: (store: Pick<NoteStore, "exportAll" | "merge"> | { exportAll: () => Promise<ReturnType<NoteStore["exportAll"]>>; merge: (items: Parameters<NoteStore["merge"]>[0]) => Promise<ReturnType<NoteStore["merge"]>> }) => Promise<[unknown, string]>) {''',
      '''type ExportedImages = ReturnType<typeof parseExportImages>;
async function withNotes(command: Command, write: boolean, action: (store: Pick<NoteStore, "exportAll" | "merge"> | { exportAll: () => Promise<ReturnType<NoteStore["exportAll"]>>; merge: (items: NoteItem[], images?: ExportedImages) => Promise<ReturnType<NoteStore["merge"]>> }) => Promise<[unknown, string]>) {''')
P.rep('''merge: items => client.json("/api/v1/notes/import", { format: EXPORT_FORMAT, schemaVersion: 1, items }) }); } finally { db?.close(); }''',
      '''merge: (items: NoteItem[], images: ExportedImages = []) => client.json<ReturnType<NoteStore["merge"]>>("/api/v1/notes/import", { format: EXPORT_FORMAT, schemaVersion: 1, items, ...(images.length ? { images } : {}) }) }); } finally { db?.close(); }''')
P.save()

P = Patch('src/notes/notes.store.ts')
P.rep('''        return { format: EXPORT_FORMAT, schemaVersion: 1 as const, exportedAt: now.toISOString(), items, ...(images.length ? { images } : {}) };''',
      '''        const file: NoteExport = { format: EXPORT_FORMAT, schemaVersion: 1, exportedAt: now.toISOString(), items };
        if (images.length) file.images = images;
        return file;''')
P.save()

P = Patch('src/web/server.ts')
P.rep('''    return new Response(image.data, { headers:''', '''    return new Response(image.data as Uint8Array<ArrayBuffer>, { headers:''')
P.save()
