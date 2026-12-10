"""좌석(책상 의자) 자리의 의자만 의자 없는 그림에서 가져와 원본에 합성한다. 나머지 픽셀은 원본 그대로.

python erase.py NAME  -> NAME-erased.png, _NAME-erased-view.png
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

from masks import chair_mask, layout, load

HERE = Path(__file__).resolve().parent


def main(name):
    a, b = load(name)
    L = layout(name)
    full = np.zeros(a.shape[:2], bool)
    for zone in L["zones"].values():
        for seat in zone["seats"]:
            if seat.get("stand") or "lounge" in seat:
                continue
            x, y = seat["chair"]
            m, (x0, y0) = chair_mask(a, b, x, y)
            full[y0:y0 + m.shape[0], x0:x0 + m.shape[1]] |= m
    full = ndimage.binary_dilation(full, iterations=3)
    alpha = Image.fromarray((full * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2))
    orig = Image.fromarray(a.astype(np.uint8))
    noc = Image.fromarray(b.astype(np.uint8))
    out = Image.composite(noc, orig, alpha)
    out.save(HERE / f"{name}-erased.png")
    print(name, "erased px", int(full.sum()))


if __name__ == "__main__":
    main(sys.argv[1])
