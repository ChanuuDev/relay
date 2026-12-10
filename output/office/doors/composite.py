"""Paste the opened doorways back into the lobby background, only around the four doors and only where they changed."""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
ORIGIN = (460, 290)
SIZE = (720, 480)

bg = Image.open(HERE.parent / "lobby" / "bg-lobby.png").convert("RGB")
edit = Image.open(HERE / "doors-v1.png").convert("RGB").resize(SIZE, Image.LANCZOS)
crop = bg.crop((*ORIGIN, ORIGIN[0] + SIZE[0], ORIGIN[1] + SIZE[1]))

doors = Image.new("L", SIZE, 0)
draw = ImageDraw.Draw(doors)
for box in [(292, 50, 450, 160), (55, 110, 150, 275), (565, 150, 665, 310), (292, 315, 450, 430)]:
    draw.rectangle(box, fill=255)

diff = np.abs(np.asarray(edit, np.int16) - np.asarray(crop, np.int16)).sum(-1)
changed = Image.fromarray(((diff > 50) * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(11)).filter(ImageFilter.MinFilter(3))
mask = Image.fromarray(np.minimum(np.asarray(changed), np.asarray(doors)).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.5))

out = bg.copy()
out.paste(Image.composite(edit, crop, mask), ORIGIN)
out.save(HERE / "bg-doors.png")
out.crop((ORIGIN[0], ORIGIN[1], ORIGIN[0] + SIZE[0], ORIGIN[1] + SIZE[1])).resize((SIZE[0] * 2, SIZE[1] * 2), Image.NEAREST).save(HERE / "view.png")
print("saved")
