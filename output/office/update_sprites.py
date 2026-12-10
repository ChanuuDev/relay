"""sprites.json으로 office-data.ts의 SPRITES 줄과 WORKER_URL 판 번호만 바꾼다(LAYOUT은 손댄 그대로 둔다).
build_data.py의 앉은 자세 기준점·눈 깜빡임 순서 규칙을 그대로 따른다."""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT.parents[1] / "src" / "web" / "lib" / "office" / "office-data.ts"
SEAT_DROP = 7
SEATED_HIP = (-9, -10)
SEQUENCES = {body: {"front_idle": [0, 1, 0, 1, 0, 1, 3, 2, 3, 1, 0, 1], "lounge": [0, 1, 0, 1, 0, 1, 3, 2, 3, 1, 0, 1]} for body in (0, 1)}
WORKER_VERSION = 4

sprites = json.loads((ROOT / "sprites.json").read_text(encoding="utf-8"))
for body, anims in enumerate(sprites["bodies"]):
    feet = anims["sit"]["anchor"]
    seated = [feet[0] + SEATED_HIP[0], feet[1] + SEATED_HIP[1] + SEAT_DROP]
    for name in ("type", "seat"):
        anims[name]["anchor"] = seated
    frames = len(anims["sit"]["frames"])
    anims["sit"]["anchors"] = [
        [round(feet[0] + (seated[0] - feet[0]) * i / (frames - 1)), round(feet[1] + (seated[1] - feet[1]) * i / (frames - 1))]
        for i in range(frames)
    ]
    for name, sequence in SEQUENCES.get(body, {}).items():
        anims[name]["sequence"] = sequence
text = OUT.read_bytes().decode("utf-8")
line = f'export const SPRITES: SpriteSheet = {json.dumps({k: sprites[k] for k in ("scale", "bodies", "palette", "bases")}, ensure_ascii=False)};'
text, n = re.subn(r"^export const SPRITES: SpriteSheet = .*;$", lambda _: line, text, flags=re.M)
assert n == 1
text, n = re.subn(r'WORKER_URL = "/office/worker\.png\?v=\d+"', f'WORKER_URL = "/office/worker.png?v={WORKER_VERSION}"', text)
assert n == 1
OUT.write_bytes(text.encode("utf-8"))
print("updated", OUT)
