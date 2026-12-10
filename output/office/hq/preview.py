"""좌표 JSON의 좌석·서는 자리·홀 배회 자리에 실제 캐릭터 칸을 렌더러와 같은 기준점으로 얹어 본다.

python preview.py NAME [x0 y0 x1 y1 SCALE]  -> NAME-preview.png (부분이면 NAME-preview-crop.png)
"""
import json
import sys
from pathlib import Path
from PIL import Image

HERE = Path(__file__).resolve().parent
ATLAS = Image.open(HERE.parents[2] / "src" / "web" / "public" / "office" / "worker.png").convert("RGBA")
FRAMES = {  # 몸체 0의 첫 칸과 기준점 (office-data.ts SPRITES)
    "type": ((0, 320, 51, 64), (18, 60)),
    "front_idle": ((0, 0, 51, 64), (27, 63)),
    "back_idle": ((0, 64, 51, 64), (27, 63)),
    "lounge": ((0, 512, 51, 64), (27, 63)),
}
BODY2 = 576  # 몸체 1은 아래로 576px(몸체마다 9줄)


def stamp(canvas, anim, x, y, flip=False, body=0):
    (sx, sy, sw, sh), (ax, ay) = FRAMES[anim]
    cell = ATLAS.crop((sx, sy + body * BODY2, sx + sw, sy + sh + body * BODY2))
    if flip:
        cell = cell.transpose(Image.FLIP_LEFT_RIGHT)
        left = x - (sw - ax)
    else:
        left = x - ax
    canvas.alpha_composite(cell, (int(round(left)), int(round(y - ay))))


def main(name, crop=None):
    layout = json.loads((HERE / f"{name}-layout.json").read_text(encoding="utf-8"))
    canvas = Image.open(HERE / f"{name}.png").convert("RGBA")
    items = []
    i = 0
    for zone in layout["zones"].values():
        for seat in zone["seats"]:
            x, y = seat["chair"]
            stand = seat.get("stand")
            if "lounge" in seat:
                items.append((y, x, "lounge", bool(seat["lounge"].get("flip")), i % 2))
            elif stand:
                items.append((y, x, "front_idle" if stand["view"] == "front" else "back_idle", bool(stand.get("flip")), i % 2))
            else:
                items.append((y, x, "type", bool(seat.get("flip")), i % 2))
            i += 1
    for x, y in layout["hall"]["wander"][:4]:
        items.append((y, x, "front_idle", False, i % 2))
        i += 1
    for y, x, anim, flip, body in sorted(items):
        stamp(canvas, anim, x, y, flip, body)
    if crop:
        x0, y0, x1, y1, s = crop
        part = canvas.crop((x0, y0, x1, y1))
        part = part.resize((part.width * s, part.height * s), Image.NEAREST)
        part.save(HERE / f"{name}-preview-crop.png")
        print(f"{name}-preview-crop.png", part.size)
    else:
        canvas.save(HERE / f"{name}-preview.png")
        print(f"{name}-preview.png")


if __name__ == "__main__":
    args = sys.argv[1:]
    main(args[0], tuple(map(int, args[1:6])) if len(args) >= 6 else None)
