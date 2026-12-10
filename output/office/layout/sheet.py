"""Contact sheet of zoomed crops around points.

usage: python sheet.py out.png scale half name:x,y name:x,y ...
Each tile is (2*half)x(2*half) source px centred on the point, gridded every 5 px,
labelled with absolute coords; the given point is marked with a small red cross.
"""
import sys
from PIL import Image, ImageDraw, ImageFont

SRC = r"C:\workspace\agent-session-chain\output\office\bg\bg-v1.png"


def main():
    out = sys.argv[1]
    scale = int(sys.argv[2])
    half = int(sys.argv[3])
    items = []
    for a in sys.argv[4:]:
        name, xy = a.split(":")
        x, y = map(int, xy.split(","))
        items.append((name, x, y))
    im = Image.open(SRC).convert("RGB")
    try:
        font = ImageFont.truetype("arial.ttf", 12)
    except Exception:
        font = ImageFont.load_default()
    tw = th = 2 * half * scale
    cols = min(4, len(items))
    rows = (len(items) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * (tw + 6), rows * (th + 22)), (20, 20, 20))
    for i, (name, cx, cy) in enumerate(items):
        x0, y0 = cx - half, cy - half
        c = im.crop((x0, y0, x0 + 2 * half, y0 + 2 * half)).resize((tw, th), Image.NEAREST)
        d = ImageDraw.Draw(c, "RGBA")
        for gx in range(x0 - x0 % 5, x0 + 2 * half + 1, 5):
            if gx < x0:
                continue
            p = (gx - x0) * scale
            d.line([(p, 0), (p, th)], fill=(255, 255, 0, 130 if gx % 10 == 0 else 40))
            if gx % 10 == 0:
                d.text((p + 1, 1), str(gx), fill=(255, 255, 0), font=font)
        for gy in range(y0 - y0 % 5, y0 + 2 * half + 1, 5):
            if gy < y0:
                continue
            p = (gy - y0) * scale
            d.line([(0, p), (tw, p)], fill=(0, 255, 255, 130 if gy % 10 == 0 else 40))
            if gy % 10 == 0:
                d.text((1, p + 1), str(gy), fill=(0, 255, 255), font=font)
        px, py = (cx - x0) * scale + scale // 2, (cy - y0) * scale + scale // 2
        d.line([(px - 8, py), (px + 8, py)], fill=(255, 0, 0), width=2)
        d.line([(px, py - 8), (px, py + 8)], fill=(255, 0, 0), width=2)
        col, row = i % cols, i // cols
        ox, oy = col * (tw + 6), row * (th + 22)
        sheet.paste(c, (ox, oy + 20))
        ImageDraw.Draw(sheet).text((ox + 2, oy + 3), f"{name} ({cx},{cy})", fill=(255, 255, 255), font=font)
    sheet.save(out)
    print(out, sheet.size)


if __name__ == "__main__":
    main()
