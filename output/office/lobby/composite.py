"""Paste the edited lobby room back into the background, only where the DONE room changed."""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
ORIGIN = (374, 330)
SIZE = (912, 608)

bg = Image.open(HERE.parent / "bg" / "bg-v1.png").convert("RGB")
edit = Image.open(HERE / "lobby-v1.png").convert("RGB").resize(SIZE, Image.LANCZOS)
crop = bg.crop((*ORIGIN, ORIGIN[0] + SIZE[0], ORIGIN[1] + SIZE[1]))

# the DONE room and its walls inside the crop (crop pixels)
room = Image.new("L", SIZE, 0)
ImageDraw.Draw(room).polygon([(0, 370), (355, 272), (585, 285), (912, 440), (912, 608), (0, 608)], fill=255)

diff = np.abs(np.asarray(edit, np.int16) - np.asarray(crop, np.int16)).sum(-1)
changed = Image.fromarray(((diff > 60) * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(15)).filter(ImageFilter.MinFilter(5))
mask = Image.fromarray(np.minimum(np.asarray(changed), np.asarray(room)).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.5))

out = bg.copy()
patch = Image.composite(edit, crop, mask)
out.paste(patch, ORIGIN)
out.save(HERE / "bg-lobby.png")
mask.save(HERE / "mask.png")
print("saved", out.size)
