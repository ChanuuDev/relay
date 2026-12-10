from pathlib import Path
p = Path(__file__).resolve().parent / "build_kit.py"
s = p.read_bytes().decode()
start = s.index("def birch():")
end = s.index('if __name__ == "__main__":')
new = '''SHEETS = [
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
    return theme("birch", "자작나무 사옥", "BIRCH_KIT", 1,
                 [("wood", 2), ("carpet", 3), ("mustard", 3), ("lavender", 3), ("sage", 3), None],
                 {"baseboard": (226, 196, 150), "baseboard_h": 4, "cap": (250, 248, 242, 255), "low_cap": (228, 196, 146, 255),
                  "w_shade": 0.88, "glass": (205, 232, 240, 70), "frame": (196, 204, 212, 255)},
                 decor={"exitOpen": {"hole": ((214, 236, 246), (238, 246, 232))}})


def night():
    return theme("night", "야간 본사", "NIGHT_KIT", 1,
                 [("stone", 3), ("carpet", 3), ("orange", 3), ("violet", 3), ("green", 3), None],
                 {"baseboard": (30, 36, 64), "baseboard_h": 4, "cap": (74, 86, 136, 255), "low_cap": (122, 80, 48, 255),
                  "w_shade": 0.8, "glass": (110, 150, 230, 52), "frame": (66, 78, 128, 255)},
                 decor={"exitOpen": {"hole": ((30, 40, 80), (14, 20, 44))}, "window": {"h": 56, "bottom": 16}})


def oak():
    return theme("oak", "오크 사옥", "OAK_KIT", 1,
                 [("concrete", 4), ("teal", 3), ("rust", 3), ("plum", 3), ("olive", 3), None],
                 {"baseboard": (26, 22, 24), "baseboard_h": 4, "cap": (70, 62, 64, 255), "low_cap": (150, 100, 54, 255),
                  "w_shade": 0.8, "glass": (255, 214, 176, 42), "frame": (38, 34, 38, 255)},
                 items={"meeting": {"f": (2, 2), "fit": 1.0, "base": "center"}, "reception": {"f": (2, 1), "fit": 1.0}},
                 decor={"window": {"w": 32, "h": 72, "bottom": 4}, "exit": {"w": 64, "h": DOOR_H}, "exitOpen": {"w": 64, "h": DOOR_H}})


'''
s = s[:start] + new + s[end:]
s = s.replace('THEMES[name] = {"birch": birch}[name]()', 'THEMES[name] = {"birch": birch, "night": night, "oak": oak}[name]()')

old = '''    for sheet in cfg["sheets"]:
        img = Image.open(folder / sheet["file"]).convert("RGBA")
        cuts.update(cut_cells(img, *sheet["grid"], sheet["names"]))'''
new = '''    for sheet in cfg["sheets"]:
        img = Image.open(folder / sheet["file"]).convert("RGBA")
        if sheet.get("despill"):
            img = despill_magenta(img)
        cuts.update(cut_cells(img, *sheet["grid"], sheet["names"]))'''
assert old in s
s = s.replace(old, new)

old = "def components(mask: np.ndarray):"
new = '''def despill_magenta(img: Image.Image):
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


def components(mask: np.ndarray):'''
s = s.replace(old, new, 1)

old = '''        sw = sw.crop((0, 0, side, side))
        period = side - 40
        tiled, _ = make_tile(sw, period, axis="x", overlap=32)
        tiled = tiled.crop((0, 0, period, tiled.height))
        tiled2, _ = make_tile(tiled, period, axis="y", overlap=32)
        tiled2 = tiled2.crop((0, 0, period, period))
        size = span * 48'''
new = '''        sw = sw.crop((0, 0, side, side))
        if name in NO_QUILT:
            tiled2 = sheet.crop((round(cx * W / cols) + 5, round(cy * H / rows) + 5, round((cx + 1) * W / cols) - 5, round((cy + 1) * H / rows) - 5)).convert("RGBA")
        else:
            period = side - 40
            tiled, _ = make_tile(sw, period, axis="x", overlap=32)
            tiled = tiled.crop((0, 0, period, tiled.height))
            tiled2, _ = make_tile(tiled, period, axis="y", overlap=32)
            tiled2 = tiled2.crop((0, 0, period, period))
        size = span * 48'''
assert old in s
s = s.replace(old, new)
s = s.replace('FLAT_KEEP = {"wood", "stone", "concrete"}', 'FLAT_KEEP = {"wood", "stone", "concrete"}\n# 칸 무늬(줄눈)가 그려진 재질: 이어 붙이면 줄눈이 어긋나므로 시트 그대로 되풀이한다.\nNO_QUILT = {"stone"}')
s = s.replace('''    arr = np.asarray(img.convert("RGB")).astype(np.float32)
    blur = np.asarray(img.convert("RGB").filter(ImageFilter.GaussianBlur(img.width / 6))).astype(np.float32)
''', '''    arr = np.asarray(img.convert("RGB")).astype(np.float32)
''')
p.write_bytes(s.encode())
print("ok")
