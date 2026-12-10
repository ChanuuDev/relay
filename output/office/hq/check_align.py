"""새 사옥 그림이 기존 좌석·길 좌표와 맞는지 보는 그림을 만든다.

python check_align.py NAME.png  -> NAME-overlay.png(좌석·길 표시), NAME-blend.png(옛 그림과 반반 섞기), NAME-<room>.png(2배 확대)
"""
import json
import sys
from pathlib import Path
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
_src = (HERE.parents[2] / "src" / "web" / "lib" / "office" / "office-data.ts").read_text(encoding="utf-8")
LAYOUT = json.loads(_src.split("export const LAYOUT: OfficeLayout = ", 1)[1].split("};", 1)[0] + "}")
OLD = Image.open(HERE / "ref-night.png").convert("RGB")
CROPS = {
    "working": (280, 40, 1340, 440),
    "blocked": (0, 380, 680, 650),
    "handoff": (980, 420, 1676, 720),
    "done": (520, 590, 1220, 938),
}


def overlay(im):
    d = ImageDraw.Draw(im, "RGBA")
    nodes = LAYOUT["nodes"]
    for a, b in LAYOUT["edges"]:
        if a in nodes and b in nodes:
            d.line([tuple(nodes[a]), tuple(nodes[b])], fill=(255, 255, 0, 150), width=1)
    for zone in LAYOUT["zones"].values():
        for seat in zone["seats"]:
            x, y = seat["chair"]
            d.ellipse([x - 5, y - 5, x + 5, y + 5], outline=(255, 0, 80, 255), width=2)
            d.text((x + 6, y - 6), seat["id"], fill=(255, 0, 80, 255))
    return im


def main(name):
    path = HERE / name
    new = Image.open(path).convert("RGB")
    if new.size != OLD.size:
        print("size", new.size, "-> resize to", OLD.size)
        new = new.resize(OLD.size, Image.LANCZOS)
    stem = path.stem
    over = overlay(new.copy())
    over.save(HERE / f"{stem}-overlay.png")
    Image.blend(OLD, new, 0.5).save(HERE / f"{stem}-blend.png")
    for room, box in CROPS.items():
        crop = over.crop(box)
        crop.resize((crop.width * 2, crop.height * 2), Image.NEAREST).save(HERE / f"{stem}-{room}.png")


if __name__ == "__main__":
    main(sys.argv[1])
