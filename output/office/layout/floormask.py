"""Build a rough floor mask by colour similarity, save mask.png and a tinted preview."""
import sys
import numpy as np
from PIL import Image

SRC = r"C:\workspace\agent-session-chain\output\office\bg\bg-v1.png"
OUT = r"C:\workspace\agent-session-chain\output\office\layout"

# (ref colour, tolerance, max(b-g) or None)
REFS = [
    ((66, 98, 134), 24, 52),   # working floor
    ((70, 90, 133), 24, 52),   # hall floor
    ((190, 105, 63), 30, None),  # blocked orange
    ((212, 128, 75), 30, None),  # blocked orange lit
    ((125, 80, 196), 30, None),  # handoff purple
    ((123, 110, 205), 26, None),  # handoff purple light
    ((91, 120, 87), 26, None),  # done green
]


def build():
    a = np.asarray(Image.open(SRC).convert("RGB")).astype(np.int32)
    m = np.zeros(a.shape[:2], bool)
    bg = a[..., 2] - a[..., 1]
    for ref, tol, maxbg in REFS:
        d = np.sqrt(((a - np.array(ref)) ** 2).sum(-1))
        k = d < tol
        if maxbg is not None:
            k &= bg < maxbg
        m |= k
    return a, m


if __name__ == "__main__":
    a, m = build()
    Image.fromarray((m * 255).astype(np.uint8)).save(OUT + r"\mask.png")
    prev = a.copy()
    prev[~m] = (prev[~m] * 0.35).astype(np.int32)
    prev[m] = (prev[m] * 0.5 + np.array([255, 0, 255]) * 0.5).astype(np.int32)
    Image.fromarray(prev.astype(np.uint8)).save(OUT + r"\mask-preview.png")
    print("floor fraction", m.mean())
