"""Bake the office cast: every avatar body into worker.png and every pet into pets.png, with their TypeScript data.

sprite-gen extracted each row at the scale the image model drew it (cell 640x720, no pixel un-faking, feet on
y=712 at x=320). The model draws some rows larger or smaller than others, so every row is first brought to its
reference row's size (avatars: the purple hair's height, or its area for the flailing grab; pets: the square root
of the body's area), then the body to its target height, then reduced on one grid with a dominant-colour vote over
a palette of its own. The two bodies already shipped (worker-v4.png) are copied pixel for pixel.

Usage: build_cast.py [--only-pets | --only-avatars] [--preview] [--work-dir <path>]
"""
import colorsys
import glob
import json
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from paths import find_repo_root, pop_work_dir_arg, resolve_source_dir, resolve_work_dir

_CLI_WORK_DIR, ARGV = pop_work_dir_arg(sys.argv[1:])
HERE = resolve_source_dir("cast", _CLI_WORK_DIR)
REPO = find_repo_root(__file__)
PUBLIC = REPO / "src" / "web" / "public" / "office"
DATA = REPO / "src" / "web" / "lib" / "office"
BASE_X, BASE_Y = 320, 712

AVATAR_ROWS = {  # anim: (direction, state, fps, loop)
    "front_idle": ("down45", "idle", 4, True),
    "back_idle": ("up45", "idle", 4, True),
    "front_walk": ("down45", "walk", 10, True),
    "back_walk": ("up45", "walk", 10, True),
    "sit": ("up45", "sit", 8, False),
    "type": ("up45", "type", 6, True),
    "seat": ("up45", "seat", 3, True),
    "grab": ("down45", "grab", 10, True),
    "lounge": ("down45", "lounge", 3, True),
}
PET_ROWS = {
    "front_idle": ("down45", "idle", 4, True),
    "back_idle": ("up45", "idle", 4, True),
    "front_walk": ("down45", "walk", 10, True),
    "back_walk": ("up45", "walk", 10, True),
    "cry": ("down45", "cry", 6, True),
    "jump": ("down45", "jump", 10, True),
    "sleep": ("down45", "sleep", 2, True),
    "interact": ("down45", "interact", 6, True),
}
IDLE_SEQUENCE = [0, 1, 0, 1, 0, 1, 3, 2, 3, 1, 0, 1]
# standing height (logical px, hair tip to soles) per avatar; the kindergartner is a head shorter
AVATAR_HEIGHT = {"a02-kinder": 50}
DEFAULT_HEIGHT = 56
# standing height of each pet's idle pose (logical px)
PET_HEIGHT = {"p01-rabbit": 27, "p02-squirrel": 22, "p03-cat": 22, "p04-ferret": 16, "p05-panda": 25, "p06-dog": 25, "p07-turtle": 17}
PET_SPECIES = {"p01-rabbit": "rabbit", "p02-squirrel": "squirrel", "p03-cat": "cat", "p04-ferret": "ferret", "p05-panda": "panda", "p06-dog": "dog", "p07-turtle": "turtle"}
REGIONS = ["hair", "shirt", "pants", "skin"]


def frames_of(run, direction, state):
    files = sorted(glob.glob(str(run / "frames" / direction / state / "frame-[0-9].png")))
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
        if len(ys):
            hs.append(ys.max() - ys.min() + 1)
    return float(np.median(hs))


def hair_area(frames):
    return float(np.median([purple(f).sum() for f in frames])) ** 0.5


def body_area(frames):
    return float(np.median([(f[..., 3] > 128).sum() for f in frames])) ** 0.5


def standing(frames):
    return float(np.median([BASE_Y - np.nonzero(f[..., 3] > 128)[0].min() for f in frames]))


def quantizer(frames_list, size):
    samples = np.concatenate([a[a[..., 3] > 128][:, :3] for a in frames_list])
    rng = np.random.default_rng(1)
    samples = samples[rng.choice(len(samples), size=min(len(samples), 300_000), replace=False)]
    side = int(np.ceil(np.sqrt(len(samples))))
    pad = np.zeros((side * side, 3), np.uint8); pad[: len(samples)] = samples; pad[len(samples):] = samples[0]
    quant = Image.fromarray(pad.reshape(side, side, 3)).quantize(colors=size, method=Image.Quantize.MEDIANCUT, kmeans=4)
    palette = np.array(quant.getpalette()[: size * 3], np.float32).reshape(-1, 3)
    return palette


