"""사무실 쿼터뷰 그림 묶음(kit) 빌드.

Codex(sprite-gen gen)로 만든 시트에서 가구·소품·벽 장식·바닥 재질을 잘라
- 가구·소품: 격자 바닥 넓이에 맞춰 줄이고 기준점(바닥 넓이 위 꼭짓점)을 잰다.
- 벽 장식: 정면 그림을 벽 면(2:1 쿼터뷰)에 기울여 붙인다.
- 벽 조각·기둥: 벽 재질 그림으로 칸 하나 길이의 조각을 그린다.
- 바닥 재질: 이음매 없이 되풀이되게 만든다(sprite-gen background-tile).
결과: src/web/public/office/kit-<사옥>.png, floors-<사옥>.png, src/web/lib/office/kit-<사옥>.ts

사용: <sprite-gen venv python> build_kit.py [--work-dir <path>] birch
"""
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from sprite_gen.background.tile import make_tile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from paths import find_repo_root, pop_work_dir_arg, resolve_work_dir

_CLI_WORK_DIR, ARGV = pop_work_dir_arg(sys.argv[1:])
ROOT = resolve_work_dir("kit", _CLI_WORK_DIR, __file__)
REPO = find_repo_root(__file__)
PUBLIC = REPO / "src/web/public/office"
LIB = REPO / "src/web/lib/office"

HW, HH = 32, 16          # 칸 반너비·반높이(장면 픽셀)
WALL_H = 88              # 벽 높이
DOOR_H = 74              # 출입구 높이(인방 아래)
LOW_H = 30               # 낮은 벽 높이
T = 0.14                 # 벽 두께(칸)
FACE = T / 2             # 벽 앞면까지
TEX = 36                 # 벽 면을 따라 칸 하나 = 재질 36픽셀
SS = 4                   # 벽을 그릴 때 키워 그린 뒤 줄이는 배율


# ---------------------------------------------------------------- 공용

def premul_resize(img: Image.Image, size):
    """반투명 가장자리가 검게 번지지 않게 premultiplied로 줄인다."""
    size = (max(1, round(size[0])), max(1, round(size[1])))
    return img.convert("RGBa").resize(size, Image.LANCZOS).convert("RGBA")


def alpha_bbox(img: Image.Image, floor=40):
    a = np.asarray(img)[:, :, 3]
    ys, xs = np.nonzero(a >= floor)
    if not len(xs):
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def clear_haze(img: Image.Image, floor=48, edge=2):
    """sprite-gen의 alpha floor와 같은 규칙: 단단한 픽셀에서 edge픽셀 넘게 떨어진 옅은 픽셀을 지운다."""
    arr = np.asarray(img).copy()
    a = arr[:, :, 3]
    solid = a >= floor
    near = solid.copy()
    for _ in range(edge):
        grown = near.copy()
        grown[1:, :] |= near[:-1, :]
        grown[:-1, :] |= near[1:, :]
        grown[:, 1:] |= near[:, :-1]
        grown[:, :-1] |= near[:, 1:]
        grown[1:, 1:] |= near[:-1, :-1]
        grown[:-1, :-1] |= near[1:, 1:]
        grown[1:, :-1] |= near[:-1, 1:]
        grown[:-1, 1:] |= near[1:, :-1]
        near = grown
    haze = (a > 0) & ~near
    arr[haze] = 0
    return Image.fromarray(arr, "RGBA")


