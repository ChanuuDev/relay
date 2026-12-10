import sys
sys.path.insert(0, 'output')
from patchlib import Patch
P = Patch('src/web/components/apps/note-extensions.ts')
P.rep('''import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";''', '''import { Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state";''')
P.rep('''type UploadAction = { add: Upload[] } | { remove: object };''', '''type UploadAction = { add: Upload[] } | { remove: object[] };''')
P.rep('''const placeholderAt = (state: EditorState, id: object) => uploadKey.getState(state)?.find(undefined, undefined, (spec) => spec.id === id)[0]?.from ?? null;''',
'''const placeholderAt = (state: EditorState, ids: object[]) => uploadKey.getState(state)?.find(undefined, undefined, (spec) => ids.includes(spec.id))[0]?.from ?? null;

/** 그림은 블록이라 글 줄 사이에 놓는다. 줄 맨 앞(빈 줄 포함)이면 그 줄 위, 줄 끝이면 그 줄 아래, 가운데면 줄을 나눠 그 사이다.
 *  커서가 그 자리에 있었으면 그림 다음 줄로 옮겨 이어 쓰게 한다(그림이 선택된 채 남아 다음 글자에 덮이지 않게). */
function placeImages(state: EditorState, at: number, urls: string[], ids: object[]) {
  const tr = state.tr.setMeta(uploadKey, { remove: ids } satisfies UploadAction);
  if (!urls.length) return tr;
  const { schema } = state;
  const images = urls.map((src) => schema.nodes.image!.create({ src, alt: "" }));
  const caret = state.selection.empty && state.selection.from === at;
  const $at = state.doc.resolve(at);
  let pos = at;
  if ($at.parent.isTextblock && $at.depth > 0) {
    if ($at.parentOffset === 0) pos = $at.before();
    else if ($at.parentOffset === $at.parent.content.size) pos = $at.after();
    else { tr.split(at); pos = at + 1; }
  }
  const before = tr.doc.content.size;
  tr.insert(pos, images);
  const after = pos + (tr.doc.content.size - before);
  if (caret && tr.doc.content.size > before) {
    if (!tr.doc.resolve(after).nodeAfter?.isTextblock) tr.insert(after, schema.nodes.paragraph!.create());
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
  }
  return tr;
}''')
P.rep('''/** 그림 파일들을 at(없으면 지금 선택한 자리)에 넣는다. 고른 글이 있으면 그 글을 그림으로 바꾼다. 한 장씩 차례로 올린다. */
export async function insertImages(editor: Editor, files: File[], at?: number) {''', '''/** 그림 파일들을 at(없으면 지금 선택한 자리)에 넣는다. 고른 글이 있으면 그 글을 그림으로 바꾼다. 모두 올린 뒤 고른 순서대로 한 번에 넣는다. */
export async function insertImages(editor: Editor, files: File[], at?: number) {''')
P.rep('''  const failures: unknown[] = [];
  for (const { id, file } of uploads) {
    let url: string | null = null;
    try { url = await uploadImage(file); } catch (error) { failures.push(error); }
    if (editor.isDestroyed) { if (url) appendToNote(noteId, url); continue; }
    const found = placeholderAt(editor.state, id);
    const chain = editor.chain();
    // 자리표시를 지웠으면(그 줄을 지우는 등) 그림도 넣지 않는다.
    if (url && found !== null) chain.insertContentAt(found, { type: "image", attrs: { src: url, alt: "" } }, { updateSelection: false });
    chain.command(({ tr: next }) => { next.setMeta(uploadKey, { remove: id } satisfies UploadAction); return true; }).run();
  }
  if (failures.length) useNoteAlert.getState().say(uploadFailure(failures[0], files.length));''', '''  const results = await Promise.allSettled(uploads.map(({ file }) => uploadImage(file)));
  const urls = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failure) useNoteAlert.getState().say(uploadFailure(failure.reason, files.length));
  if (editor.isDestroyed) { for (const url of urls) appendToNote(noteId, url); return; }
  const ids = uploads.map((upload) => upload.id);
  const found = placeholderAt(editor.state, ids);
  // 자리표시를 지웠으면(그 줄을 지우는 등) 그림도 넣지 않는다.
  editor.view.dispatch(found === null ? editor.state.tr.setMeta(uploadKey, { remove: ids } satisfies UploadAction) : placeImages(editor.state, found, urls, ids));''')
P.rep('''          } else if (action) next = next.remove(next.find(undefined, undefined, (spec) => spec.id === action.remove));''',
      '''          } else if (action) next = next.remove(next.find(undefined, undefined, (spec) => action.remove.includes(spec.id)));''')
P.rep('''        handlePaste: (_view, event) => {
          const files = imageFilesOf(event.clipboardData);
          if (!files.length || !editor.isEditable) return false;''', '''        handlePaste: (view, event) => {
          const files = imageFilesOf(event.clipboardData);
          // 코드 블록 안에는 그림을 넣지 않는다.
          if (!files.length || !editor.isEditable || view.state.selection.$from.parent.type.spec.code) return false;''')
P.save()