def reduce(a, factor, palette):
    """One frame at the generated scale -> logical pixels on the shared grid, with the dominant palette colour per block."""
    size = len(palette)
    luma = palette @ np.array([0.299, 0.587, 0.114], np.float32)
    dark = luma < 60
    alpha = a[..., 3] > 128
    ys, xs = np.nonzero(alpha)
    flat = a[..., :3].reshape(-1, 3).astype(np.float32)
    idx = np.empty(len(flat), np.int32)
    for i in range(0, len(flat), 200_000):
        d = ((flat[i:i + 200_000, None, :] - palette[None]) ** 2).sum(-1)
        idx[i:i + 200_000] = d.argmin(1)
    idx = idx.reshape(a.shape[:2])
    ox = np.floor((xs - BASE_X) * factor).astype(np.int64)
    oy = np.floor((ys - BASE_Y) * factor).astype(np.int64)
    x0, y0 = ox.min(), oy.min()
    w, h = ox.max() - x0 + 1, oy.max() - y0 + 1
    cell = (oy - y0) * w + (ox - x0)
    gx = np.floor((np.arange(a.shape[1]) - BASE_X) * factor).astype(np.int64)
    gy = np.floor((np.arange(a.shape[0]) - BASE_Y) * factor).astype(np.int64)
    cx = np.bincount(np.clip(gx - x0, 0, w - 1), minlength=w)[:w].astype(np.float32)
    cy = np.bincount(np.clip(gy - y0, 0, h - 1), minlength=h)[:h].astype(np.float32)
    area = (cy[:, None] * cx[None, :]).reshape(-1)
    cover = np.bincount(cell, minlength=w * h).astype(np.float32)
    votes = np.bincount(cell * size + idx[ys, xs], minlength=w * h * size).reshape(w * h, size).astype(np.float32)
    dark_votes = votes[:, dark].sum(1)
    best = votes.argmax(1)
    dark_best = np.where(dark)[0][votes[:, dark].argmax(1)] if dark.any() else best
    choice = np.where(dark_votes >= 0.38 * np.maximum(cover, 1), dark_best, best)
    opaque = cover >= 0.5 * np.maximum(area, 1)
    img = np.zeros((w * h, 4), np.uint8)
    img[:, :3] = palette[choice].astype(np.uint8)
    img[:, 3] = np.where(opaque, 255, 0)
    return img.reshape(h, w, 4), int(-x0), int(-y0)


def classify(rgb):
    """Recolour region of one palette colour: 0 hair (vivid purple), 1 shirt (bright cyan), 2 pants (dark navy), 3 skin (peach)."""
    r, g, b = rgb
    h, l, s = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
    hue = h * 360
    if s > 0.25 and 250 <= hue <= 305 and l > 0.15:
        return 0
    if s > 0.35 and 168 <= hue < 212 and l > 0.3:
        return 1
    if 212 <= hue <= 250 and s > 0.18 and 0.08 < l < 0.5:
        return 2
    if 5 <= hue <= 38 and s > 0.3 and l > 0.5:
        return 3
    return None


