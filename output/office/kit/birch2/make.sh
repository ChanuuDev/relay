#!/bin/sh
# 자작나무 사옥 v2 그림 다섯 장을 Codex로 만든다. sh make.sh
cd /c/workspace/agent-session-chain/output/office/kit/birch2 || exit 1
SG=~/.claude/skills/sprite-gen/.venv/Scripts/sprite-gen.exe
REF=../../../../src/web/public/office/kit-birch.png
STYLE="Bright, warm Scandinavian forest-office style: pale birch wood, cream linen, sage and moss green, honey oak, soft daylight, soft clean shading, crisp painted pixel-art-like edges. Match the materials and rendering of the reference sprite atlas."
ISO="Strict 2:1 isometric (dimetric) projection for every object: floor edges run at about 26.6 degrees, one horizontal axis goes from upper-left to lower-right and the other from upper-right to lower-left. Camera looks down from the lower side. No ground plane, no floor tiles, no cast shadows on the ground, no people, no text, no letters."

cat > backdrop.prompt.txt <<EOF
A wide landscape (16:9) background illustration for a cosy isometric office-building game. A floating isometric office island will be drawn ON TOP of the middle of this picture, covering roughly the central 70 percent, so keep the centre calm, soft and low in detail, and put the interesting scenery around the edges and in the four corners. Soft painterly storybook style with gentle depth-of-field blur so it reads as a far background. No text, no people, no buildings in the centre.

Scene: an ENCHANTED FAIRY-TALE FOREST seen from high above in soft golden morning light. Along the left and right edges and in the corners rise giant ancient mossy trees with huge roots, tiny round fairy doors and windows glowing warmly in their trunks, little lanterns and rope bridges between branches, clusters of glowing mushrooms, floating sparkles and fireflies. Far below in the calm centre, a soft misty green forest clearing with a winding silver stream and gentle sunbeams falling through the canopy. Light, magical and airy (fresh greens, warm gold light, soft cream mist) so a bright birch-wood office floats above the forest like a little island.
EOF

cat > furniture.prompt.txt <<EOF
A sprite sheet of NINE separate interior objects for an isometric (quarter-view) office building game, arranged in a clean 3x3 grid with very generous empty space around every object so no two objects touch. $STYLE

$ISO

Objects, in reading order (left to right, top to bottom):
1. A cafe coffee bar counter in birch wood with a white top, an espresso machine, cups, a jar of beans and a small plant; long side running from upper-left to lower-right, front panel facing toward the lower-left.
2. A large monstera plant in a woven seagrass basket (as tall as a person).
3. A free-standing A-frame birch ladder shelf holding trailing pothos plants, small pots and a few books.
4. Two round linen floor poufs, one sage green and one cream, sitting together.
5. A long communal birch dining table with a bench on each long side, a small vase of wildflowers and two cups on top; long side running from upper-left to lower-right.
6. A cosy rounded cream boucle lounge armchair with a birch frame and a small sage cushion, its seat facing toward the lower-left.
7. A large magical old tree with lush leaves and tiny warm fairy-light strings glowing in its branches, growing from a wide round birch planter ringed by a built-in wooden bench, with small ferns and little mushrooms around the trunk (the atrium centrepiece, much bigger than the other objects).
8. A tall arched birch bookcase (taller than a person) full of books, ceramics and small plants; long side running from upper-left to lower-right, shelves open toward the lower-left.
9. A small lemon tree with yellow lemons in a terracotta pot.

Background: perfectly flat solid magenta (#FF00FF) everywhere outside the objects.
EOF

cat > wall.prompt.txt <<EOF
A sprite sheet of TWELVE separate flat wall elements for a cosy office building game, drawn perfectly FRONT-ON (orthographic, viewed straight from the front, no perspective, no isometric angle), arranged in a clean 4 columns x 3 rows grid with generous empty space around each element so nothing touches. $STYLE No text, no letters, no logos.

Elements, in reading order (left to right, top to bottom):
1. A tall ARCHED window (rounded top) with a thin white frame and slim mullions; through the glass a sunny enchanted forest with giant trees and golden sunbeams (portrait, about 1:1.8).
2. A living moss wall panel covered in soft green moss with small ferns and tiny leafy plants, in a thin birch frame (landscape, 2:1).
3. A square panel of vertical pale birch wood slats.
4. A large botanical print of fern leaves in a thin birch frame (portrait).
5. A round mirror with a woven rattan frame.
6. A floating birch wall shelf holding small potted plants, a few books and a candle (wide landscape, 3:1).
7. A cream cotton macrame wall hanging on a wooden rod (portrait).
8. A framed soft watercolour landscape of a misty forest (landscape, 3:2).
9. A wall-mounted wooden planter box with trailing ivy hanging down (landscape).
10. A warm brass wall lantern with a glowing candle-like light.
11. A linen pinboard with pencil sketches and pressed leaves pinned on it, birch frame (landscape, 3:2).
12. A round wall clock with a birch wood face.

Background: perfectly flat solid magenta (#FF00FF) everywhere outside the elements.
EOF

cat > rugs.prompt.txt <<EOF
SIX separate items for a game, each drawn perfectly TOP-DOWN (orthographic, looking straight down, no perspective, no shadows), arranged in a 3 columns x 2 rows grid with generous space between them. $STYLE No text.

1. A large ROUND braided jute rug, natural beige with cream rings.
2. A rectangular Scandinavian wool rug, cream with a soft sage-green leaf pattern and a thin border (landscape 3:2).
3. A rectangular flat-woven kilim rug with terracotta, mustard and cream stripes and short fringes on the two short ends (landscape 3:2).
4. A ROUND moss-green tufted wool rug with a subtle concentric texture.
5. A square seamless tileable texture of light oak herringbone parquet that fills its whole square edge to edge.
6. A square seamless tileable texture of vertical pale birch wood wall paneling boards that fills its whole square edge to edge.

Background: perfectly flat solid magenta (#FF00FF) everywhere outside the items (the two textures fill their squares completely).
EOF

cat > edge.prompt.txt <<EOF
A long horizontal game texture strip (wide landscape, about 4:1) showing the SIDE of a small floating island, drawn perfectly front-on with no perspective, tileable seamlessly from left to right. From top to bottom: a thin top band of lush bright green grass and soft moss with tiny white wildflowers hanging slightly over the edge; below it a band of rich warm brown earth with small stones and pebbles; and from the bottom of the earth, hanging roots and trailing green vines dangling down unevenly and tapering off. Soft painted storybook style, bright daylight. Background: perfectly flat solid magenta (#FF00FF) everywhere outside the island side and the dangling roots. No text.
EOF

for n in backdrop furniture wall rugs edge; do
  if [ $n = backdrop ]; then ARGS=""; else ARGS="--ref $REF --transparent --chroma-key magenta"; fi
  ( timeout 1500 $SG gen --provider codex --prompt-file $n.prompt.txt $ARGS --out $n.png --report $n.report.json > $n.log 2>&1; echo "exit=$?" >> $n.log
    if [ $n != backdrop ]; then $SG cutout $n.png.raw.png --key magenta --decontam palette --out ${n}_cut.png >> $n.log 2>&1; echo "cut=$?" >> $n.log; fi ) &
done
wait
echo done
