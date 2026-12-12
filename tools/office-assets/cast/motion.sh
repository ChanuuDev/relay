#!/bin/bash
# One subject's motion rows: prepare -> idle anchors -> raw-scale extract -> anchors -> remaining rows -> extract.
# Usage: motion.sh <avatars|pets> <key> <base version>
set -u
SG="${SPRITE_GEN:-$HOME/.claude/skills/sprite-gen/.venv/Scripts/sprite-gen.exe}"
PY="${SPRITE_GEN_PY:-$HOME/.claude/skills/sprite-gen/.venv/Scripts/python.exe}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -W)"
REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd -W)"
WORK_ROOT="${OFFICE_ASSETS_WORK_DIR:-$REPO_ROOT/.local/office-work}"
cd "$WORK_ROOT/cast/$1/$2" || exit 1
HERE="$(pwd -W)"
KIND="$1"; KEY="$2"; VERSION="${3:-v1}"
RUN="$HERE/run1"
CONC="${CONC:-2}"
log() { echo "$KEY $* $(date +%T)"; }

if [ "$KIND" = avatars ]; then
  REQUEST="$SCRIPT_DIR/avatar-request.json"; PLAN=(); ROWS=down45_walk,up45_walk,up45_sit,up45_type,up45_seat,down45_grab,down45_lounge
else
  REQUEST="$HERE/request.json"; PLAN=(--body-plan quadruped); ROWS=down45_walk,up45_walk,down45_cry,down45_jump,down45_sleep,down45_interact
fi

if [ ! -f run1/sprite-request.json ]; then
  "$SG" prepare --out-dir "$RUN" --character-id "$KEY" --base-image "$HERE/base-$VERSION.png" --request "$REQUEST" \
    --directions down45,up45 "${PLAN[@]}" --cell-width 40 --cell-height 48 --chroma-key "#00FF00" --fit-pixel-unfake \
    --fit-align-y bottom --fit-align-x foot-centroid --style "chunky 16-bit pixel art, clean 1px dark outline, flat 2-3 tone shading" \
    --description "$(cat desc.txt)" > prepare.log 2>&1 || { log PREPARE_FAIL; exit 1; }
  # extract at the generated scale: a cell larger than the art and no pixel un-faking (rows are normalised by hand later)
  "$PY" -I - <<'PY'
import json
from pathlib import Path
p = Path("run1/sprite-request.json")
d = json.loads(p.read_text(encoding="utf-8"))
d["cell"].update({"width": 640, "height": 720, "safe_margin_x": 8, "safe_margin_y": 8})
d["fit"] = {"pixel_unfake": False, "resample": "kcentroid", "align_x": "foot-centroid", "align_y": "bottom"}
p.write_bytes(json.dumps(d, ensure_ascii=False, indent=2).encode("utf-8"))
PY
fi
log prepared
if [ ! -f run1/references/anchors/down45-anchor-x1.png ]; then
  "$SG" gen-set --run-dir "$RUN" --states down45_idle,up45_idle --provider codex --model gpt-6.1-sol --concurrency "$CONC" > stage1.log 2>&1 || { log STAGE1_FAIL; exit 1; }
  "$SG" extract --run-dir "$RUN" --states down45_idle,up45_idle > extract1.log 2>&1 || { log EXTRACT1_FAIL; exit 1; }
  "$SG" anchor --run-dir "$RUN" --all --scale 1 > anchor.log 2>&1 || { log ANCHOR_FAIL; exit 1; }
fi
log anchors
"$SG" gen-set --run-dir "$RUN" --states "$ROWS" --provider codex --model gpt-6.1-sol --concurrency "$CONC" > stage2.log 2>&1 || { log STAGE2_FAIL; exit 1; }
"$SG" extract --run-dir "$RUN" > extract2.log 2>&1 || { log EXTRACT2_FAIL; exit 1; }
log DONE