def bake_avatar(key):
    run = HERE / "avatars" / key / "run1"
    rows = {name: frames_of(run, d, s) for name, (d, s, _, _) in AVATAR_ROWS.items()}
    missing = [name for name, fr in rows.items() if not fr]
    if missing:
        raise SystemExit(f"{key}: missing rows {missing}")
    pitch = standing(rows["front_idle"]) / AVATAR_HEIGHT.get(key, DEFAULT_HEIGHT)
    # Long hair, twin tails and ponytails swing with the pose, so the hair's height is no ruler here. Standing rows are
    # matched by the whole body's height to the idle of their direction; the sit row by its first (standing) cell; the
    # seated rows by the sit row's last (seated) cell; the sofa by the hair's height; the flailing grab by the hair's area.
    height = lambda frame: float(BASE_Y - np.nonzero(frame[..., 3] > 128)[0].min())
    factors = {
        "front_idle": 1 / pitch,
        "back_idle": standing(rows["front_idle"]) / standing(rows["back_idle"]) / pitch,
        "front_walk": standing(rows["front_idle"]) / standing(rows["front_walk"]) / pitch,
    }
    factors["back_walk"] = factors["back_idle"] * standing(rows["back_idle"]) / standing(rows["back_walk"])
    factors["sit"] = factors["back_idle"] * standing(rows["back_idle"]) / height(rows["sit"][0])
    seated = height(rows["sit"][-1])
    factors["type"] = factors["sit"] * seated / standing(rows["type"])
    factors["seat"] = factors["sit"] * seated / standing(rows["seat"])
    factors["lounge"] = hair_height(rows["front_idle"]) / hair_height(rows["lounge"]) / pitch
    factors["grab"] = hair_area(rows["front_idle"]) / hair_area(rows["grab"]) / pitch
    palette = quantizer([a for fr in rows.values() for a in fr], 36)
    cells = {name: [reduce(a, factors[name], palette) for a in rows[name]] for name in AVATAR_ROWS}
    print(key, "pitch", round(pitch, 2), {k: round(v * pitch, 3) for k, v in factors.items()})
    return cells


