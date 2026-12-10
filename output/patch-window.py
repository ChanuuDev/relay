import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('src/web/components/apps/notes-window.tsx')
P.rep('''} from "../../lib/notes";
''', '''} from "../../lib/notes";
import { useNoteAlert } from "../../lib/note-images";
''')
P.rep('''  useEffect(() => {
    if (notice?.tone !== "done") return;''', '''  // 편집기에서 생긴 안내(그림을 올리지 못함 등)는 아래 안내로 보인다. 내보내기·가져오기가 진행 중이면 그 안내를 가리지 않는다.
  const alert = useNoteAlert((state) => state.alert);
  useEffect(() => {
    if (!alert) return;
    useNoteAlert.getState().clear();
    setNotice((current) => (current?.tone === "progress" ? current : { tone: "error", text: alert.text }));
  }, [alert]);
  useEffect(() => {
    if (notice?.tone !== "done") return;''')
P.save()
