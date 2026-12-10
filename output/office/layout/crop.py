"""Zoomed crop with labelled pixel grid.

usage: python crop.py x0 y0 x1 y1 [scale] [out] [step]
"""
import sys
from PIL import Image, ImageDraw, ImageFont

SRC = r"C:\workspace\agent-session-chain\output\office\bg\bg-v1.png"


def main():
    x0, y0, x1, y1 = map(int, sys.argv[1:5])
    scale = int(sys.argv[5]) if len(sys.argv) > 5 else 4
    out = sys.argv[6] if len(sys.argv) > 6 else r"C:\workspace\agent-session-chain\output\office\layout\_crop.png"
    step = int(sys.argv[7]) if len(sys.argv) > 7 else 10
    im = Image.open(SRC).convert("RGB")
    c = im.crop((x0, y0, x1, y1)).resize(((x1 - x0) * scale, (y1 - y0) * scale), Image.NEAREST)
    d = ImageDraw.Draw(c, "RGBA")
    try:
        font = ImageFont.truetype("arial.ttf", 11)
    except Exception:
        font = ImageFont.load_default()
    for x in range((x0 // step) * step, x1 + 1, step):
        if x < x0:
            continue
        px = (x - x0) * scale
        major = x % 50 == 0
        d.line([(px, 0), (px, c.height)], fill=(255, 255, 0, 150 if major else 60), width=1)
        if major:
            d.text((px + 2, 2), str(x), fill=(255, 255, 0, 255), font=font)
    for y in range((y0 // step) * step, y1 + 1, step):
        if y < y0:
            continue
        py = (y - y0) * scale
        major = y % 50 == 0
        d.line([(0, py), (c.width, py)], fill=(0, 255, 255, 150 if major else 60), width=1)
        if major:
            d.text((2, py + 2), str(y), fill=(0, 255, 255, 255), font=font)
    c.save(out)
    print(out, c.size)


if __name__ == "__main__":
    main()
