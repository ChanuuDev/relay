#!/bin/sh
# 사옥 배경 세 장을 Codex로 만든다. sh make.sh
cd /c/workspace/agent-session-chain/output/office/kit/backdrop || exit 1
SG=~/.claude/skills/sprite-gen/.venv/Scripts/sprite-gen.exe
COMMON="A wide landscape (16:9) background illustration for a cosy isometric office-building game. A floating isometric office diorama will be drawn ON TOP of the middle of this picture, covering roughly the central 70 percent, so keep the centre calm, soft and low in detail, and put the interesting scenery around the edges and in the four corners. Soft painterly style with gentle depth-of-field blur so it reads as a far background, harmonious with the colours of the reference image (the reference shows the office that will sit on top). No text, no letters, no logos, no people, no isometric building in the centre."

cat > night.prompt.txt <<EOF
$COMMON

Scene: a calm NIGHT panorama seen from very high above a big city. The top half is a deep navy-to-indigo night sky with soft stars, a faint milky glow and a thin crescent moon near the top-right corner. Far below, filling the bottom corners and the lower edge, a vast city glitters with warm amber and cool blue lights, distant skyscrapers with lit windows along the left and right edges, soft bokeh and a light haze of city glow rising from below. Overall dark and moody so a glowing office floats in the night sky above the city.
EOF

cat > birch.prompt.txt <<EOF
$COMMON

Scene: the bright, airy SHOWROOM of a Scandinavian furniture company in daylight. Warm white walls and tall windows on the far edges with soft sunlight streaming in and gentle leaf shadows; a pale birch-wood plank floor stretching out at the bottom; along the left and right edges and in the bottom corners, neatly displayed birch and white furniture pieces slightly out of focus (lounge chairs, a sofa with linen cushions, low shelves with ceramics, a floor lamp, potted plants, stacked wood samples); a few birch trunks visible through the windows. Clean, warm, catalogue-like and very light in tone (cream, honey birch, sage green).
EOF

cat > oak.prompt.txt <<EOF
$COMMON

Scene: a glowing SUNSET over a great city, seen from a penthouse height. The upper part is a warm gradient sky from golden orange near the horizon to rose and dusky violet at the top, with soft clouds lit from below and the setting sun low near the right edge. Along the bottom and the lower corners, a skyline of tall towers in deep purple and charcoal silhouettes with warm lit windows, a river reflecting the sunset on the lower left, a bridge far away. Rich, warm and cinematic.
EOF

for n in night birch oak; do
  ( timeout 1200 $SG gen --provider codex --prompt-file $n.prompt.txt --ref ref-$n.png --out $n.png --report $n.report.json > $n.log 2>&1; echo "exit=$?" >> $n.log ) &
done
wait
echo done
