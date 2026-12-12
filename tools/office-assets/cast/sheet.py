"""Tile the base stills (alpha-cropped) on a checker-free grey board with labels, for review.
Usage: sheet.py [--work-dir <path>] <version> <out.png> [glob...]"""
import glob
import sys
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from paths import pop_work_dir_arg, resolve_work_dir

_CLI_WORK_DIR, ARGV = pop_work_dir_arg(sys.argv[1:])
HERE = resolve_work_dir("cast", _CLI_WORK_DIR, __file__)
version, out = ARGV[0], ARGV[1]
patterns = ARGV[2:] or [f"avatars/*/base-{version}.png", f"pets/*/base-{version}.png"]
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
out_path = Path(out)
target = out_path if out_path.is_absolute() else HERE / out_path
board.save(target)
print(len(tiles), "tiles ->", target)
