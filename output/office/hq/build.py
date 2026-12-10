"""사옥 좌표 JSON을 검사하고 TS 파일·WebP로 내보낸다.

python build.py birch   -> birch-layout.json 검사, src/web/lib/office/hq-birch.ts, src/web/public/office/hq-birch.webp, birch-overlay.png
"""
import heapq
import json
import math
import sys
from pathlib import Path
from PIL import Image

from grid import draw_layout, font
from PIL import ImageDraw

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CONST = {"birch": "BIRCH_LAYOUT", "oak": "OAK_LAYOUT"}
TITLE = {"birch": "자작나무 사옥(낮)", "oak": "오크 사옥(노을)"}


def inside(poly, x, y):
    hit = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            hit = not hit
        j = i
    return hit


def check(layout):
    problems = []
    nodes = dict(layout["nodes"])
    links = {}

    def link(a, b):
        links.setdefault(a, set()).add(b)
        links.setdefault(b, set()).add(a)

    for a, b in layout["edges"]:
        for n in (a, b):
            if n not in nodes:
                problems.append(f"edge node missing: {n}")
        link(a, b)
    center = layout["hall"]["center"]
    nodes["hall:center"] = center
    nearest = sorted(layout["nodes"].items(), key=lambda kv: math.dist(kv[1], center))[:3]
    for nid, _ in nearest:
        link("hall:center", nid)
    for i, p in enumerate(layout["hall"]["spawn"]):
        nodes[f"spawn:{i}"] = p
        link(f"spawn:{i}", "hall:center")
    for i, p in enumerate(layout["hall"]["wander"]):
        nodes[f"wander:{i}"] = p
        link(f"wander:{i}", "hall:center")
    areas = layout.get("areas", {})
    for zone, z in layout["zones"].items():
        if z["door"] not in nodes:
            problems.append(f"door missing: {zone} {z['door']}")
        for seat in z["seats"]:
            sid = f"seat:{seat['id']}"
            nodes[sid] = seat["chair"]
            if seat["approach"] not in nodes:
                problems.append(f"approach missing: {seat['id']} -> {seat['approach']}")
            link(sid, seat["approach"])
            if zone in areas and not inside(areas[zone], *seat["chair"]):
                problems.append(f"seat outside area: {seat['id']}")
    for p in layout["hall"]["spawn"] + layout["hall"]["wander"]:
        if "hall" in areas and not inside(areas["hall"], *p):
            problems.append(f"hall point outside hall area: {p}")
    # 홀 가운데에서 모든 좌석·출구까지 길이 있는지(좌석 노드는 끝점일 때만 지난다)
    def reach(target):
        best = {"hall:center": 0}
        heap = [(0, "hall:center")]
        while heap:
            d, cur = heapq.heappop(heap)
            if cur == target:
                return True
            for nxt in links.get(cur, ()):
                if nxt != target and nxt.startswith("seat:"):
                    continue
                nd = d + math.dist(nodes[cur], nodes[nxt])
                if nd < best.get(nxt, 1e18):
                    best[nxt] = nd
                    heapq.heappush(heap, (nd, nxt))
        return False

    for z in layout["zones"].values():
        for seat in z["seats"]:
            if not reach(f"seat:{seat['id']}"):
                problems.append(f"unreachable seat: {seat['id']}")
    if layout.get("exit") and not reach(layout["exit"]):
        problems.append("unreachable exit")
    w, h = layout["image"]["width"], layout["image"]["height"]
    for nid, (x, y) in nodes.items():
        if not (0 <= x <= w and 0 <= y <= h):
            problems.append(f"out of image: {nid}")
    return problems


def main(name):
    layout = json.loads((HERE / f"{name}-layout.json").read_text(encoding="utf-8"))
    problems = check(layout)
    for p in problems:
        print("PROBLEM", p)
    im = Image.open(HERE / f"{name}.png").convert("RGB")
    assert im.size == (layout["image"]["width"], layout["image"]["height"]), im.size
    over = im.copy()
    d = ImageDraw.Draw(over, "RGBA")
    draw_layout(d, layout, lambda p: (p[0], p[1]), font(11))
    over.save(HERE / f"{name}-overlay.png")
    if "--export" in sys.argv:
        im.save(ROOT / "src" / "web" / "public" / "office" / f"hq-{name}.webp", quality=92, method=6)
        body = json.dumps(layout, ensure_ascii=False, separators=(", ", ": "))
        ts = (f"// {TITLE[name]}의 좌석·길·구역 좌표. 좌표는 그림(public/office/hq-{name}.webp) 픽셀이며 손으로 고쳐도 된다.\n"
              f"// 저장소 밖 작업 폴더(output/office/hq)의 {name}-layout.json을 build.py로 검사해 옮겼다.\n"
              "import type { OfficeLayout } from \"./layout\";\n\n"
              f"export const {CONST[name]}: OfficeLayout = {body};\n")
        (ROOT / "src" / "web" / "lib" / "office" / f"hq-{name}.ts").write_bytes(ts.encode("utf-8"))
        print("exported")
    print("problems:", len(problems))


if __name__ == "__main__":
    main(sys.argv[1])
