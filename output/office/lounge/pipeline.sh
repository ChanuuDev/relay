#!/bin/bash
set -e
SG=~/.claude/skills/sprite-gen/.venv/Scripts/sprite-gen.exe
HERE="$(pwd -W)"
for body in a b; do
  if [ $body = a ]; then SRC=../char/run1; DESC="chibi office worker with vivid purple spiky hair, bright cyan short-sleeve shirt, dark navy trousers, charcoal shoes"; else SRC=../char2/run1; DESC="chibi office worker with a vivid purple shoulder-length bob haircut with bangs, bright cyan short-sleeve shirt, dark navy trousers, charcoal shoes"; fi
  $SG prepare --out-dir "$HERE/run-$body" --character-id lounge-$body --base-image "$(cd $SRC && pwd -W)/references/anchors/down45-anchor-x1.png" --request "$HERE/request.json" --cell-width 40 --cell-height 48 --chroma-key "#00FF00" --fit-pixel-unfake --fit-align-y bottom --fit-align-x foot-centroid --style "chunky 16-bit pixel art, clean 1px dark outline, flat 2-3 tone shading" --description "$DESC" > prepare-$body.log 2>&1
done
$SG gen-set --run-dir "$HERE/run-a" --provider codex > gen-a.log 2>&1 &
$SG gen-set --run-dir "$HERE/run-b" --provider codex > gen-b.log 2>&1 &
wait
for body in a b; do
python - "$body" <<'PY'
import json, sys
from pathlib import Path
p = Path(f"run-{sys.argv[1]}/sprite-request.json")
d = json.loads(p.read_text(encoding="utf-8"))
d["cell"].update({"width": 640, "height": 720, "safe_margin_x": 8, "safe_margin_y": 8})
d["fit"] = {"pixel_unfake": False, "resample": "kcentroid", "align_x": "foot-centroid", "align_y": "bottom"}
p.write_bytes(json.dumps(d, ensure_ascii=False, indent=2).encode("utf-8"))
PY
$SG extract --run-dir "$HERE/run-$body" > extract-$body.log 2>&1
done
echo PIPELINE_OK