def despill_magenta(img: Image.Image):
    """마젠타 키 시트에 남은 분홍·보라 얼룩(망사 등받이 안쪽 등)을 회색으로 되돌린다. 가구·소품 시트에는 진짜 마젠타가 없다."""
    arr = np.asarray(img).astype(np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    spill = np.minimum(r, b) - g
    mask = (spill > 28) & (np.abs(r - b) < 90) & (arr[:, :, 3] > 0)
    grey = (r + g + b) / 3
    k = np.clip((spill - 28) / 50, 0, 1)
    target = np.minimum(grey, g + 12)
    for c in range(3):
        arr[:, :, c] = np.where(mask, arr[:, :, c] * (1 - k) + target * k, arr[:, :, c])
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")


def components(mask: np.ndarray):
    """4-이웃 연결 성분(작은 그림에서만 쓴다). 성분마다 (픽셀 수, x0, y0, x1, y1)."""
    h, w = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    out = []
    for y0 in range(h):
        row = mask[y0]
        for x0 in np.nonzero(row & ~seen[y0])[0]:
            if seen[y0, x0]:
                continue
            stack = [(y0, x0)]
            seen[y0, x0] = True
            n, minx, miny, maxx, maxy = 0, x0, y0, x0, y0
            while stack:
                y, x = stack.pop()
                n += 1
                minx, maxx, miny, maxy = min(minx, x), max(maxx, x), min(miny, y), max(maxy, y)
                for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                    if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        stack.append((ny, nx))
            out.append((n, minx, miny, maxx + 1, maxy + 1))
    return out


def cut_cells(sheet: Image.Image, cols: int, rows: int, names):
    """시트 전체의 덩어리를 찾아 가운데가 놓인 격자 칸에 나눠 담고, 칸마다 가장 큰 덩어리와 그 곁의 조각을 모아 잘라 낸다.
    칸 경계를 넘어 그린 물건(큰 나무 윗부분)도 온전히 나오고, 이웃 칸의 부스러기는 버린다."""
    sheet = clear_haze(sheet)
    W, H = sheet.size
    step = 4
    a = np.asarray(sheet)[:, :, 3]
    small = a[::step, ::step] >= 60
    parts = [p for p in components(small) if p[0] >= 4]
    cells = {}
    for p in parts:
        cx = min(cols - 1, int(((p[1] + p[3]) / 2 * step) / (W / cols)))
        cy = min(rows - 1, int(((p[2] + p[4]) / 2 * step) / (H / rows)))
        cells.setdefault(cy * cols + cx, []).append(p)
    out = {}
    for index, name in enumerate(names):
        if not name:
            continue
        group = sorted(cells.get(index, []), reverse=True)
        if not group:
            raise SystemExit(f"{name}: 칸이 비었습니다")
        main = group[0]
        mw, mh = main[3] - main[1], main[4] - main[2]
        gx, gy = mw * 0.12 + 2, mh * 0.12 + 2
        near = lambda p: p[1] < main[3] + gx and p[3] > main[1] - gx and p[2] < main[4] + gy and p[4] > main[2] - gy
        keep = [p for p in group if near(p)]
        x0 = min(p[1] for p in keep) * step
        y0 = min(p[2] for p in keep) * step
        x1 = max(p[3] for p in keep) * step
        y1 = max(p[4] for p in keep) * step
        pad = step * 2
        box = (max(0, x0 - pad), max(0, y0 - pad), min(W, x1 + pad), min(H, y1 + pad))
        crop = sheet.crop(box)
        # 다른 칸에 속한 덩어리가 상자 안에 들어왔으면 지운다.
        arr = np.asarray(crop).copy()
        for other_index, others in cells.items():
            if other_index == index:
                continue
            for p in others:
                ox0, oy0, ox1, oy1 = p[1] * step - box[0], p[2] * step - box[1], p[3] * step - box[0], p[4] * step - box[1]
                if ox1 <= 0 or oy1 <= 0 or ox0 >= crop.width or oy0 >= crop.height:
                    continue
                arr[max(0, oy0 - 2):max(0, oy1 + 2), max(0, ox0 - 2):max(0, ox1 + 2)] = 0
        crop = Image.fromarray(arr, "RGBA")
        bb = alpha_bbox(crop, 8)
        out[name] = crop.crop(bb)
    return out


def iso(gx, gy, z=0.0):
    """격자(칸)·높이(픽셀) → 화면 픽셀(격자 원점 바닥 기준)"""
    return ((gx - gy) * HW, (gx + gy) * HH - z)


class Canvas:
    """기준점을 아는 그림판. 화면 좌표(기준점 = (0,0))로 그리고 SS배로 키워 그린다."""

    def __init__(self, left, top, right, bottom):
        self.left, self.top = math.floor(left) - 2, math.floor(top) - 2
        self.w = math.ceil(right) + 2 - self.left
        self.h = math.ceil(bottom) + 2 - self.top
        self.img = Image.new("RGBA", (self.w * SS, self.h * SS), (0, 0, 0, 0))

    def xy(self, p):
        return ((p[0] - self.left) * SS, (p[1] - self.top) * SS)

    def poly(self, pts, color):
        layer = Image.new("RGBA", self.img.size, (0, 0, 0, 0))
        ImageDraw.Draw(layer).polygon([self.xy(p) for p in pts], fill=color)
        self.img.alpha_composite(layer)

    def textured(self, pts, texture: Image.Image, origin, ux, vy):
        """정면 그림 texture(픽셀 u, v)를 화면 평행사변형에 붙인다. 화면 = origin + u*ux + v*vy (ux, vy는 화면 벡터)."""
        # 화면(SS) → 그림 역변환
        ox, oy = self.xy(origin)
        a, b = ux[0] * SS, vy[0] * SS
        c, d = ux[1] * SS, vy[1] * SS
        det = a * d - b * c
        ia, ib, ic, id_ = d / det, -b / det, -c / det, a / det
        coeffs = (ia, ib, -(ia * ox + ib * oy), ic, id_, -(ic * ox + id_ * oy))
        warped = texture.convert("RGBa").transform(self.img.size, Image.AFFINE, coeffs, resample=Image.BICUBIC).convert("RGBA")
        mask = Image.new("L", self.img.size, 0)
        ImageDraw.Draw(mask).polygon([self.xy(p) for p in pts], fill=255)
        warped.putalpha(Image.fromarray((np.asarray(warped)[:, :, 3].astype(np.uint16) * np.asarray(mask) // 255).astype(np.uint8)))
        self.img.alpha_composite(warped)

    def done(self):
        small = premul_resize(self.img, (self.w, self.h))
        return small, (-self.left, -self.top)


def shade(img: Image.Image, factor):
    arr = np.asarray(img).astype(np.float32)
    arr[:, :, :3] *= factor
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")


def tile_texture(tex: Image.Image, w, h):
    out = Image.new("RGBA", (w, h))
    for y in range(0, h, tex.height):
        for x in range(0, w, tex.width):
            out.paste(tex, (x, y))
    return out


def mean_color(img: Image.Image):
    arr = np.asarray(img.convert("RGB")).reshape(-1, 3).astype(np.float32)
    return tuple(int(v) for v in arr.mean(axis=0))


# ---------------------------------------------------------------- 벽 조각

def wall_face_texture(theme, height, length=TEX, bright=1.0):
    """벽 앞면 정면 그림(길이 length, 높이 height): 재질 + 걸레받이 + 바닥 쪽 그늘"""
    tex = theme["wall_tex"]
    face = tile_texture(tex, length, height).convert("RGBA")
    arr = np.asarray(face).astype(np.float32)
    # 위는 밝고 바닥 쪽은 살짝 어둡다.
    ramp = np.linspace(1.03, 0.9, height)[:, None, None]
    arr[:, :, :3] *= ramp * bright
    base = theme["baseboard"]
    bh = theme.get("baseboard_h", 4)
    if bh:
        arr[height - bh:, :, :3] = np.array(base, np.float32) * bright
        arr[height - bh - 1, :, :3] *= 0.85
    # 맨 위 모서리 빛
    arr[0, :, :3] = np.minimum(255, arr[0, :, :3] * 1.12)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")


def segment(theme, side, z0, z1, kind="solid"):
    """칸 하나 길이의 벽 조각(높이 z0~z1). kind: solid | glass. side n은 x로, w는 y로 뻗는다."""
    t = T if kind == "solid" else 0.05
    f = t / 2
    if side == "n":
        A0, A1 = (0, f), (1, f)                       # 앞면 바닥선
        cap = [(0, -f), (1, -f), (1, f), (0, f)]
        ux = (HW / TEX, HH / TEX)
    else:
        A0, A1 = (f, 1), (f, 0)                       # 앞면: 화면 왼쪽 끝(y=1)부터 오른쪽으로
        cap = [(-f, 0), (f, 0), (f, 1), (-f, 1)]
        ux = (HW / TEX, -HH / TEX)
    pts = [iso(*A0, z0), iso(*A1, z0), iso(*A1, z1), iso(*A0, z1)]
    cap_pts = [iso(gx, gy, z1) for gx, gy in cap]
    allp = pts + cap_pts
    cv = Canvas(min(p[0] for p in allp), min(p[1] for p in allp), max(p[0] for p in allp), max(p[1] for p in allp))
    bright = 1.0 if side == "n" else theme.get("w_shade", 0.86)
    height = round(z1 - z0)
    top_left = iso(*A0, z1)
    if kind == "solid":
        face = wall_face_texture(theme, height, bright=bright) if z0 == 0 else wall_face_texture({**theme, "baseboard_h": 0}, height, bright=bright)
        cv.textured(pts, face, top_left, ux, (0, 1))
        cv.poly(cap_pts, theme["cap"])
    else:
        glass = glass_face(theme, height, bright, has_base=z0 == 0)
        cv.textured(pts, glass, top_left, ux, (0, 1))
        cv.poly(cap_pts, theme["frame"])
    return cv.done()


def glass_face(theme, height, bright, has_base=True):
    """유리 칸막이 정면: 옅은 유리 + 비스듬한 반사 + 위·아래 틀"""
    w = TEX
    arr = np.zeros((height, w, 4), np.float32)
    tint = theme["glass"]
    arr[:, :, 0], arr[:, :, 1], arr[:, :, 2] = tint[0], tint[1], tint[2]
    arr[:, :, 3] = tint[3]
    # 위로 갈수록 조금 더 진한 유리
    arr[:, :, 3] *= np.linspace(1.15, 0.85, height)[:, None]
    # 비스듬한 반사 띠 두 줄
    yy, xx = np.mgrid[0:height, 0:w]
    for offset, width, strength in ((0.25, 4.0, 0.35), (0.62, 2.0, 0.22)):
        d = np.abs((xx + yy * 0.55) - (offset * (w + height * 0.55)))
        band = np.clip(1 - d / width, 0, 1) * strength
        arr[:, :, :3] = arr[:, :, :3] * (1 - band[..., None]) + 255 * band[..., None]
        arr[:, :, 3] = np.maximum(arr[:, :, 3], band * 255 * 0.8)
    frame = theme["frame"]
    rail = 3
    arr[:rail, :, :3] = frame[:3]
    arr[:rail, :, 3] = 255
    if has_base:
        arr[height - 5:, :, :3] = frame[:3]
        arr[height - 5:, :, 3] = 255
        arr[height - 5, :, :3] = np.minimum(255, np.array(frame[:3]) * 1.15)
    arr[:, :, :3] *= bright
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")


def post(theme, kind):
    """기둥(격자 꼭짓점). wall·low는 벽 재질 각기둥, glass는 가는 금속 틀."""
    if kind == "low" and theme.get("low_tex") is not None:
        theme = {**theme, "wall_tex": theme["low_tex"], "baseboard": theme.get("wood_base", theme["baseboard"])}
    p = {"wall": 0.18, "low": 0.18, "glass": 0.07}[kind] / 2
    z = {"wall": WALL_H, "low": LOW_H, "glass": WALL_H}[kind]
    top = [(-p, -p), (p, -p), (p, p), (-p, p)]
    fy = [iso(-p, p, 0), iso(p, p, 0), iso(p, p, z), iso(-p, p, z)]     # +y 면(밝음)
    fx = [iso(p, p, 0), iso(p, -p, 0), iso(p, -p, z), iso(p, p, z)]     # +x 면(어두움)
    tp = [iso(gx, gy, z) for gx, gy in top]
    allp = fy + fx + tp
    cv = Canvas(min(q[0] for q in allp), min(q[1] for q in allp), max(q[0] for q in allp), max(q[1] for q in allp))
    if kind == "glass":
        col = theme["frame"]
        cv.poly(fy, tuple(int(c * 1.0) for c in col[:3]) + (255,))
        cv.poly(fx, tuple(int(c * 0.82) for c in col[:3]) + (255,))
        cv.poly(tp, tuple(min(255, int(c * 1.1)) for c in col[:3]) + (255,))
    else:
        face_y = wall_face_texture(theme, round(z), length=12, bright=1.0)
        face_x = wall_face_texture(theme, round(z), length=12, bright=theme.get("w_shade", 0.86))
        cv.textured(fy, face_y, iso(-p, p, z), (HW / 12 * 2 * p, HH / 12 * 2 * p), (0, 1))
        cv.textured(fx, face_x, iso(p, p, z), (HW / 12 * 2 * p, -HH / 12 * 2 * p), (0, 1))
        cv.poly(tp, theme["cap"] if kind == "wall" else theme.get("low_cap", theme["cap"]))
    return cv.done()


def low_wall(theme, side):
    t = 0.16
    f = t / 2
    z = LOW_H
    if side == "n":
        A0, A1 = (0, f), (1, f)
        cap = [(0, -f), (1, -f), (1, f), (0, f)]
        ux = (HW / TEX, HH / TEX)
    else:
        A0, A1 = (f, 1), (f, 0)
        cap = [(-f, 0), (f, 0), (f, 1), (-f, 1)]
        ux = (HW / TEX, -HH / TEX)
    pts = [iso(*A0, 0), iso(*A1, 0), iso(*A1, z), iso(*A0, z)]
    cap_pts = [iso(gx, gy, z) for gx, gy in cap]
    allp = pts + cap_pts
    cv = Canvas(min(p[0] for p in allp), min(p[1] for p in allp), max(p[0] for p in allp), max(p[1] for p in allp))
    bright = 1.0 if side == "n" else theme.get("w_shade", 0.86)
    # 낮은 벽 재질을 따로 주면(자작나무 사옥의 판재 난간) 그것으로 그린다.
    low = {**theme, "wall_tex": theme["low_tex"], "baseboard": theme.get("wood_base", theme["baseboard"])} if theme.get("low_tex") is not None else theme
    face = wall_face_texture(low, z, bright=bright)
    cv.textured(pts, face, iso(*A0, z), ux, (0, 1))
    cv.poly(cap_pts, theme.get("low_cap", theme["cap"]))
    return cv.done()


def decor(img: Image.Image, side, span, width, height, bottom, fill_hole=None):
    """정면 그림을 벽 앞면에 붙인다. width·height는 벽 재질 픽셀(칸 하나 = TEX), bottom은 바닥에서 아래 끝까지."""
    margin = (span * TEX - width) / 2
    f = FACE + 0.012
    if side == "n":
        start = (margin / TEX, f)
        ux = (HW / TEX, HH / TEX)
        corners = [(margin / TEX, f), ((margin + width) / TEX, f)]
    else:
        # 화면 왼쪽 끝(y가 큰 쪽)에서 오른쪽 위로
        start = (f, span - margin / TEX)
        ux = (HW / TEX, -HH / TEX)
        corners = [(f, span - margin / TEX), (f, span - (margin + width) / TEX)]
    top_left = iso(*start, bottom + height)
    pts = [iso(*corners[0], bottom), iso(*corners[1], bottom), iso(*corners[1], bottom + height), iso(*corners[0], bottom + height)]
    cv = Canvas(min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts))
    # 그림을 SS배로 키워 붙여야 줄일 때 또렷하다.
    big = premul_resize(img, (width * SS, height * SS))
    if fill_hole is not None:
        big = fill_opening(big, fill_hole)
    cv.textured(pts, big, top_left, (ux[0] / SS, ux[1] / SS), (0, 1 / SS))
    return cv.done()


def fill_opening(pic: Image.Image, color):
    """열린 유리문 가운데 빈 곳을 바깥 빛으로 채운다."""
    arr = np.asarray(pic).astype(np.float32)
    h, w = arr.shape[:2]
    a = arr[:, :, 3]
    # 테두리 안쪽의 투명한 곳
    inner = np.zeros_like(a, bool)
    inner[int(h * 0.08):, int(w * 0.18):int(w * 0.82)] = True
    hole = inner & (a < 200)
    top, bottom = np.array(color[0], np.float32), np.array(color[1], np.float32)
    ramp = np.linspace(0, 1, h)[:, None, None]
    grad = top * (1 - ramp) + bottom * ramp
    k = (1 - a / 255.0)[..., None]
    arr[:, :, :3] = np.where(hole[..., None], arr[:, :, :3] * (1 - k) + np.broadcast_to(grad, arr[:, :, :3].shape) * k, arr[:, :, :3])
    arr[:, :, 3] = np.where(hole, 255, a)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")


# ---------------------------------------------------------------- 러그(바닥 깔개)

def project_rug(img: Image.Image, w, h):
    """위에서 내려다본 깔개 그림을 바닥 넓이 w×h칸(격자 x·y)에 투영한다. 기준점은 바닥 넓이의 위 꼭짓점."""
    bb = alpha_bbox(img, 24)
    img = img.crop(bb)
    W, H = img.size
    corners = [iso(0, 0), iso(w, 0), iso(w, h), iso(0, h)]
    cv = Canvas(min(c[0] for c in corners), min(c[1] for c in corners), max(c[0] for c in corners), max(c[1] for c in corners))
    big = premul_resize(img, (W, H))
    # 그림 (u, v) → 격자 (u/W*w, v/H*h)
    ux = (HW * w / W, HH * w / W)
    vy = (-HW * h / H, HH * h / H)
    cv.textured(corners, big, iso(0, 0), ux, vy)
    out, anchor = cv.done()
    # 깔개 가장자리가 너무 날카롭지 않게 살짝 부드럽게(알파만)
    return out, anchor


# ---------------------------------------------------------------- 가구

def fit_item(img: Image.Image, spec):
    """가구를 바닥 넓이에 맞춰 줄이고 기준점(바닥 넓이 위 꼭짓점이 오는 그림 픽셀)을 잰다."""
    w, h = spec["f"]
    if spec.get("mirror"):
        img = img.transpose(Image.FLIP_LEFT_RIGHT)
    if "fit" in spec:
        scale = (w + h) * HW * spec["fit"] / img.width
    else:
        scale = spec["h"] / img.height
    small = clear_haze(premul_resize(img, (img.width * scale, img.height * scale)), floor=32, edge=1)
    bb = alpha_bbox(small, 24)
    small = small.crop(bb)
    W, H = small.size
    cx = (w - h) * HW / 2
    if spec.get("base") == "bottom":
        # 의자: 아래 끝 가운데가 칸 가운데(앉은 사람의 엉덩이 자리를 이 기준으로 맞춘다)
        ax = W / 2 - cx
        ay = H - (w + h) * HH / 2
    elif spec.get("base", "corner") == "corner":
        # 상자 모양: 그림 아래 끝이 바닥 넓이의 앞 꼭짓점
        ax = W / 2 - cx
        ay = H - (w + h) * HH
    else:
        # 둥근 받침(화분·기둥): 아래 몇 줄의 너비로 받침 가운데를 재고, 받침 가운데가 칸 가운데
        a = np.asarray(small)[:, :, 3]
        rows = a[int(H * 0.86):] >= 80
        xs = np.nonzero(rows.any(axis=0))[0]
        base_w = (xs.max() - xs.min() + 1) if len(xs) else W * 0.5
        base_cx = (xs.min() + xs.max() + 1) / 2 if len(xs) else W / 2
        ax = base_cx - cx
        ay = H - ((w + h) * HH / 2 + base_w / 4)
    ax += spec.get("dx", 0)
    ay += spec.get("dy", 0)
    return small, (round(ax), round(ay))


# ---------------------------------------------------------------- 바닥 재질

# 결이 큰 재질(나무 판·석재 줄눈)은 얼룩을 조금만 누른다.
FLAT_KEEP = {"wood", "stone", "concrete"}
# 칸 무늬(줄눈)가 그려진 재질: 이어 붙이면 줄눈이 어긋나므로 시트 그대로 되풀이한다.
NO_QUILT = {"stone"}


def flatten(img: Image.Image, keep: float):
    """큰 얼룩(흐리게 한 밝기)을 나눠 고르게 하되 keep만큼 남긴다. 되풀이되는 재질이 바둑판처럼 보이지 않는다."""
    arr = np.asarray(img.convert("RGB")).astype(np.float32)
    # 이음매 없이 흐리려면 둘레를 감싸 흐려야 한다.
    big = Image.new("RGB", (img.width * 3, img.height * 3))
    for dy in range(3):
        for dx in range(3):
            big.paste(img.convert("RGB"), (dx * img.width, dy * img.height))
    blur = np.asarray(big.filter(ImageFilter.GaussianBlur(img.width / 6))).astype(np.float32)[img.height:img.height * 2, img.width:img.width * 2]
    mean = arr.reshape(-1, 3).mean(axis=0)
    out = arr / np.maximum(blur, 1) * (mean * (1 - keep) + blur * keep)
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGB").convert("RGBA")


def floor_swatches(sheet: Image.Image, cols, rows, names):
    W, H = sheet.size
    out = {}
    for index, entry in enumerate(names):
        if not entry:
            continue
        name, span = entry
        cx, cy = index % cols, index // cols
        inset = 14
        box = (round(cx * W / cols) + inset, round(cy * H / rows) + inset, round((cx + 1) * W / cols) - inset, round((cy + 1) * H / rows) - inset)
        sw = sheet.crop(box).convert("RGBA")
        side = min(sw.size)
        sw = sw.crop((0, 0, side, side))
        if name in NO_QUILT:
            tiled2 = sheet.crop((round(cx * W / cols) + 5, round(cy * H / rows) + 5, round((cx + 1) * W / cols) - 5, round((cy + 1) * H / rows) - 5)).convert("RGBA")
        else:
            period = side - 40
            tiled, _ = make_tile(sw, period, axis="x", overlap=32)
            tiled = tiled.crop((0, 0, period, tiled.height))
            tiled2, _ = make_tile(tiled, period, axis="y", overlap=32)
            tiled2 = tiled2.crop((0, 0, period, period))
        size = span * 48
        out[name] = (flatten(premul_resize(tiled2, (size, size)), 0.85 if name in FLAT_KEEP else 0.15), span)
    return out


# ---------------------------------------------------------------- 섬 옆면

def island_edge(path, height, lift):
    """떠 있는 섬 옆면 띠: 가로로 이음매 없게 이어 붙이고 높이 height로 줄인다. lift는 띠 위쪽이 바닥 모서리 위로 올라오는 픽셀."""
    img = Image.open(path).convert("RGBA")
    img = img.crop(alpha_bbox(img, 24))
    period = img.width - 96
    tiled, _ = make_tile(img, period, axis="x", overlap=80)
    tiled = tiled.crop((0, 0, period, tiled.height))
    scale = height / tiled.height
    out = premul_resize(tiled, (round(tiled.width * scale), height))
    return out, (0, lift)


def extra_floor(path, cols, rows, index, span, inset=10):
    """다른 시트(키 색 배경)의 정사각 재질 칸을 잘라 이음매 없게 만든다."""
    sheet = Image.open(path).convert("RGBA")
    W, H = sheet.size
    cx, cy = index % cols, index // cols
    cell = sheet.crop((round(cx * W / cols), round(cy * H / rows), round((cx + 1) * W / cols), round((cy + 1) * H / rows)))
    bb = alpha_bbox(cell, 200)
    sw = cell.crop((bb[0] + inset, bb[1] + inset, bb[2] - inset, bb[3] - inset))
    side = min(sw.size)
    sw = sw.crop((0, 0, side, side))
    period = side - 40
    t1, _ = make_tile(sw, period, axis="x", overlap=32)
    t1 = t1.crop((0, 0, period, t1.height))
    t2, _ = make_tile(t1, period, axis="y", overlap=32)
    t2 = t2.crop((0, 0, period, period))
    return t2


# ---------------------------------------------------------------- 묶기

def pack(sprites, width=1024, pad=2):
    """선반 묶기. sprites: {이름: 그림} → 그림, {이름: (x, y, w, h)}"""
    order = sorted(sprites.items(), key=lambda kv: (-kv[1].height, -kv[1].width))
    x = y = shelf = 0
    rects = {}
    for name, img in order:
        if x + img.width + pad > width:
            x, y, shelf = 0, y + shelf + pad, 0
        rects[name] = (x, y, img.width, img.height)
        x += img.width + pad
        shelf = max(shelf, img.height)
    height = y + shelf
    atlas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    for name, img in sprites.items():
        rx, ry, _, _ = rects[name]
        atlas.paste(img, (rx, ry))
    return atlas, rects


def build(theme_name):
    cfg = THEMES[theme_name]
    folder = ROOT / theme_name
    sprites, anchors, meta = {}, {}, {}

    # 가구·소품
    cuts = {}
    for sheet in cfg["sheets"]:
        img = Image.open(folder / sheet["file"]).convert("RGBA")
        if sheet.get("despill"):
            img = despill_magenta(img)
        cuts.update(cut_cells(img, *sheet["grid"], sheet["names"]))
    for name, spec in cfg["items"].items():
        src = Image.open(REPO / spec["file"]).convert("RGBA") if "file" in spec else cuts[spec.get("src", name)]
        if "anchor" in spec:
            small, anchor = src, spec["anchor"]
        elif spec.get("rug"):
            small, anchor = project_rug(src, *spec["f"])
        else:
            small, anchor = fit_item(src, spec)
        key = f"item:{name}"
        sprites[key], anchors[key] = small, anchor
        meta[name] = {k: spec[k] for k in ("cover", "floor") if spec.get(k)}
        meta[name]["f"] = list(spec["f"])

    # 벽 조각·기둥
    walls = {}
    for side in ("n", "w"):
        for kind, (z0, z1, style) in {"wall": (0, WALL_H, "solid"), "glass": (0, WALL_H, "glass"), "header": (DOOR_H, WALL_H, "solid"), "glassHeader": (DOOR_H, WALL_H, "glass")}.items():
            img, anchor = segment(cfg, side, z0, z1, style)
            sprites[f"wall:{kind}:{side}"], anchors[f"wall:{kind}:{side}"] = img, anchor
            walls.setdefault(kind, {})[side] = f"wall:{kind}:{side}"
        img, anchor = low_wall(cfg, side)
        sprites[f"wall:low:{side}"], anchors[f"wall:low:{side}"] = img, anchor
        walls.setdefault("low", {})[side] = f"wall:low:{side}"
    posts = {}
    for kind in ("wall", "glass", "low"):
        img, anchor = post(cfg, kind)
        sprites[f"post:{kind}"], anchors[f"post:{kind}"] = img, anchor
        posts[kind] = f"post:{kind}"
    if cfg.get("wood_tex") is not None:
        # 나무 판벽: 같은 벽 조각을 판재 재질로 그린다(출입구 인방과 기둥도).
        wood = {**cfg, "wall_tex": cfg["wood_tex"], "cap": cfg.get("wood_cap", cfg["cap"]), "baseboard": cfg.get("wood_base", cfg["baseboard"])}
        for side in ("n", "w"):
            for kind, (z0, z1) in {"wood": (0, WALL_H), "woodHeader": (DOOR_H, WALL_H)}.items():
                img, anchor = segment(wood, side, z0, z1, "solid")
                sprites[f"wall:{kind}:{side}"], anchors[f"wall:{kind}:{side}"] = img, anchor
                walls.setdefault(kind, {})[side] = f"wall:{kind}:{side}"
        img, anchor = post(wood, "wall")
        sprites["post:wood"], anchors["post:wood"] = img, anchor
        posts["wood"] = "post:wood"
    edge_key = None
    if cfg.get("edge"):
        img, anchor = island_edge(folder / cfg["edge"]["file"], cfg["edge"]["height"], cfg["edge"]["lift"])
        sprites["edge"], anchors["edge"] = img, anchor
        edge_key = "edge"

    # 벽 장식
    decors = {}
    for name, spec in cfg["decor"].items():
        src = cuts[spec.get("src", name)]
        for side in ("n", "w"):
            img, anchor = decor(src, side, spec["span"], spec["w"], spec["h"], spec["bottom"], spec.get("hole"))
            key = f"decor:{name}:{side}"
            sprites[key], anchors[key] = img, anchor
            decors.setdefault(name, {"span": spec["span"]})[side] = key

    atlas, rects = pack(sprites)
    PUBLIC.mkdir(parents=True, exist_ok=True)
    atlas.save(PUBLIC / f"kit-{theme_name}.png", optimize=True)

    # 바닥 재질
    tex_sheet = Image.open(folder / cfg["floors"]["file"]).convert("RGBA")
    swatches = floor_swatches(tex_sheet, *cfg["floors"]["grid"], cfg["floors"]["names"])
    for name, (file, grid, index, span, keep) in cfg.get("extra_floors", {}).items():
        tile = extra_floor(folder / file, *grid, index, span)
        swatches[name] = (flatten(premul_resize(tile, (span * 48, span * 48)), keep), span)
    fw = sum(img.width for img, _ in swatches.values()) + 2 * len(swatches)
    fh = max(img.height for img, _ in swatches.values())
    floors = Image.new("RGBA", (fw, fh))
    tiles = {}
    x = 0
    for name, (img, span) in swatches.items():
        floors.paste(img, (x, 0))
        tiles[name] = [x, 0, img.width, span]
        x += img.width + 2
    floors.convert("RGB").save(PUBLIC / f"floors-{theme_name}.png", optimize=True)

    def sprite(key):
        r = rects[key]
        return {"r": list(r), "a": list(anchors[key])}

    version = cfg["version"]
    kit = {
        "atlas": f"/office/kit-{theme_name}.png?v={version}",
        "floors": f"/office/floors-{theme_name}.png?v={version}",
        "floorTiles": tiles,
        "items": {name: {**sprite(f"item:{name}"), **meta[name]} for name in cfg["items"]},
        "walls": {kind: {side: sprite(key) for side, key in sides.items()} for kind, sides in walls.items()},
        "posts": {kind: sprite(key) for kind, key in posts.items()},
        "decor": {name: {"span": entry["span"], "n": sprite(entry["n"]), "w": sprite(entry["w"])} for name, entry in decors.items()},
        **({"edge": sprite(edge_key)} if edge_key else {}),
    }
    const = cfg["const"]
    ts = (f"// {cfg['label']} 그림 묶음. tools/office-assets/kit/build_kit.py가 만든다. 손으로 고치지 않는다.\n"
          f"import type {{ Kit }} from \"./iso\";\n\n"
          f"export const {const}: Kit = {json.dumps(kit, ensure_ascii=False, separators=(',', ':'))};\n")
    (LIB / f"kit-{theme_name}.ts").write_bytes(ts.encode())
    print(f"atlas {atlas.size}, floors {floors.size}, sprites {len(sprites)}")


# ---------------------------------------------------------------- 사옥 설정

THEMES = {}

BIRCH_TEX = None


def load_wall_tex(theme_name, sheet_file, grid, index, size=TEX):
    sheet = Image.open(ROOT / theme_name / sheet_file).convert("RGBA")
    cols, rows = grid
    W, H = sheet.size
    cx, cy = index % cols, index // cols
    inset = 14
    sw = sheet.crop((round(cx * W / cols) + inset, round(cy * H / rows) + inset, round((cx + 1) * W / cols) - inset, round((cy + 1) * H / rows) - inset))
    side = min(sw.size)
    sw = sw.crop((0, 0, side, side))
    period = side - 40
    t1, _ = make_tile(sw, period, axis="x", overlap=32)
    t1 = t1.crop((0, 0, period, t1.height))
    t2, _ = make_tile(t1, period, axis="y", overlap=32)
    t2 = t2.crop((0, 0, period, period))
    return premul_resize(t2, (size * 2, size * 2))


SHEETS = [
    {"file": "furniture_cut.png", "grid": (3, 3), "names": ["desk", "bookshelf", "cabinet", "sofa", "armchair", "coffee", "meeting", "reception", "bench"], "despill": True},
    {"file": "props_cut.png", "grid": (3, 3), "names": ["plant", "fig", "planter", "coatrack", "cooler", "printer", "lamp", "tree", "sideboard"], "despill": True},
    {"file": "chairs_cut.png", "grid": (2, 2), "names": ["chair", None, "mchair", "mchairFront"], "despill": True},
    {"file": "wall_cut.png", "grid": (4, 3), "names": ["window", "exit", "exitOpen", "doorframe", "whiteboard", "tv", "cork", "art1", "art2", "clock", "sconce", "felt"]},
]

ITEMS = {
    "desk": {"f": (2, 1), "fit": 1.0},
    "bookshelf": {"f": (2, 1), "fit": 0.98},
    "cabinet": {"f": (1, 1), "fit": 0.7, "base": "center"},
    "sofa": {"f": (2, 1), "fit": 0.98},
    "armchair": {"f": (1, 1), "fit": 0.95},
    "coffee": {"f": (1, 1), "fit": 0.95, "base": "center"},
    "meeting": {"f": (3, 2), "fit": 0.96},
    "reception": {"f": (2, 2), "fit": 1.0},
    "bench": {"f": (2, 1), "fit": 0.92},
    "plant": {"f": (1, 1), "h": 34, "base": "center"},
    "fig": {"f": (1, 1), "h": 74, "base": "center"},
    "planter": {"f": (2, 1), "fit": 0.96},
    "coatrack": {"f": (1, 1), "h": 66, "base": "center"},
    "cooler": {"f": (1, 1), "h": 46, "base": "center"},
    "printer": {"f": (1, 1), "fit": 0.86, "base": "center"},
    "lamp": {"f": (1, 1), "h": 70, "base": "center"},
    "tree": {"f": (2, 2), "fit": 1.18, "base": "center"},
    "sideboard": {"f": (2, 1), "fit": 0.96},
    "chair": {"f": (1, 1), "h": 44, "base": "bottom", "cover": True},
    "mchair": {"f": (1, 1), "h": 38, "base": "bottom", "cover": True},
    "mchairFront": {"f": (1, 1), "h": 38, "base": "bottom"},
}

DECOR = {
    "window": {"span": 1, "w": 30, "h": 54, "bottom": 18},
    "exit": {"span": 2, "w": 66, "h": DOOR_H - 2, "bottom": 0},
    "exitOpen": {"span": 2, "w": 66, "h": DOOR_H - 2, "bottom": 0},
    "whiteboard": {"span": 2, "w": 64, "h": 34, "bottom": 22},
    "tv": {"span": 2, "w": 56, "h": 32, "bottom": 24},
    "cork": {"span": 2, "w": 54, "h": 36, "bottom": 22},
    "art1": {"span": 1, "w": 24, "h": 32, "bottom": 34},
    "art2": {"span": 2, "w": 44, "h": 28, "bottom": 36},
    "clock": {"span": 1, "w": 18, "h": 18, "bottom": 60},
    "sconce": {"span": 1, "w": 13, "h": 16, "bottom": 50},
    "felt": {"span": 1, "w": 28, "h": 28, "bottom": 32},
}


def theme(name, label, const, version, floors, wall, items=None, decor=None):
    return {
        "label": label, "const": const, "version": version, "sheets": SHEETS,
        "items": {**ITEMS, **(items or {})},
        "decor": {key: {**value, **((decor or {}).get(key, {}))} for key, value in DECOR.items()},
        "floors": {"file": "textures.png", "grid": (3, 2), "names": floors},
        "wall_tex": load_wall_tex(name, "textures.png", (3, 2), 5),
        **wall,
    }


def birch():
    cfg = theme("birch", "자작나무 사옥", "BIRCH_KIT", 3,
                [("wood", 2), ("carpet", 3), ("mustard", 3), ("lavender", 3), ("sage", 3), None],
                {"baseboard": (226, 196, 150), "baseboard_h": 4, "cap": (250, 248, 242, 255), "low_cap": (228, 196, 146, 255),
                 "w_shade": 0.88, "glass": (205, 232, 240, 70), "frame": (196, 204, 212, 255)},
                decor={"exitOpen": {"hole": ((214, 236, 246), (238, 246, 232))}})
    # 숲속 사옥 v2: 새 가구·러그·벽 장식, 나무 판벽, 헤링본 바닥, 떠 있는 섬 옆면
    cfg["sheets"] = SHEETS + [
        {"file": "furniture2_cut.png", "grid": (3, 3), "names": ["coffeebar", "monstera", "ladder", "poufs", "communal", "boucle", "fairytree", "archshelf", "lemon"], "despill": True},
        {"file": "wall2_cut.png", "grid": (4, 3), "names": ["archWindow", "moss", "slats", "fern", "mirror", "shelf", "macrame", "forestArt", "ivy", "lantern", "pinboard", "clock2"], "despill": True},
        {"file": "rugs2_cut.png", "grid": (3, 2), "names": ["rugJute", "rugLeaf", "rugKilim", "rugMoss", None, None]},
    ]
    cfg["items"].update({
        "coffeebar": {"f": (2, 1), "fit": 1.0},
        "monstera": {"f": (1, 1), "h": 66, "base": "center"},
        "ladder": {"f": (1, 1), "h": 60, "base": "center"},
        "poufs": {"f": (1, 1), "fit": 0.95, "base": "center"},
        "communal": {"f": (3, 2), "fit": 0.98},
        "boucle": {"f": (1, 1), "fit": 0.98},
        "fairytree": {"f": (3, 3), "fit": 1.08, "base": "center"},
        "archshelf": {"f": (1, 1), "h": 80, "base": "center"},
        "lemon": {"f": (1, 1), "h": 50, "base": "center"},
        "rugJute": {"f": (3, 3), "rug": True, "floor": True},
        "rugLeaf": {"f": (3, 2), "rug": True, "floor": True},
        "rugKilim": {"f": (3, 2), "rug": True, "floor": True},
        "rugMoss": {"f": (2, 2), "rug": True, "floor": True},
    })
    for name, spec in {
        "archWindow": {"span": 1, "w": 30, "h": 66, "bottom": 8},
        "moss": {"span": 2, "w": 62, "h": 31, "bottom": 28},
        "slats": {"span": 1, "w": 30, "h": 44, "bottom": 22},
        "fern": {"span": 1, "w": 24, "h": 32, "bottom": 32},
        "mirror": {"span": 1, "w": 26, "h": 26, "bottom": 36},
        "shelf": {"span": 2, "w": 60, "h": 22, "bottom": 40},
        "macrame": {"span": 1, "w": 20, "h": 30, "bottom": 34},
        "forestArt": {"span": 2, "w": 46, "h": 31, "bottom": 32},
        "ivy": {"span": 2, "w": 58, "h": 28, "bottom": 40},
        "lantern": {"span": 1, "w": 13, "h": 19, "bottom": 48},
        "pinboard": {"span": 2, "w": 54, "h": 34, "bottom": 24},
        "clock2": {"span": 1, "w": 18, "h": 18, "bottom": 60},
    }.items():
        cfg["decor"][name] = spec
    cfg["extra_floors"] = {"herringbone": ("rugs2_cut.png", (3, 2), 4, 2, 0.6)}
    cfg["wood_tex"] = extra_floor(ROOT / "birch" / "rugs2_cut.png", 3, 2, 5, 2).resize((TEX * 2, TEX * 2), Image.LANCZOS)
    cfg["wood_cap"] = (236, 214, 176, 255)
    cfg["wood_base"] = (196, 160, 112)
    cfg["edge"] = {"file": "edge2_cut.png", "height": 78, "lift": 6}
    cfg["low_tex"] = cfg["wood_tex"]
    cfg["low_cap"] = (226, 196, 150, 255)
    return cfg


def night():
    return theme("night", "야간 본사", "NIGHT_KIT", 1,
                 [("stone", 3), ("carpet", 3), ("orange", 3), ("violet", 3), ("green", 3), None],
                 {"baseboard": (30, 36, 64), "baseboard_h": 4, "cap": (74, 86, 136, 255), "low_cap": (122, 80, 48, 255),
                  "w_shade": 0.8, "glass": (110, 150, 230, 52), "frame": (66, 78, 128, 255)},
                 decor={"exitOpen": {"hole": ((30, 40, 80), (14, 20, 44))}, "window": {"h": 56, "bottom": 16}})


def oak():
    return theme("oak", "오크 사옥", "OAK_KIT", 2,
                 [("concrete", 4), ("teal", 3), ("rust", 3), ("plum", 3), ("olive", 3), None],
                 {"baseboard": (26, 22, 24), "baseboard_h": 4, "cap": (70, 62, 64, 255), "low_cap": (150, 100, 54, 255),
                  "w_shade": 0.8, "glass": (255, 228, 204, 30), "frame": (66, 58, 56, 255)},
                 items={"meeting": {"f": (2, 2), "fit": 1.0, "base": "center"}, "reception": {"f": (2, 1), "fit": 1.0}},
                 decor={"window": {"w": 32, "h": 72, "bottom": 4}, "exit": {"w": 64, "h": DOOR_H}, "exitOpen": {"w": 64, "h": DOOR_H}})


if __name__ == "__main__":
    name = ARGV[0]
    THEMES[name] = {"birch": birch, "night": night, "oak": oak}[name]()
    build(name)