def stub_rows(key):
    """Until the motion rows exist: the base still, feet at the extraction anchor, as every frame of every row."""
    im = Image.open(HERE / "pets" / key / "base-v1.png").convert("RGBA")
    box = im.getchannel("A").point(lambda a: 255 if a > 128 else 0).getbbox()
    im = im.crop(box)
    canvas = Image.new("RGBA", (640, 720), (0, 0, 0, 0))
    canvas.alpha_composite(im, (BASE_X - im.width // 2, BASE_Y + 1 - im.height))
    a = np.array(canvas)
    return {name: [a] for name in PET_ROWS}


def bake_pet(key):
    run = HERE / "pets" / key / "run1"
    rows = stub_rows(key) if STUB else {name: frames_of(run, d, s) for name, (d, s, _, _) in PET_ROWS.items()}
    missing = [name for name, fr in rows.items() if not fr]
    if missing:
        raise SystemExit(f"{key}: missing rows {missing}")
    pitch = standing(rows["front_idle"]) / PET_HEIGHT[key]
    ref = body_area(rows["front_idle"])
    factors = {}
    for name in PET_ROWS:
        ratio = ref / body_area(rows[name])
        # a curled-up sleeper covers less floor than a standing body, so area would blow it up: cap it near the idle size
        high = 1.1 if name == "sleep" else 1.45
        factors[name] = float(np.clip(ratio, 0.7, high)) / pitch
    palette = quantizer([a for fr in rows.values() for a in fr], 24)
    cells = {name: [reduce(a, factors[name], palette) for a in rows[name]] for name in PET_ROWS}
    print(key, "pitch", round(pitch, 2), {k: round(v * pitch, 3) for k, v in factors.items()})
    return cells


def frame_box(all_cells):
    left = top = right = bottom = 0
    for cells in all_cells:
        for frames in cells.values():
            for img, ax, ay in frames:
                h, w = img.shape[:2]
                left, top = min(left, -ax), min(top, -ay)
                right, bottom = max(right, w - ax), max(bottom, h - ay)
    return left, top, right, bottom


def place(atlas, img, x, y):
    atlas.alpha_composite(Image.fromarray(img), (x, y))


def anim_meta(rects, fps, loop, anchor, atlas, name, extra=None):
    crops = [np.array(atlas.crop((r[0], r[1], r[0] + r[2], r[1] + r[3]))) for r in rects]
    tops = [int(np.nonzero(c[..., 3])[0].min()) for c in crops if c[..., 3].any()]
    meta = {"frames": [[int(v) for v in r] for r in rects], "fps": fps, "loop": loop, "anchor": [int(anchor[0]), int(anchor[1])], "top": min(tops) if tops else 0}
    if name in ("front_idle", "lounge") and len(rects) >= 4:
        meta["sequence"] = IDLE_SEQUENCE
    if extra:
        meta.update(extra)
    return meta


def regions_of(atlas_part):
    arr = np.array(atlas_part)
    used = np.unique(arr[arr[..., 3] > 0][:, :3], axis=0)
    regions = []
    for rgb in used.tolist():
        region = classify(rgb)
        if region is not None:
            regions.append([int((rgb[0] << 16) | (rgb[1] << 8) | rgb[2]), region])
    codes = (arr[..., 0].astype(np.int64) << 16) | (arr[..., 1].astype(np.int64) << 8) | arr[..., 2]
    bases = {}
    for index, name in enumerate(REGIONS):
        members = [c for c, reg in regions if reg == index]
        mask = np.isin(codes, members) & (arr[..., 3] > 0)
        if not mask.any():
            continue
        mean = arr[mask][:, :3].astype(np.float32).mean(0) / 255
        h, l, s = colorsys.rgb_to_hls(*mean)
        bases[name] = [round(float(h) * 360, 2), round(float(s), 4), round(float(l), 4)]
    return regions, bases


def save_preview(image, name):
    folder = resolve_work_dir("cast", _CLI_WORK_DIR, __file__)
    folder.mkdir(parents=True, exist_ok=True)
    image.save(folder / name)


def build_avatars(preview):
    old_meta = json.loads(re.search(r"export const SPRITES: SpriteSheet = (\{.*\});", (HERE / "office-data-v4.ts").read_text(encoding="utf-8")).group(1))
    old_atlas = Image.open(HERE / "worker-v4.png").convert("RGBA")
    keys = sorted(p.name for p in (HERE / "avatars").iterdir() if (p / "run1" / "frames" / "down45" / "lounge").exists())
    baked = {key: bake_avatar(key) for key in keys}
    left, top, right, bottom = frame_box(baked.values())
    # the old frames are 51x64 with the feet at (27, 63); the shared frame must hold them too
    left, top = min(left, -27), min(top, -63)
    right, bottom = max(right, 51 - 27), max(bottom, 64 - 63)
    fw, fh = right - left + 2, bottom - top + 2
    ax, ay = -left + 1, -top + 1
    cols = 6  # the longest rows (walk, grab) have six frames
    block_w, block_h = cols * fw, len(AVATAR_ROWS) * fh
    total = len(old_meta["bodies"]) + len(keys)
    per_row = 4
    atlas = Image.new("RGBA", (per_row * block_w, ((total + per_row - 1) // per_row) * block_h), (0, 0, 0, 0))
    bodies = []
    names = ["worker-spiky", "worker-bob", *keys]
    for body_index in range(total):
        bx, by = (body_index % per_row) * block_w, (body_index // per_row) * block_h
        anims = {}
        for row, name in enumerate(AVATAR_ROWS):
            _, _, fps, loop = AVATAR_ROWS[name]
            rects = []
            if body_index < len(old_meta["bodies"]):
                old = old_meta["bodies"][body_index][name]
                oax, oay = old["anchor"]
                anchors = old.get("anchors")
                for col, (sx, sy, sw, sh) in enumerate(old["frames"]):
                    x, y = bx + col * fw, by + row * fh
                    atlas.alpha_composite(old_atlas.crop((sx, sy, sx + sw, sy + sh)), (x + ax - oax, y + ay - oay))
                    rects.append([x, y, fw, fh])
                extra = {"anchors": [[a[0] - oax + ax, a[1] - oay + ay] for a in anchors]} if anchors else None
                anchor = (ax + old["anchor"][0] - oax, ay + old["anchor"][1] - oay)
            else:
                for col, (img, iax, iay) in enumerate(baked[keys[body_index - len(old_meta["bodies"])]][name]):
                    x, y = bx + col * fw, by + row * fh
                    place(atlas, img, x + ax - iax, y + ay - iay)
                    rects.append([x, y, fw, fh])
                extra = None
                anchor = (ax, ay)
                if name == "sit":
                    # standing feet to the seat: the old bodies' seat sits 9 px back and 3 px up from the feet
                    extra = {"anchors": [[ax - 3 * i, ay - i] for i in range(len(rects))]}
                if name in ("type", "seat"):
                    anchor = (ax - 9, ay - 3)
            anims[name] = anim_meta(rects, fps, loop, anchor, atlas, name, extra)
        band = [bx, by, block_w, block_h]
        part = atlas.crop((bx, by, bx + block_w, by + block_h))
        if body_index < len(old_meta["bodies"]):
            palette, bases = old_meta["palette"], old_meta["bases"]
        else:
            palette, bases = regions_of(part)
        bodies.append({"name": names[body_index], "band": band, "anims": anims, "palette": palette, "bases": bases})
    atlas.save(PUBLIC / "worker.png", optimize=True)
    sheet = {"scale": 1, "bodies": bodies}
    data_path = DATA / "office-data.ts"
    text = data_path.read_text(encoding="utf-8")
    text = re.sub(r'WORKER_URL = "/office/worker.png\?v=\d+"', 'WORKER_URL = "/office/worker.png?v=6"', text)
    text = re.sub(r"^// 캐릭터 아틀라스 칸 정보와 상태 배지\..*$", "// 캐릭터 아틀라스 칸 정보와 상태 배지. 캐릭터 칸(몸체마다 구역·애니메이션·재색칠 색)은 tools/office-assets/cast/build_cast.py가 만든다.", text, count=1, flags=re.M)
    text = re.sub(r"export const SPRITES: SpriteSheet = \{.*\};", "export const SPRITES: SpriteSheet = " + json.dumps(sheet, ensure_ascii=False, separators=(",", ":")) + ";", text)
    data_path.write_bytes(text.encode("utf-8"))
    print("avatars", total, "frame", fw, fh, "anchor", ax, ay, "atlas", atlas.size)
    if preview:
        save_preview(atlas.resize((atlas.width * 2, atlas.height * 2), Image.NEAREST), "preview-avatars.png")


def build_pets(preview):
    keys = sorted(p.name for p in (HERE / "pets").iterdir() if STUB or (p / "run1" / "frames" / "down45" / "interact").exists())
    baked = {key: bake_pet(key) for key in keys}
    left, top, right, bottom = frame_box(baked.values())
    fw, fh = right - left + 2, bottom - top + 2
    ax, ay = -left + 1, -top + 1
    cols = 6
    atlas = Image.new("RGBA", (cols * fw, len(keys) * len(PET_ROWS) * fh), (0, 0, 0, 0))
    species = {}
    for index, key in enumerate(keys):
        anims = {}
        for row, name in enumerate(PET_ROWS):
            _, _, fps, loop = PET_ROWS[name]
            rects = []
            for col, (img, iax, iay) in enumerate(baked[key][name]):
                x, y = col * fw, (index * len(PET_ROWS) + row) * fh
                place(atlas, img, x + ax - iax, y + ay - iay)
                rects.append([x, y, fw, fh])
            anims[name] = anim_meta(rects, fps, loop, (ax, ay), atlas, name)
        species[PET_SPECIES[key]] = anims
    atlas.save(PUBLIC / "pets.png", optimize=True)
    sheet = {"scale": 1, "species": species}
    body = ("// 반려동물 아틀라스 칸 정보. tools/office-assets/cast/build_cast.py가 만든다. 손으로 고치지 않는다.\n"
            "// 그림을 바꾸면 아래 ?v= 판 번호를 올린다.\n"
            'import type { PetSheet } from "./render";\n\n'
            'export const PET_URL = "/office/pets.png?v=1";\n\n'
            "export const PETS: PetSheet = " + json.dumps(sheet, ensure_ascii=False, separators=(",", ":")) + ";\n")
    (DATA / "pet-data.ts").write_bytes(body.encode("utf-8"))
    print("pets", len(keys), "frame", fw, fh, "anchor", ax, ay, "atlas", atlas.size)
    if preview:
        save_preview(atlas.resize((atlas.width * 3, atlas.height * 3), Image.NEAREST), "preview-pets.png")


STUB = "--stub-pets" in ARGV

if __name__ == "__main__":
    preview = "--preview" in ARGV
    if "--only-pets" not in ARGV:
        build_avatars(preview)
    if "--only-avatars" not in ARGV:
        build_pets(preview)
