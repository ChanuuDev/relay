"""야간 본사·오크 사옥 시트 프롬프트를 만든다. python make_prompts.py [--work-dir <path>]"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from paths import pop_work_dir_arg, resolve_work_dir

_CLI_WORK_DIR, _ = pop_work_dir_arg(sys.argv[1:])
ROOT = resolve_work_dir("kit", _CLI_WORK_DIR, __file__)

ISO = ("Strict 2:1 isometric (dimetric) projection for every object: floor edges run at about 26.6 degrees, one horizontal axis goes from upper-left "
       "to lower-right and the other from upper-right to lower-left. Camera looks down from the lower side. No ground plane, no floor tiles, "
       "no cast shadows on the ground, no people, no text, no letters, no labels.")

THEMES = {
    "night": {
        "style": "Match the art style, colours and lighting of the reference image exactly: a cosy NIGHT-TIME office in detailed pixel-art style, deep navy and slate tones, warm walnut wood, glowing blue monitor screens, warm amber lamp light, crisp pixel edges.",
        "key": "magenta",
        "furniture": [
            "A long walnut-wood bench desk with dark metal legs for two workers, its long side running from upper-left to lower-right, two monitors with softly glowing blue screens and keyboards along its far (upper-right) edge, the screens facing toward the lower-left, a small dark drawer pedestal under it.",
            "A low walnut bookshelf (waist height), long side running from upper-left to lower-right, shelves open toward the lower-left, filled with colourful books, binders and a small plant.",
            "A small dark slate-grey two-drawer filing cabinet with walnut top, cube-shaped.",
            "A dark green velvet two-seat sofa with walnut legs, its long side running from upper-left to lower-right, the seat facing toward the lower-left, one cream cushion.",
            "A matching dark green velvet armchair with walnut legs, facing toward the lower-left.",
            "A small round walnut coffee table with a little potted plant and a book on top.",
            "A rectangular walnut meeting table for six people, long side running from upper-left to lower-right, a laptop with glowing screen and papers on top, no chairs.",
            "A curved walnut reception counter with a warm glowing front panel and a monitor on top, long side running from upper-right to lower-left, front facing toward the lower-right.",
            "A long walnut wooden bench without backrest, long side running from upper-left to lower-right.",
        ],
        "props": [
            "A small leafy green plant in a round white pot (knee height).",
            "A tall leafy indoor tree in a white cylindrical pot (as tall as a person).",
            "A long rectangular dark slate planter box filled with low green shrubs, long side running from upper-left to lower-right.",
            "A dark wood coat rack (person height) with a brown coat and a grey jacket hanging on it.",
            "An office water cooler with a blue water bottle on top, white body.",
            "A dark grey office printer / copier machine with small glowing status lights, cube-like.",
            "A tall slim floor lamp with a warm glowing amber shade and dark pole.",
            "A large hexagonal dark slate planter, about three times wider than the bench, with a small leafy tree growing from it, warm uplights glowing around its base (the lobby centrepiece).",
            "A low walnut sideboard cabinet, long side running from upper-left to lower-right, a small lamp and books on top.",
        ],
        "chairs": [
            "A dark navy ergonomic office desk chair on a five-star base with casters, seen from BEHIND: the backrest is nearest to the viewer at the lower-left and the seat faces away toward the upper-right.",
            "The same office desk chair seen from behind but facing toward the upper-left (mirror view).",
            "A walnut wood meeting chair with a dark navy fabric seat, four legs, seen from behind: backrest nearest the viewer at the lower-left, seat facing toward the upper-right.",
            "The same walnut meeting chair seen from the front, its seat facing toward the lower-right and its backrest at the upper-left.",
        ],
        "wall_style": "Match the colours and the pixel-art style of the reference image: night-time office, deep navy walls, walnut wood, dark metal frames, warm amber and cool blue glows.",
        "wall": [
            "A tall office window with a dark metal frame and one vertical mullion, through the glass a deep blue night sky with stars and distant city towers with lit windows (portrait, about 1:1.3).",
            "A pair of closed glass double doors with dark metal frames and vertical bar handles, soft blue reflections, portrait about 1:1.3.",
            "The same glass double doors slid fully OPEN (both glass panels pushed to the sides), showing an empty opening between them.",
            "An empty open doorway frame: just a slim dark metal door frame (two jambs and a header) with nothing inside it, portrait.",
            "A wide whiteboard with a dark frame, colourful sticky notes and simple marker diagrams, landscape about 2:1.",
            "A wall-mounted flat black TV screen showing a glowing cyan and purple dashboard, landscape 16:9.",
            "A cork board with pinned paper notes and photos, dark wood frame, landscape about 3:2.",
            "A framed abstract art print with glowing teal and navy shapes, dark frame, portrait.",
            "A framed abstract art print with warm amber and purple shapes, dark frame, landscape.",
            "A small round wall clock with white face and dark rim.",
            "A small modern wall lamp (sconce) with a warm glowing amber light.",
            "A square dark navy acoustic felt wall panel with subtle texture.",
        ],
        "textures": [
            "Dark slate-blue stone floor tiles, large square tiles with thin darker grout lines, subtle sheen.",
            "Dark blue-grey low-pile office carpet with a very fine woven texture.",
            "Burnt orange low-pile carpet with a very fine woven texture, slightly dim night lighting.",
            "Deep violet-purple low-pile carpet with a very fine woven texture, slightly dim night lighting.",
            "Deep forest-green low-pile carpet with a very fine woven texture, slightly dim night lighting.",
            "Deep navy-blue painted wall surface with a faint subtle texture.",
        ],
        "tex_style": "Colours must match the night-time office of the reference image (dim, cool, moody).",
    },
    "oak": {
        "style": "Match the art style, colours and lighting of the reference image exactly: an upscale penthouse office at SUNSET, warm golden light, rich oak wood, matte black steel, dark leather, detailed painted pixel-art-like rendering.",
        "key": "green",
        "furniture": [
            "A long oak-wood bench desk with matte black steel legs for two workers, its long side running from upper-left to lower-right, two monitors with softly glowing screens and keyboards along its far (upper-right) edge, the screens facing toward the lower-left, a small black drawer pedestal under it, a small brass desk lamp.",
            "A low bookshelf with black steel frame and oak shelves (waist height), long side running from upper-left to lower-right, shelves open toward the lower-left, filled with books, binders and a small plant.",
            "A small matte black two-drawer filing cabinet with oak top, cube-shaped.",
            "A dark green leather chesterfield-style two-seat sofa with black steel legs, its long side running from upper-left to lower-right, the seat facing toward the lower-left.",
            "A cognac-brown leather armchair with oak frame, facing toward the lower-left.",
            "A small round oak coffee table with black legs, a little potted plant and a book on top.",
            "A large ROUND oak meeting table on a black pedestal base, a laptop and papers on top, no chairs.",
            "A reception counter with vertical oak slat front panel and black top, a monitor on it, long side running from upper-right to lower-left, front facing toward the lower-right.",
            "A long oak wooden bench with black steel legs, without backrest, long side running from upper-left to lower-right.",
        ],
        "props": [
            "A small leafy green plant in a round matte black pot (knee height).",
            "A tall olive tree in a large concrete-grey cylindrical pot (as tall as a person).",
            "A long rectangular matte black steel planter box filled with low green shrubs, long side running from upper-left to lower-right.",
            "A matte black steel coat rack (person height) with a camel coat and a dark jacket hanging on it.",
            "An office water cooler with a water bottle on top, black body.",
            "A black office printer / copier machine, cube-like.",
            "A tall black arc floor lamp with a warm glowing brass dome shade.",
            "A large round planter of dark concrete, about three times wider than the bench, with a sculptural olive tree growing from it and small plants around the trunk (the hall centrepiece).",
            "A low oak sideboard cabinet with black steel legs, long side running from upper-left to lower-right, a vase and books on top.",
        ],
        "chairs": [
            "A black mesh ergonomic office desk chair on a five-star base with casters, seen from BEHIND: the backrest is nearest to the viewer at the lower-left and the seat faces away toward the upper-right.",
            "The same office desk chair seen from behind but facing toward the upper-left (mirror view).",
            "An oak and black steel meeting chair with a cognac leather seat, seen from behind: backrest nearest the viewer at the lower-left, seat facing toward the upper-right.",
            "The same meeting chair seen from the front, its seat facing toward the lower-right and its backrest at the upper-left.",
        ],
        "wall_style": "Match the colours and the painted style of the reference image: sunset penthouse office, charcoal walls, oak wood, black steel frames, warm golden light.",
        "wall": [
            "A tall floor-to-ceiling window with a thin black steel frame and one vertical mullion, through the glass a glowing orange-pink sunset sky over distant city skyscrapers (portrait, about 1:1.6).",
            "A pair of closed brushed steel ELEVATOR doors set in a dark frame, with a small glowing call indicator above, portrait about 1:1.3.",
            "The same elevator doors slid fully OPEN, showing a warmly lit elevator cabin interior between them.",
            "An empty open doorway frame: just a slim black steel door frame (two jambs and a header) with nothing inside it, portrait.",
            "A wide glass whiteboard with sticky notes and simple marker diagrams, black frame, landscape about 2:1.",
            "A wall-mounted flat black TV screen showing a glowing purple and orange dashboard, landscape 16:9.",
            "A cork board with pinned paper notes and photos, oak frame, landscape about 3:2.",
            "A framed abstract art print with terracotta and navy shapes, black frame, portrait.",
            "A framed abstract art print with warm orange and charcoal shapes, oak frame, landscape.",
            "A small round wall clock with white face and black rim.",
            "A small modern black wall lamp (sconce) with a warm glowing brass light.",
            "A square panel of vertical oak wood slats.",
        ],
        "textures": [
            "Polished light warm-grey concrete floor with subtle terrazzo specks and soft sunset reflections, no tiles.",
            "Deep teal low-pile office carpet with a very fine woven texture.",
            "Rust terracotta low-pile carpet with a very fine woven texture.",
            "Deep plum-magenta low-pile carpet with a very fine woven texture.",
            "Olive green low-pile carpet with a very fine woven texture.",
            "Dark charcoal grey painted wall surface with a faint subtle texture.",
        ],
        "tex_style": "Colours must match the warm sunset penthouse office of the reference image.",
    },
}

KEY_HEX = {"magenta": "#FF00FF", "green": "#00FF00"}


def numbered(items):
    return "\n".join(f"{index + 1}. {text}" for index, text in enumerate(items))


for name, t in THEMES.items():
    folder = ROOT / name
    folder.mkdir(parents=True, exist_ok=True)
    bg = "Background: perfectly flat solid magenta (#FF00FF) everywhere outside the objects."
    bg_wall = "Background: perfectly flat solid green (#00FF00) everywhere outside the elements."
    (folder / "furniture.prompt.txt").write_text(
        "A sprite sheet of NINE separate office furniture objects for an isometric (quarter-view) office building game, arranged in a clean 3x3 grid with very generous empty space around every object so no two objects touch. "
        f"{t['style']}\n\n{ISO}\n\nObjects, in reading order (left to right, top to bottom):\n{numbered(t['furniture'])}\n\n{bg}\n", encoding="utf-8")
    (folder / "props.prompt.txt").write_text(
        "A sprite sheet of NINE separate interior props for an isometric (quarter-view) office building game, arranged in a clean 3x3 grid with very generous empty space around every object so no two objects touch. "
        f"{t['style']}\n\n{ISO}\n\nObjects, in reading order (left to right, top to bottom):\n{numbered(t['props'])}\n\n{bg}\n", encoding="utf-8")
    (folder / "chairs.prompt.txt").write_text(
        "A sprite sheet of FOUR separate office chairs for an isometric (quarter-view) office building game, arranged in a clean 2x2 grid with very generous empty space around each chair so nothing touches. "
        f"{t['style']}\n\n{ISO}\n\nChairs, in reading order (top-left, top-right, bottom-left, bottom-right):\n{numbered(t['chairs'])}\n\n{bg}\n", encoding="utf-8")
    (folder / "wall.prompt.txt").write_text(
        "A sprite sheet of TWELVE separate flat wall elements for an office building game, drawn perfectly FRONT-ON (orthographic, viewed straight from the front, no perspective, no isometric angle, rectangular), "
        f"arranged in a clean 4 columns x 3 rows grid with generous empty space around each element so nothing touches. {t['wall_style']}\n\n"
        f"Elements, in reading order (left to right, top to bottom):\n{numbered(t['wall'])}\n\nNo text, no letters, no logos anywhere. {bg_wall}\n", encoding="utf-8")
    (folder / "textures.prompt.txt").write_text(
        "SIX separate square seamless tileable surface textures for a game, each one a perfectly flat top-down orthographic swatch filling its own square, arranged in a 3 columns x 2 rows grid separated by thin pure black gutters. "
        f"Every swatch is evenly lit with no vignette, no perspective, no objects, no shadows, no text, and its pattern must tile seamlessly when repeated. {t['tex_style']}\n\n{numbered(t['textures'])}\n", encoding="utf-8")
print("ok")
