#!/bin/bash
set -e
SG=~/.claude/skills/sprite-gen/.venv/Scripts/sprite-gen.exe
HERE="$(pwd -W)"
$SG prepare --out-dir "$HERE/run1" --character-id office-worker-bob --base-image "$HERE/base-v1.png" --request "$HERE/../char/request.json" --directions down45,up45 --cell-width 40 --cell-height 48 --chroma-key "#00FF00" --fit-pixel-unfake --fit-align-y bottom --fit-align-x foot-centroid --style "chunky 16-bit pixel art, clean 1px dark outline, flat 2-3 tone shading" --description "chibi office worker with a vivid purple shoulder-length bob haircut with bangs, bright cyan short-sleeve shirt, dark navy trousers, charcoal shoes" > prepare.log 2>&1
$SG gen-set --run-dir "$HERE/run1" --states down45_idle,up45_idle --provider codex --concurrency 2 > stage1.log 2>&1
python - <<'PY'
import json
from pathlib import Path
p = Path("run1/sprite-request.json")
d = json.loads(p.read_text(encoding="utf-8"))
d["cell"].update({"width": 640, "height": 720, "safe_margin_x": 8, "safe_margin_y": 8})
d["fit"] = {"pixel_unfake": False, "resample": "kcentroid", "align_x": "foot-centroid", "align_y": "bottom"}
p.write_bytes(json.dumps(d, ensure_ascii=False, indent=2).encode("utf-8"))
PY
$SG extract --run-dir "$HERE/run1" --states down45_idle,up45_idle > extract1.log 2>&1
$SG anchor --run-dir "$HERE/run1" --all --scale 1 > anchor.log 2>&1
$SG gen-set --run-dir "$HERE/run1" --states down45_walk,up45_walk,up45_sit,up45_type,up45_seat --provider codex --concurrency 5 > stage2.log 2>&1
$SG extract --run-dir "$HERE/run1" > extract2.log 2>&1
echo PIPELINE_OK
