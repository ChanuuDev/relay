import glob, colorsys
import numpy as np
from PIL import Image

def hair_box(path):
    a = np.array(Image.open(path).convert("RGBA")).astype(np.float32) / 255
    r, g, b, al = a[..., 0], a[..., 1], a[..., 2], a[..., 3]
    mx = np.maximum(np.maximum(r, g), b); mn = np.minimum(np.minimum(r, g), b)
    # purple: blue and red high, green low
    purple = (al > 0.5) & (b > 0.35) & (r > 0.25) & (g < 0.45 * b) & (r > g + 0.12) & (mx - mn > 0.25)
    ys, xs = np.nonzero(purple)
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1, purple.sum()

for state in sorted(glob.glob("frames/*/*")):
    rows = []
    for f in sorted(glob.glob(state + "/frame-[0-9].png")):
        x0, y0, x1, y1, n = hair_box(f)
        rows.append((x1 - x0, y1 - y0, n))
    w = np.median([r[0] for r in rows]); h = np.median([r[1] for r in rows]); n = np.median([r[2] for r in rows])
    print(state.replace("\\", "/"), "hairW", w, "hairH", h, "area", n, "sqrtA", round(n ** 0.5, 1))
