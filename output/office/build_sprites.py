"""Turn sprite-gen's raw-scale extracted frames into the office worker atlas.

sprite-gen extract ran with pixel_unfake off and a cell larger than the art, so every frame is the
keyed component at the row's generated scale (bottom baseline y=712, foot-centroid x=320).
The image model drew some rows larger or smaller than others, so each row is first brought to the
idle row's head height (hair is pose-invariant), then all frames are reduced on one shared grid
with a dominant-colour vote over one shared palette.
"""
import colorsys
import glob
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent
RUNS = [run for run in (ROOT / "char" / "run1", ROOT / "char2" / "run1") if (run / "frames" / "up45" / "seat").exists()]
PUBLIC = ROOT.parents[1] / "src" / "web" / "public" / "office"
OUT_JSON = ROOT / "sprites.json"

BASE_X, BASE_Y = 320, 712           # extraction anchor inside each 640x720 frame
TARGET_STANDING = 56                # logical px from hair tip to soles for the idle pose
PALETTE_SIZE = 40

ROWS = {
    "front_idle": ("down45", "idle", 4, True),
    "back_idle": ("up45", "idle", 4, True),
    "front_walk": ("down45", "walk", 10, True),
    "back_walk": ("up45", "walk", 10, True),
    "sit": ("up45", "sit", 8, False),
    "type": ("up45", "type", 6, True),
    "seat": ("up45", "seat", 3, True),
    # held by the collar and struggling: its own flat run per body (grab/run-a, grab/run-b)
    "grab": ("down45", "grab", 10, True),
    # sitting on a sofa or armchair facing the camera: its own flat run per body (lounge/run-a, lounge/run-b)
    "lounge": ("down45", "lounge", 3, True),
}
GRAB_RUNS = [ROOT / "grab" / "run-a", ROOT / "grab" / "run-b"]
LOUNGE_RUNS = [ROOT / "lounge" / "run-a", ROOT / "lounge" / "run-b"]
# rows added later are reduced on the palette of the rows before them, so the older rows stay pixel-identical
LATE_ROWS = {"lounge"}
REFERENCE = {"down45": "idle", "up45": "idle"}


def load(run, direction, state, body=0):
    folder = (GRAB_RUNS[body] / "frames" / "grab" if state == "grab"
              else LOUNGE_RUNS[body] / "frames" / "lounge" if state == "lounge" else run / "frames" / direction / state)
    files = sorted(glob.glob(str(folder / "frame-[0-9].png")))
    return [np.array(Image.open(f).convert("RGBA")) for f in files]


def purple(a):
    f = a.astype(np.float32) / 255
    r, g, b, al = f[..., 0], f[..., 1], f[..., 2], f[..., 3]
    mx = np.maximum(np.maximum(r, g), b); mn = np.minimum(np.minimum(r, g), b)
    return (al > 0.5) & (b > 0.35) & (r > 0.25) & (g < 0.45 * b) & (r > g + 0.12) & (mx - mn > 0.25)


def hair_height(frames):
    hs = []
    for a in frames:
        ys = np.nonzero(purple(a))[0]
        hs.append(ys.max() - ys.min() + 1)
    return float(np.median(hs))


