"""Place seated and standing frames on a few chairs of the background to check the seat anchors."""
import json
import sys
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent
SRC = ROOT.parents[1] / "src" / "web"
DATA = (SRC / "lib" / "office" / "office-data.ts").read_text(encoding="utf-8")


def const(name):
    start = DATA.index(f"export const {name}")
    body = DATA[DATA.index("=", start) + 1:]
    depth = 0
    for i, ch in enumerate(body):
        if ch in "{[": depth += 1
        elif ch in "}]":
            depth -= 1
            if depth == 0:
                return json.loads(body[: i + 1])


layout, sprites = const("LAYOUT"), const("SPRITES")
bg = Image.open(SRC / "public" / "office" / "background.webp").convert("RGBA")
atlas = Image.open(SRC / "public" / "office" / "worker.png").convert("RGBA")
anims = sprites["bodies"][0]
seats = [seat for zone in layout["zones"].values() for seat in zone["seats"]]
BACK = json.loads(__import__("os").environ.get("BACK", "[]"))
pick = [seats[int(i)] for i in sys.argv[1:]] or seats[:4]
tiles = []
for n, seat in enumerate(pick):
    fx, fy = seat["chair"]
    scene = bg.copy()
    name = "type"
    meta = anims[name]
    x, y, w, h = meta["frames"][0]
    ax, ay = meta["anchor"]
    scene.alpha_composite(atlas.crop((x, y, x + w, y + h)), (round(fx - ax), round(fy - ay)))
    if BACK:
        from PIL import ImageDraw
        mask = Image.new("L", bg.size, 0)
        ImageDraw.Draw(mask).polygon([(fx + dx, fy + dy) for dx, dy in BACK], fill=255)
        scene.paste(bg, (0, 0), mask)
    box = (fx - 40, fy - 70, fx + 40, fy + 20)
    raw = bg.crop(box)
    tiles.append(Image.fromarray(__import__("numpy").hstack([__import__("numpy").array(raw), __import__("numpy").array(scene.crop(box))])))
out = Image.new("RGBA", (tiles[0].width, sum(t.height for t in tiles)))
y = 0
for t in tiles:
    out.paste(t, (0, y)); y += t.height
out.resize((out.width * 4, out.height * 4), Image.NEAREST).save(ROOT / "calibrate.png")
print("saved", [s["id"] for s in pick])
