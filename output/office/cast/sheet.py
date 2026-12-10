"""Tile the base stills (alpha-cropped) on a checker-free grey board with labels, for review.
Usage: sheet.py <version> <out.png> [glob...]"""
import glob
import sys
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
version, out = sys.argv[1], sys.argv[2]
patterns = sys.argv[3:] or [f"avatars/*/base-{version}.png", f"pets/*/base-{version}.png"]
files = [Path(f) for p in patterns for f in sorted(glob.glob(str(HERE / p)))]
tiles = []
for f in files:
    im = Image.open(f).convert("RGBA")
    box = im.getchannel("A").point(lambda a: 255 if a > 128 else 0).getbbox()
    if box:
        im = im.crop(box)
    im.thumbnail((260, 300), Image.NEAREST)
    tiles.append((f.parent.name, im))
cols = 6
w, h = 280, 340
board = Image.new("RGBA", (cols * w, ((len(tiles) + cols - 1) // cols) * h), (120, 128, 140, 255))
draw = ImageDraw.Draw(board)
for i, (name, im) in enumerate(tiles):
    x, y = (i % cols) * w, (i // cols) * h
    board.alpha_composite(im, (x + (w - im.width) // 2, y + 10 + (300 - im.height)))
    draw.text((x + 8, y + h - 24), name, fill=(255, 255, 255, 255))
board.save(HERE / out)
print(len(tiles), "tiles ->", out)
