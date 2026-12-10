"""Draw layout.json over bg-v1.png.

python render_overlay.py            -> overlay.png + overlay-<room>.png (2x crops)
python render_overlay.py grid NAME x0 y0 x1 y1 SCALE   -> _NAME.png zoom with pixel grid (for inspection)
"""
import json
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
BG = HERE.parent / "bg" / "bg-v1.png"
LAYOUT = HERE / "layout.json"

CROPS = {
    "working": (280, 60, 1340, 440),
    "blocked": (0, 380, 680, 650),
    "handoff": (980, 420, 1676, 720),
    "done": (520, 590, 1220, 938),
    "hall": (560, 380, 1110, 720),
}


def font(size):
    for name in ("arialbd.ttf", "arial.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            pass
    return ImageFont.load_default()


def draw(box, scale, grid=False, labels=True):
    data = json.loads(LAYOUT.read_text(encoding="utf-8"))
    im = Image.open(BG).convert("RGB")
    x0, y0, x1, y1 = box
    im = im.crop(box).resize(((x1 - x0) * scale, (y1 - y0) * scale), Image.NEAREST)
    d = ImageDraw.Draw(im, "RGBA")
    f = font(max(9, 5 * scale + 1))
    fs = font(max(8, 4 * scale + 2))

    def P(p):
        return ((p[0] - x0) * scale + scale / 2, (p[1] - y0) * scale + scale / 2)

    if grid:
        gf = font(11)
        for gx in range((x0 // 10) * 10, x1 + 1, 10):
            if gx < x0:
                continue
            px = (gx - x0) * scale
            d.line([(px, 0), (px, im.height)], fill=(255, 255, 255, 70 if gx % 50 == 0 else 22))
            if gx % 50 == 0:
                d.text((px + 2, 2), str(gx), fill=(255, 255, 160, 255), font=gf)
        for gy in range((y0 // 10) * 10, y1 + 1, 10):
            if gy < y0:
                continue
            py = (gy - y0) * scale
            d.line([(0, py), (im.width, py)], fill=(255, 255, 255, 70 if gy % 50 == 0 else 22))
            if gy % 50 == 0:
                d.text((2, py + 2), str(gy), fill=(160, 255, 255, 255), font=gf)

    nodes = data["nodes"]
    w = max(1, scale // 2 + 1)
    for a, b in data["edges"]:
        d.line([P(nodes[a]), P(nodes[b])], fill=(255, 230, 0, 230), width=w)
    for zname, z in data["zones"].items():
        for s in z["seats"]:
            d.line([P(s["chair"]), P(nodes[s["approach"]])], fill=(255, 0, 255, 255), width=w)
    r = 1.5 * scale + 1
    for name, p in nodes.items():
        cx, cy = P(p)
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(0, 255, 255, 255), outline=(0, 0, 0, 255))
        if labels:
            d.text((cx + r + 1, cy - r - 1), name, fill=(170, 255, 255, 255), font=fs, stroke_width=2, stroke_fill=(0, 0, 0, 255))
    for p in data["hall"]["spawn"]:
        cx, cy = P(p)
        d.rectangle([cx - r, cy - r, cx + r, cy + r], fill=(0, 230, 0, 255), outline=(0, 0, 0, 255))
    for p in data["hall"]["wander"]:
        cx, cy = P(p)
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 255, 255, 255), outline=(0, 0, 0, 255))
    cx, cy = P(data["hall"]["center"])
    d.ellipse([cx - 2 * r, cy - 2 * r, cx + 2 * r, cy + 2 * r], outline=(255, 120, 0, 255), width=w)
    c = 3 * scale + 2
    for zname, z in data["zones"].items():
        for s in z["seats"]:
            cx, cy = P(s["chair"])
            d.line([(cx - c, cy), (cx + c, cy)], fill=(255, 30, 30, 255), width=w + 1)
            d.line([(cx, cy - c), (cx, cy + c)], fill=(255, 30, 30, 255), width=w + 1)
            if labels:
                d.text((cx + c - 2, cy + 1), s["id"], fill=(255, 120, 120, 255), font=f, stroke_width=2, stroke_fill=(0, 0, 0, 255))
    return im


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "grid":
        name = sys.argv[2]
        box = tuple(map(int, sys.argv[3:7]))
        scale = int(sys.argv[7])
        im = draw(box, scale, grid=True)
        out = HERE / f"_{name}.png"
        im.save(out)
        print(out, im.size)
        return
    full = draw((0, 0, 1676, 938), 1, labels=True)
    full.save(HERE / "overlay.png")
    for name, box in CROPS.items():
        draw(box, 2).save(HERE / f"overlay-{name}.png")
    print("overlays written")


if __name__ == "__main__":
    main()
