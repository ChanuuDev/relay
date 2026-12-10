"""Dock icon (256px squircle) and status badge sheet for the office app."""
from pathlib import Path
from PIL import Image, ImageFilter
import numpy as np

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT.parents[1] / "src" / "web" / "public"


def icon():
    src = Image.open(ROOT / "icon" / "icon-v1.png").convert("RGBA")
    alpha = src.getchannel("A")
    shape = alpha.point(lambda v: 255 if v > 200 else 0)
    shape = shape.filter(ImageFilter.MinFilter(9))  # trim the generated fringe and dark rim
    box = shape.getbbox()
    rgb = src.convert("RGB")
    arr = np.array(rgb).astype(np.float32)
    mask = np.array(shape) > 0
    # bleed inner colours outwards so the resized edge does not pick up dark fringe
    filled = arr.copy()
    known = mask.copy()
    for _ in range(12):
        acc = np.zeros_like(filled)
        cnt = np.zeros(known.shape, np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                shifted = np.roll(np.roll(filled, dy, 0), dx, 1)
                k = np.roll(np.roll(known, dy, 0), dx, 1)
                acc += shifted * k[..., None]
                cnt += k
        grow = (~known) & (cnt > 0)
        filled[grow] = acc[grow] / cnt[grow][:, None]
        known = known | grow
    out = Image.fromarray(filled.clip(0, 255).astype(np.uint8))
    out.putalpha(shape)
    out = out.crop(box)
    # same footprint as the other tile icons: 228 px wide inside a 256 canvas
    side = 228
    w, h = out.size
    scale = side / max(w, h)
    size = (round(w * scale), round(h * scale))
    small = out.convert("RGBa").resize(size, Image.LANCZOS).convert("RGBA")
    canvas = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    x = (256 - size[0]) // 2
    y = 14
    shadow = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    sh = Image.new("RGBA", size, (0, 0, 0, 0))
    sh.putalpha(small.getchannel("A").point(lambda v: int(v * 0.26)))
    shadow.alpha_composite(sh, (x, y + 6))
    shadow = shadow.filter(ImageFilter.GaussianBlur(3))
    canvas.alpha_composite(shadow)
    canvas.alpha_composite(small, (x, y))
    canvas.save(PUBLIC / "icons" / "office.png", optimize=True)
    print("icon", size, (x, y))


def components(alpha: np.ndarray, floor: int = 64):
    from collections import deque
    solid = alpha > floor
    seen = np.zeros_like(solid)
    boxes = []
    H, W = solid.shape
    for y0 in range(H):
        for x0 in range(W):
            if not solid[y0, x0] or seen[y0, x0]:
                continue
            q = deque([(y0, x0)])
            seen[y0, x0] = True
            xs, ys = [x0, x0], [y0, y0]
            n = 0
            while q:
                y, x = q.popleft()
                n += 1
                xs[0] = min(xs[0], x); xs[1] = max(xs[1], x); ys[0] = min(ys[0], y); ys[1] = max(ys[1], y)
                for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                    if 0 <= ny < H and 0 <= nx < W and solid[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        q.append((ny, nx))
            if n > 400:
                boxes.append((xs[0], ys[0], xs[1] + 1, ys[1] + 1))
    return sorted(boxes)


def badges():
    src = Image.open(ROOT / "badges" / "badges-v1.png").convert("RGBA")
    small = src.resize((src.width // 4, src.height // 4), Image.NEAREST)
    boxes = [tuple(v * 4 for v in b) for b in components(np.array(small.getchannel("A")))]
    names = ["working", "ended_tmp", "blocked", "handoff", "done", "ended"]
    assert len(boxes) == 5, boxes
    names = ["working", "blocked", "handoff", "done", "ended"]
    target_h = 15  # logical pixels; the art was drawn on a ~14-16 px grid
    tiles = []
    for (x0, y0, x1, y1) in boxes:
        piece = src.crop((x0, y0, x1, y1))
        scale = target_h / piece.height
        size = (max(1, round(piece.width * scale)), target_h)
        # box-filter in premultiplied space, then harden alpha so the badge stays a crisp pixel sprite
        down = piece.convert("RGBa").resize(size, Image.BOX).convert("RGBA")
        a = np.array(down)
        a[..., 3] = np.where(a[..., 3] > 110, 255, 0)
        tiles.append(Image.fromarray(a))
    pad = 1
    width = sum(t.width + pad for t in tiles) + pad
    sheet = Image.new("RGBA", (width, target_h + 2 * pad), (0, 0, 0, 0))
    rects = {}
    x = pad
    for name, tile in zip(names, tiles):
        sheet.alpha_composite(tile, (x, pad))
        rects[name] = [x, pad, tile.width, tile.height]
        x += tile.width + pad
    (PUBLIC / "office").mkdir(exist_ok=True)
    sheet.save(PUBLIC / "office" / "badges.png", optimize=True)
    sheet.resize((sheet.width * 8, sheet.height * 8), Image.NEAREST).save(ROOT / "badges" / "sheet-x8.png")
    print("badges", rects)


if __name__ == "__main__":
    icon()
    badges()
