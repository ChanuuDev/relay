"""사옥 그림의 한 부분을 격자와 좌표 눈금을 얹어 확대한다. 좌석·길 좌표를 찍을 때 본다.

python grid.py IMG x0 y0 x1 y1 [SCALE] [OUT]
  10px마다 옅은 선, 50px마다 진한 선과 좌표 숫자. layout JSON이 있으면(--layout 파일) 좌석·노드도 그린다.
"""
import json
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent


def font(size):
    for name in ("arialbd.ttf", "arial.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            pass
    return ImageFont.load_default()


def draw_layout(d, layout, P, f):
    nodes = dict(layout.get("nodes", {}))
    for a, b in layout.get("edges", []):
        if a in nodes and b in nodes:
            d.line([P(nodes[a]), P(nodes[b])], fill=(255, 230, 0, 230), width=2)
    for nid, pt in nodes.items():
        x, y = P(pt)
        d.ellipse([x - 4, y - 4, x + 4, y + 4], fill=(255, 230, 0, 255), outline=(0, 0, 0, 255))
        d.text((x + 5, y + 2), nid, fill=(0, 0, 0, 255), font=f)
    for zone in layout.get("zones", {}).values():
        for seat in zone["seats"]:
            x, y = P(seat["chair"])
            color = (0, 200, 255, 255) if seat.get("stand") else (255, 0, 90, 255)
            d.ellipse([x - 6, y - 6, x + 6, y + 6], outline=color, width=3)
            d.text((x + 7, y - 14), seat["id"] + ("<" if seat.get("flip") else ""), fill=color, font=f)
            ax, ay = P(nodes.get(seat["approach"], seat["chair"]))
            d.line([(x, y), (ax, ay)], fill=color, width=1)
    hall = layout.get("hall")
    if hall:
        for pt in hall.get("spawn", []):
            x, y = P(pt)
            d.rectangle([x - 3, y - 3, x + 3, y + 3], outline=(0, 255, 120, 255), width=2)
        for pt in hall.get("wander", []):
            x, y = P(pt)
            d.rectangle([x - 3, y - 3, x + 3, y + 3], outline=(160, 90, 255, 255), width=2)
    for zone, poly in layout.get("areas", {}).items():
        pts = [P(p) for p in poly]
        d.line(pts + [pts[0]], fill=(255, 255, 255, 200), width=2)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--layout=")]
    layout_arg = next((a.split("=", 1)[1] for a in sys.argv[1:] if a.startswith("--layout=")), None)
    img = args[0]
    x0, y0, x1, y1 = map(int, args[1:5])
    scale = int(args[5]) if len(args) > 5 else 3
    out = args[6] if len(args) > 6 else "_grid.png"
    im = Image.open(HERE / img).convert("RGB").crop((x0, y0, x1, y1))
    im = im.resize(((x1 - x0) * scale, (y1 - y0) * scale), Image.NEAREST)
    d = ImageDraw.Draw(im, "RGBA")
    f = font(13)
    for gx in range((x0 // 10 + 1) * 10, x1, 10):
        strong = gx % 50 == 0
        px = (gx - x0) * scale
        d.line([(px, 0), (px, im.height)], fill=(0, 0, 0, 110 if strong else 35), width=1)
        if strong:
            d.text((px + 2, 2), str(gx), fill=(255, 0, 0, 255), font=f)
    for gy in range((y0 // 10 + 1) * 10, y1, 10):
        strong = gy % 50 == 0
        py = (gy - y0) * scale
        d.line([(0, py), (im.width, py)], fill=(0, 0, 0, 110 if strong else 35), width=1)
        if strong:
            d.text((2, py + 2), str(gy), fill=(255, 0, 0, 255), font=f)
    if layout_arg:
        layout = json.loads((HERE / layout_arg).read_text(encoding="utf-8"))
        draw_layout(d, layout, lambda p: ((p[0] - x0) * scale, (p[1] - y0) * scale), f)
    im.save(HERE / out)
    print(out, im.size)


if __name__ == "__main__":
    main()
