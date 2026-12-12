"""Check the shipped atlas against its metadata and compare existing bodies pixel for pixel."""
import io
import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from paths import find_repo_root

ROOT = find_repo_root(__file__)
DATA = "src/web/lib/office/office-data.ts"
ART = "src/web/public/office/worker.png"


def metadata(text):
    return json.loads(re.search(r"export const SPRITES: SpriteSheet = (\{.*\});", text).group(1))


sheet = metadata((ROOT / DATA).read_text(encoding="utf-8"))
atlas = Image.open(ROOT / ART).convert("RGBA")
previous = metadata(subprocess.check_output(["git", "show", f"HEAD:{DATA}"], cwd=ROOT).decode("utf-8"))
previous_atlas = Image.open(io.BytesIO(subprocess.check_output(["git", "show", f"HEAD:{ART}"], cwd=ROOT))).convert("RGBA")
assert len(sheet["bodies"]) == 12
assert len({body["name"] for body in sheet["bodies"]}) == 12
names = ["front_idle", "back_idle", "front_walk", "back_walk", "sit", "type", "seat", "grab", "lounge"]
expected = [4, 4, 6, 6, 4, 4, 4, 6, 4]
frames = 0


def pixels(image, rect, anchor):
    x, y, w, h = rect
    arr = np.array(image.crop((x, y, x + w, y + h)))
    ys, xs = np.nonzero(arr[:, :, 3])
    return {(int(px - anchor[0]), int(py - anchor[1])): tuple(arr[py, px]) for py, px in zip(ys, xs)}


for body in sheet["bodies"]:
    old = next((old for old in previous["bodies"] if old["name"] == body["name"]), None)
    bx, by, bw, bh = body["band"]
    assert bx >= 0 and by >= 0 and bx + bw <= atlas.width and by + bh <= atlas.height
    assert set(body["anims"]) == set(names)
    for name, count in zip(names, expected):
        anim = body["anims"][name]
        assert len(anim["frames"]) == count, (body["name"], name)
        for index, (x, y, w, h) in enumerate(anim["frames"]):
            assert bx <= x and by <= y and x + w <= bx + bw and y + h <= by + bh
            crop = atlas.crop((x, y, x + w, y + h))
            box = crop.getbbox()
            assert box, (body["name"], name, index, "empty frame")
            if not old:
                assert box[0] > 0 and box[1] > 0 and box[2] < w and box[3] < h, (body["name"], name, index, box)
            arr = np.array(crop)
            a = arr[:, :, 3] > 0
            rgb = arr[a, :3].astype(np.int16)
            assert not ((rgb[:, 1] > 180) & (rgb[:, 1] > rgb[:, 0] * 1.6) & (rgb[:, 1] > rgb[:, 2] * 1.6)).any(), (body["name"], name, "green fringe")
            frames += 1
    if old:
        assert body["palette"] == old["palette"] and body["bases"] == old["bases"], body["name"]
        for name in names:
            before, after = old["anims"][name], body["anims"][name]
            for index, rect in enumerate(before["frames"]):
                old_anchor = before.get("anchors", [before["anchor"]] * len(before["frames"]))[index]
                new_anchor = after.get("anchors", [after["anchor"]] * len(after["frames"]))[index]
                assert pixels(previous_atlas, rect, old_anchor) == pixels(atlas, after["frames"][index], new_anchor), (body["name"], name, index, "changed old pixels")
print(json.dumps({"bodies": len(sheet["bodies"]), "animations": len(sheet["bodies"]) * 9, "frames": frames,
                  "atlas": atlas.size, "existing_bodies_preserved": len(previous["bodies"])}, indent=2))