def main():
    # every body: rows to its own idle head height, then the body to the shared standing height
    frames, factor = {}, {}
    for body, run in enumerate(RUNS):
        rows = {name: load(run, d, s, body) for name, (d, s, _, _) in ROWS.items()}
        ref_hair = {d: hair_height(load(run, d, s)) for d, s in REFERENCE.items()}
        idle = rows["front_idle"][0]
        standing = BASE_Y - np.nonzero(idle[..., 3] > 128)[0].min()
        pitch = standing / TARGET_STANDING
        for name in ROWS:
            frames[(body, name)] = rows[name]
            if name == "grab":
                # a flailing head tilts, so its height lies; compare hair area with the front idle instead
                area = lambda fs: float(np.median([purple(f).sum() for f in fs])) ** 0.5
                factor[(body, name)] = area(rows["front_idle"]) / area(rows[name]) / pitch
            else:
                factor[(body, name)] = ref_hair[ROWS[name][0]] / hair_height(rows[name]) / pitch
        print("body", body, run, "pitch", round(pitch, 2), {k: round(v * pitch, 3) for (b, k), v in factor.items() if b == body})

    # shared palette from every opaque pixel
    samples = np.concatenate([a[a[..., 3] > 128][:, :3] for key, rows in frames.items() if key[1] not in LATE_ROWS for a in rows])
    rng = np.random.default_rng(1)
    samples = samples[rng.choice(len(samples), size=min(len(samples), 400_000), replace=False)]
    side = int(np.ceil(np.sqrt(len(samples))))
    pad = np.zeros((side * side, 3), np.uint8); pad[: len(samples)] = samples; pad[len(samples):] = samples[0]
    quant = Image.fromarray(pad.reshape(side, side, 3)).quantize(colors=PALETTE_SIZE, method=Image.Quantize.MEDIANCUT, kmeans=4)
    palette = np.array(quant.getpalette()[: PALETTE_SIZE * 3], np.float32).reshape(-1, 3)
    luma = palette @ np.array([0.299, 0.587, 0.114], np.float32)
    dark = luma < 60

    def nearest(rgb):
        flat = rgb.reshape(-1, 3).astype(np.float32)
        out = np.empty(len(flat), np.int32)
        for i in range(0, len(flat), 200_000):
            d = ((flat[i:i + 200_000, None, :] - palette[None]) ** 2).sum(-1)
            out[i:i + 200_000] = d.argmin(1)
        return out.reshape(rgb.shape[:2])

    cells = {}
    bounds = [0, 0, 0, 0]  # left, top, right, bottom extents relative to anchor (logical px)
    for key, rows in frames.items():
        f = factor[key]
        out_rows = []
        for a in rows:
            alpha = a[..., 3] > 128
            ys, xs = np.nonzero(alpha)
            idx = nearest(a[..., :3])
            ox = np.floor((xs - BASE_X) * f).astype(np.int64)
            oy = np.floor((ys - BASE_Y) * f).astype(np.int64)
            x0, y0 = ox.min(), oy.min()
            w, h = ox.max() - x0 + 1, oy.max() - y0 + 1
            cell = (oy - y0) * w + (ox - x0)
            # coverage: opaque source pixels per output pixel vs block area
            area = np.zeros(w * h, np.float32)
            gx = np.floor((np.arange(a.shape[1]) - BASE_X) * f).astype(np.int64)
            gy = np.floor((np.arange(a.shape[0]) - BASE_Y) * f).astype(np.int64)
            cx = np.bincount(np.clip(gx - x0, 0, w - 1), minlength=w)[:w].astype(np.float32)
            cy = np.bincount(np.clip(gy - y0, 0, h - 1), minlength=h)[:h].astype(np.float32)
            area = (cy[:, None] * cx[None, :]).reshape(-1)
            cover = np.bincount(cell, minlength=w * h).astype(np.float32)
            votes = np.bincount(cell * PALETTE_SIZE + idx[ys, xs], minlength=w * h * PALETTE_SIZE).reshape(w * h, PALETTE_SIZE).astype(np.float32)
            # keep 1px outlines: a dark colour with a solid share of the block wins
            dark_votes = votes[:, dark].sum(1)
            best = votes.argmax(1)
            dark_best = np.where(dark)[0][votes[:, dark].argmax(1)] if dark.any() else best
            use_dark = dark_votes >= 0.38 * np.maximum(cover, 1)
            choice = np.where(use_dark, dark_best, best)
            opaque = cover >= 0.5 * np.maximum(area, 1)
            img = np.zeros((w * h, 4), np.uint8)
            img[:, :3] = palette[choice].astype(np.uint8)
            img[:, 3] = np.where(opaque, 255, 0)
            img = img.reshape(h, w, 4)
            out_rows.append((img, int(-x0), int(-y0)))
            bounds = [min(bounds[0], x0), min(bounds[1], y0), max(bounds[2], x0 + w), max(bounds[3], y0 + h)]
        cells[key] = out_rows

    # one frame size for all: pad each frame around the shared anchor
    left, top, right, bottom = bounds
    fw, fh = right - left + 2, bottom - top + 2
    ax, ay = -left + 1, -top + 1
    order = list(frames)
    cols = max(len(cells[n]) for n in order)
    atlas = Image.new("RGBA", (cols * fw, len(order) * fh), (0, 0, 0, 0))
    meta = {"frame": [int(fw), int(fh)], "bodies": [{} for _ in RUNS]}
    for row, key in enumerate(order):
        body, name = key
        rects = []
        for col, (img, axi, ayi) in enumerate(cells[key]):
            atlas.alpha_composite(Image.fromarray(img), (col * fw + ax - axi, row * fh + ay - ayi))
            rects.append([col * fw, row * fh, fw, fh])
        d, s, fps, loop = ROWS[name]
        top_row = min(int(np.nonzero(np.array(atlas.crop((r[0], r[1], r[0] + fw, r[1] + fh)))[..., 3])[0].min()) for r in rects)
        meta["bodies"][body][name] = {"frames": [[int(v) for v in r] for r in rects], "fps": fps, "loop": loop, "anchor": [int(ax), int(ay)], "top": int(top_row)}

    # recolour regions for every palette colour that survived
    used = np.unique(np.array(atlas)[np.array(atlas)[..., 3] > 0][:, :3], axis=0)
    regions = []
    for r, g, b in used.tolist():
        h, l, s = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
        hue = h * 360
        region = None
        if s > 0.25 and 250 <= hue <= 300 and l > 0.15:
            region = 0  # hair
        elif s > 0.35 and 180 <= hue < 212 and l > 0.32:
            region = 1  # shirt
        elif 212 <= hue <= 250 and s > 0.2 and 0.1 < l < 0.5:
            region = 2  # pants
        elif (hue <= 45 or hue >= 345) and s > 0.25 and l > 0.42:
            region = 3  # skin
        if "--colours" in sys.argv:
            print(f"#{r:02x}{g:02x}{b:02x} h={hue:5.1f} s={s:.2f} l={l:.2f} -> {region}")
        if region is not None:
            regions.append([int((r << 16) | (g << 8) | b), region])
    bases = {}
    for index, key in enumerate(["hair", "shirt", "pants", "skin"]):
        mask = np.zeros(atlas.size[::-1], bool)
        arr = np.array(atlas)
        codes = (arr[..., 0].astype(np.int64) << 16) | (arr[..., 1].astype(np.int64) << 8) | arr[..., 2]
        members = [c for c, reg in regions if reg == index]
        mask = np.isin(codes, members) & (arr[..., 3] > 0)
        pix = arr[mask][:, :3].astype(np.float32) / 255
        mean = pix.mean(0) if len(pix) else np.array([0.5, 0.5, 0.5])
        h, l, s = colorsys.rgb_to_hls(*mean)
        bases[key] = [round(float(h) * 360, 2), round(float(s), 4), round(float(l), 4)]
    meta["palette"] = regions
    meta["bases"] = bases
    meta["scale"] = 1
    PUBLIC.mkdir(parents=True, exist_ok=True)
    atlas.save(PUBLIC / "worker.png", optimize=True)
    OUT_JSON.write_bytes(json.dumps(meta, ensure_ascii=False).encode())
    atlas.resize((atlas.width * 3, atlas.height * 3), Image.NEAREST).save(ROOT / "char" / "atlas-x3.png")
    print("frame", fw, fh, "anchor", ax, ay, "atlas", atlas.size, "colours", len(used), "recolour", len(regions), bases)


if __name__ == "__main__":
    main()
