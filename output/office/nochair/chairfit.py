"""의자 스프라이트를 줄이고, 지운 배경 위에 [앉은 캐릭터 → 의자] 순으로 얹어 본다.

python chairfit.py NAME HEIGHT DX DY [x0 y0 x1 y1 scale]
  HEIGHT: 의자 높이(배경 px). 의자 기준점(받침 가운데 바닥)을 좌석 점 + (DX, DY)에 둔다(flip이면 DX를 뒤집는다).
  -> chairs/NAME.png(줄인 의자, 기준점은 chairs/NAME.json), _fit-NAME.png
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
ATLAS = Image.open(HERE.parents[2] / "src" / "web" / "public" / "office" / "worker.png").convert("RGBA")
TYPE = ((0, 320, 51, 64), (18, 60))  # 몸체 0 타이핑 첫 칸과 기준점


def scaled_chair(name, height):
    src = Image.open(HERE / "chairs" / f"chair-{name}.png").convert("RGBA")
    src = src.crop(src.getbbox())
    w = round(src.width * height / src.height)
    # premultiplied 줄이기로 가장자리 회색 테두리를 막는다
    small = src.convert("RGBa").resize((w, height), Image.LANCZOS).convert("RGBA")
    a = np.asarray(small).copy()
    a[..., 3] = np.where(a[..., 3] < 40, 0, np.where(a[..., 3] > 215, 255, a[..., 3]))
    small = Image.fromarray(a)
    # 기준점: 맨 아래 30% 안 불투명 픽셀의 가로 가운데, 맨 아래 줄
    alpha = a[..., 3] > 0
    ys, xs = np.nonzero(alpha[int(height * 0.7):])
    anchor = [int(round((xs.min() + xs.max()) / 2)), int(height - 1)]
    return small, anchor


def main():
    name, height, dx, dy = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
    crop = tuple(map(int, sys.argv[5:10])) if len(sys.argv) >= 10 else None
    chair, anchor = scaled_chair(name, height)
    (HERE / "chairs").mkdir(exist_ok=True)
    chair.save(HERE / "chairs" / f"{name}.png")
    (HERE / "chairs" / f"{name}.json").write_text(json.dumps({"anchor": anchor, "offset": [dx, dy], "size": list(chair.size)}), encoding="utf-8")
    L = json.loads((HERE.parent / "hq" / f"{name}-layout.json").read_text(encoding="utf-8"))
    canvas = Image.open(HERE / f"{name}-erased.png").convert("RGBA")
    (sx, sy, sw, sh), (ax, ay) = TYPE
    cell = ATLAS.crop((sx, sy, sx + sw, sy + sh))
    seats = [s for z in L["zones"].values() for s in z["seats"] if not s.get("stand") and "lounge" not in s]
    for seat in sorted(seats, key=lambda s: s["chair"][1]):
        x, y = seat["chair"]
        flip = bool(seat.get("flip"))
        c = cell.transpose(Image.FLIP_LEFT_RIGHT) if flip else cell
        left = x - (sw - ax) if flip else x - ax
        canvas.alpha_composite(c, (int(left), int(y - ay)))
        ch = chair.transpose(Image.FLIP_LEFT_RIGHT) if flip else chair
        cax = chair.width - 1 - anchor[0] if flip else anchor[0]
        ox = -dx if flip else dx
        canvas.alpha_composite(ch, (int(x + ox - cax), int(y + dy - anchor[1])))
    if crop:
        x0, y0, x1, y1, s = crop
        part = canvas.crop((x0, y0, x1, y1))
        part = part.resize((part.width * s, part.height * s), Image.NEAREST)
        part.save(HERE / f"_fit-{name}.png")
    else:
        canvas.save(HERE / f"_fit-{name}.png")
    print(name, "chair", chair.size, "anchor", anchor)


if __name__ == "__main__":
    main()
