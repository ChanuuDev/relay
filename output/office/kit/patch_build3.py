from pathlib import Path
p = Path(__file__).resolve().parent / "build_kit.py"
s = p.read_bytes().decode()

def rep(old, new):
    global s
    assert s.count(old) == 1, (s.count(old), old[:90])
    s = s.replace(old, new)

# 1) 러그: 위에서 내려다본 그림을 바닥 마름모로 투영
rep('''# ---------------------------------------------------------------- 가구

def fit_item(img: Image.Image, spec):''', '''# ---------------------------------------------------------------- 러그(바닥 깔개)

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

def fit_item(img: Image.Image, spec):''')

rep('''        if "anchor" in spec:
            small, anchor = src, spec["anchor"]
        else:
            small, anchor = fit_item(src, spec)''', '''        if "anchor" in spec:
            small, anchor = src, spec["anchor"]
        elif spec.get("rug"):
            small, anchor = project_rug(src, *spec["f"])
        else:
            small, anchor = fit_item(src, spec)''')

# 2) 나무 판벽과 섬 옆면
rep('''    posts = {}
    for kind in ("wall", "glass", "low"):
        img, anchor = post(cfg, kind)
        sprites[f"post:{kind}"], anchors[f"post:{kind}"] = img, anchor
        posts[kind] = f"post:{kind}"
''', '''    posts = {}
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
''')

rep('''        "decor": {name: {"span": entry["span"], "n": sprite(entry["n"]), "w": sprite(entry["w"])} for name, entry in decors.items()},
    }''', '''        "decor": {name: {"span": entry["span"], "n": sprite(entry["n"]), "w": sprite(entry["w"])} for name, entry in decors.items()},
        **({"edge": sprite(edge_key)} if edge_key else {}),
    }''')

rep('''# ---------------------------------------------------------------- 묶기''', '''# ---------------------------------------------------------------- 섬 옆면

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


# ---------------------------------------------------------------- 묶기''')

# 3) 바닥: 다른 시트의 재질 더하기
rep('''    swatches = floor_swatches(tex_sheet, *cfg["floors"]["grid"], cfg["floors"]["names"])''', '''    swatches = floor_swatches(tex_sheet, *cfg["floors"]["grid"], cfg["floors"]["names"])
    for name, (file, grid, index, span, keep) in cfg.get("extra_floors", {}).items():
        tile = extra_floor(folder / file, *grid, index, span)
        swatches[name] = (flatten(premul_resize(tile, (span * 48, span * 48)), keep), span)''')

# 4) 자작나무 설정
rep('''def birch():
    return theme("birch", "자작나무 사옥", "BIRCH_KIT", 1,
                 [("wood", 2), ("carpet", 3), ("mustard", 3), ("lavender", 3), ("sage", 3), None],
                 {"baseboard": (226, 196, 150), "baseboard_h": 4, "cap": (250, 248, 242, 255), "low_cap": (228, 196, 146, 255),
                  "w_shade": 0.88, "glass": (205, 232, 240, 70), "frame": (196, 204, 212, 255)},
                 decor={"exitOpen": {"hole": ((214, 236, 246), (238, 246, 232))}})''', '''def birch():
    cfg = theme("birch", "자작나무 사옥", "BIRCH_KIT", 2,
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
    cfg["edge"] = {"file": "edge2_cut.png", "height": 66, "lift": 6}
    return cfg''')
p.write_bytes(s.encode())
print("ok")
