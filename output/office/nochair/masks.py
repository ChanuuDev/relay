"""원본과 의자 없는 그림의 차이로 좌석마다 의자 픽셀을 찾는다.

python masks.py NAME [seat ...]  -> _NAME-<seat>.png 확대 보기(빨강: 의자, 노랑: 등받이로 남길 부분)
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

HERE = Path(__file__).resolve().parent
HQ = HERE.parent / "hq"
BOX = (-56, -84, 56, 42)  # 좌석 점 기준으로 의자를 찾는 상자


def load(name):
    a = Image.open(HERE / f"{name}.png").convert("RGB")
    b = Image.open(HERE / f"{name}-nochair.png").convert("RGB")
    if b.size != a.size:
        b = b.resize(a.size, Image.LANCZOS)
    return np.asarray(a).astype(np.int32), np.asarray(b).astype(np.int32)


def layout(name):
    return json.loads((HQ / f"{name}-layout.json").read_text(encoding="utf-8"))


def chair_mask(a, b, x, y, threshold=70):
    h, w = a.shape[:2]
    x0, y0, x1, y1 = max(0, x + BOX[0]), max(0, y + BOX[1]), min(w, x + BOX[2]), min(h, y + BOX[3])
    d = np.abs(a[y0:y1, x0:x1] - b[y0:y1, x0:x1]).sum(-1)
    m = d > threshold
    m = ndimage.binary_opening(m, iterations=1)
    m = ndimage.binary_closing(m, iterations=2)
    m = ndimage.binary_fill_holes(m)
    lab, n = ndimage.label(m)
    if n == 0:
        return np.zeros_like(m), (x0, y0)
    # 좌석 점에 가장 가까운 덩어리(들): 좌석 점 주변 20px 안에 닿는 덩어리를 모두 고른다
    ys, xs = np.nonzero(lab)
    near = np.hypot(xs + x0 - x, ys + y0 - (y - 22)) < 34
    keep = set(np.unique(lab[ys[near], xs[near]]).tolist()) - {0}
    if not keep:
        sizes = ndimage.sum(m, lab, range(1, n + 1))
        keep = {int(np.argmax(sizes)) + 1}
    return np.isin(lab, list(keep)), (x0, y0)


def split(mask, origin, x, y, flip, k):
    """의자 픽셀 중 보는 사람 쪽(등받이) 부분. flip이면 왼쪽 위를 보므로 오른쪽 아래가 등받이."""
    ys, xs = np.nonzero(mask)
    px, py = xs + origin[0] - x, ys + origin[1] - y
    score = (px + 2 * py) if flip else (-px + 2 * py)
    out = np.zeros_like(mask)
    sel = score >= k
    out[ys[sel], xs[sel]] = True
    return out


def show(name, seats, k):
    a, b = load(name)
    L = layout(name)
    allseats = {s["id"]: s for z in L["zones"].values() for s in z["seats"]}
    for sid in seats:
        s = allseats[sid]
        x, y = s["chair"]
        m, o = chair_mask(a, b, x, y)
        back = split(m, o, x, y, bool(s.get("flip")), k)
        crop = a[o[1]:o[1] + m.shape[0], o[0]:o[0] + m.shape[1]].astype(np.uint8).copy()
        vis = crop.copy()
        vis[m] = (vis[m] * 0.4 + np.array([255, 0, 0]) * 0.6).astype(np.uint8)
        vis[back] = (crop[back] * 0.4 + np.array([255, 230, 0]) * 0.6).astype(np.uint8)
        im = Image.fromarray(np.concatenate([crop, vis], 1)).resize((m.shape[1] * 8, m.shape[0] * 4), Image.NEAREST)
        d = ImageDraw.Draw(im)
        cx, cy = (x - o[0]) * 4, (y - o[1]) * 4
        d.ellipse([cx - 4, cy - 4, cx + 4, cy + 4], outline=(0, 255, 255))
        im.save(HERE / f"_{name}-{sid}.png")
        print(sid, "chair px", int(m.sum()), "back px", int(back.sum()))


if __name__ == "__main__":
    name = sys.argv[1]
    k = int(next((a.split("=")[1] for a in sys.argv if a.startswith("k=")), "-10"))
    show(name, [a for a in sys.argv[2:] if not a.startswith("k=")], k)
