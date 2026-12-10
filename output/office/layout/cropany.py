"""Zoomed crop of any image with grid. usage: python cropany.py src x0 y0 x1 y1 scale out [step]"""
import sys
from PIL import Image, ImageDraw, ImageFont

src = sys.argv[1]
x0, y0, x1, y1, scale = map(int, sys.argv[2:7])
out = sys.argv[7]
step = int(sys.argv[8]) if len(sys.argv) > 8 else 10
im = Image.open(src).convert("RGB")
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
    d.line([(px, 0), (px, c.height)], fill=(255, 255, 0, 140 if major else 45))
    if major:
        d.text((px + 2, 2), str(x), fill=(255, 255, 0, 255), font=font)
for y in range((y0 // step) * step, y1 + 1, step):
    if y < y0:
        continue
    py = (y - y0) * scale
    major = y % 50 == 0
    d.line([(0, py), (c.width, py)], fill=(0, 255, 255, 140 if major else 45))
    if major:
        d.text((2, py + 2), str(y), fill=(0, 255, 255, 255), font=font)
c.save(out)
print(out, c.size)
