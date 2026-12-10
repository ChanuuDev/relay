import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('src/notes/memo.ts')
P.rep('''const LINE_WIDTH = 160;
const updatedOf = (item: NoteItem) => item.updatedAt;
''', '''const LINE_WIDTH = 160;
''')
P.rep('''depth, updatedAt: updatedOf(item),''', '''depth, updatedAt: item.updatedAt,''')
P.rep('''path: this.path(item.parentId), updatedAt: updatedOf(item), lines:''', '''path: this.path(item.parentId), updatedAt: item.updatedAt, lines:''')
P.rep('''
export type { Folder as MemoFolder, Note as MemoNote };
''', '')
P.rep('''type Folder = Extract<NoteItem, { kind: "folder" }>;
type Note''', '''type Note''')
P.save()

P = Patch('src/index.ts')
P.rep('''import { EXPORT_FORMAT, NoteStore, parseExport, parseExportImages, type NoteItem } from "./notes/notes.store";
''', '''import { EXPORT_FORMAT, NoteStore, parseExport, parseExportImages, type NoteItem } from "./notes/notes.store";
import { findText, listText, MemoIndex, searchText } from "./notes/memo";
import type { NoteList } from "@relay/core";
''')
P.rep('''/** 메모 저장소를 열어 한 가지 일을 하고 닫는다.''', '''// AI 에이전트가 메모를 컨텍스트로 읽는다. 쓰기와 고치기는 메모 API(POST /api/v1/notes)로 하며, 방법은 relay-memo 스킬에 있다.
program.command("memo").description("AI 에이전트용 메모 읽기: 목록·찾기·검색 (쓰기·고치기는 메모 API, relay-memo 스킬 참고)")
  .option("--list", "폴더 트리와 메모 ID 목록 (본문 없음)")
  .option("--folder <id>", "--list를 이 폴더 아래로 좁힘")
  .option("--find <id>", "메모 ID로 제목·위치·본문 읽기. 폴더 ID면 그 아래 모든 메모를 함께 보임 (ID 앞 6자 이상도 받음)")
  .option("--search <text>", "폴더 이름·메모 제목·본문 검색 (띄어 쓴 낱말이 모두 든 항목)")
  .action(async (o: { list?: boolean; folder?: string; find?: string; search?: string }, c: Command) => {
    const picked = [o.list === true, o.find !== undefined, o.search !== undefined].filter(Boolean).length;
    if (picked > 1) invalid("--list, --find, --search 중 하나만 지정하세요.");
    if (o.folder !== undefined && !o.list) invalid("--folder는 --list와 함께 씁니다.");
    if (!picked) return void process.stdout.write(c.helpInformation());
    const index = await memoIndex(loadConfig(c.optsWithGlobals().dataDir));
    const [data, text] = o.list ? withText(index.list(o.folder), listText)
      : o.find !== undefined ? withText(index.find(o.find), findText) : withText(index.search(o.search!), searchText);
    process.stdout.write(c.optsWithGlobals().json ? `${JSON.stringify(data)}\\n` : text.replace(/\\n*$/, "\\n"));
  });
const withText = <T,>(data: T, text: (value: T) => string): [T, string] => [data, text(data)];

/** 메모 목록 하나로 찾기·검색을 한다. 원격 모드면 원격 서버의 메모를 읽는다. api는 쓰기에 쓸 이 PC의 Relay 웹 서버 주소다. */
async function memoIndex(config: ReturnType<typeof loadConfig>): Promise<MemoIndex> {
  const api = `http://${config.webHost}:${config.webPort}`;
  if (config.mode === "remote") {
    const data = await new RemoteClient(config).json<NoteList>("/api/v1/notes");
    return new MemoIndex(data.items, data.revision, api);
  }
  const db = openDatabase(config, true);
  try { const data = new NoteStore(db).list(); return new MemoIndex(data.items, data.revision, api); } finally { db.close(); }
}

/** 메모 저장소를 열어 한 가지 일을 하고 닫는다.''')
P.save()
