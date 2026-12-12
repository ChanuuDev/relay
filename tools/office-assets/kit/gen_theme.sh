#!/bin/sh
# 사옥 하나의 시트 다섯 장을 Codex로 만든다. sh gen_theme.sh <theme> <ref>
T=$1; REF=$2
SG="${SPRITE_GEN:-$HOME/.claude/skills/sprite-gen/.venv/Scripts/sprite-gen.exe}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
WORK_ROOT="${OFFICE_ASSETS_WORK_DIR:-$REPO_ROOT/.local/office-work}"
cd "$WORK_ROOT/kit/$T" || exit 1
for n in furniture props chairs; do
  ( timeout 1200 $SG gen --provider codex --prompt-file $n.prompt.txt --ref $REF --transparent --chroma-key magenta --out $n.png --report $n.report.json > $n.log 2>&1; echo "exit=$?" >> $n.log
    $SG cutout $n.png.raw.png --key magenta --decontam palette --out ${n}_cut.png >> $n.log 2>&1; echo "cut=$?" >> $n.log ) &
done
( timeout 1200 $SG gen --provider codex --prompt-file wall.prompt.txt --ref $REF --transparent --chroma-key green --out wall.png --report wall.report.json > wall.log 2>&1; echo "exit=$?" >> wall.log
  $SG cutout wall.png.raw.png --key green --decontam palette --out wall_cut.png >> wall.log 2>&1; echo "cut=$?" >> wall.log ) &
( timeout 1200 $SG gen --provider codex --prompt-file textures.prompt.txt --ref $REF --out textures.png --report textures.report.json > textures.log 2>&1; echo "exit=$?" >> textures.log ) &
wait
echo "$T done"
