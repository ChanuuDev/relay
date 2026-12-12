"""Roster of the new office avatars and pets, and the prompts their base stills are drawn from.

Avatars keep the worker atlas's recolour keys: hair in vivid purple, the main recolourable garment in
bright cyan (the "shirt" region), the second one in dark navy (the "pants" region). Everything else is
drawn in fixed colours that stay as drawn.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from paths import pop_work_dir_arg, resolve_work_dir

_CLI_WORK_DIR, _ = pop_work_dir_arg(sys.argv[1:])
HERE = resolve_work_dir("cast", _CLI_WORK_DIR, __file__)

AVATARS = {
    "a01-maid": dict(
        who="young woman",
        outfit="a classic maid uniform: a knee-length DARK NAVY dress with short puffed sleeves, a white frilly apron over the front of the dress, a white frilly headband, a small BRIGHT CYAN ribbon bow at the collar, white knee socks and black shoes",
        hair="long TWIN TAILS tied high on both sides of the head with straight bangs, the two tails hanging down past the shoulders",
    ),
    "a02-kinder": dict(
        who="little kindergarten child, a bit shorter than an adult with the same big chibi head",
        outfit="a kindergarten uniform: a loose BRIGHT CYAN smock with a round white collar, DARK NAVY shorts, a small lemon-yellow shoulder bag on a strap across the body, white socks and black shoes",
        hair="two round BUNS (odango) on top of the head, one on each side, with short straight bangs",
    ),
    "a03-tracksuit": dict(
        who="young man",
        outfit="a sporty TRACKSUIT: a zip-up track jacket and matching track pants, both in BRIGHT CYAN with two white stripes down the sleeves and down the outer legs, white sneakers",
        hair="a short tidy two-block haircut with a side-swept fringe",
    ),
    "a04-suit": dict(
        who="office worker man",
        outfit="a business suit: a DARK NAVY suit jacket and matching DARK NAVY trousers, a white dress shirt, a dark maroon necktie, black leather shoes",
        hair="short neat side-parted hair",
    ),
    "a05-officewear": dict(
        who="office worker woman",
        outfit="office wear: a white blouse, a BRIGHT CYAN cardigan worn open over it, a DARK NAVY pencil skirt to the knees, black low-heeled shoes",
        hair="LONG straight hair falling down the back to the middle of the back, with side-swept bangs",
    ),
    "a06-hoodie": dict(
        who="young woman",
        outfit="a comfy oversized BRIGHT CYAN hoodie with a front pocket and white drawstrings, DARK NAVY leggings, white sneakers",
        hair="a high PONYTAIL tied at the back of the head and swinging down to the shoulders, with bangs",
    ),
    "a07-knit": dict(
        who="young man",
        outfit="a chunky knit BRIGHT CYAN sweater, DARK NAVY jeans, white sneakers",
        hair="fluffy CURLY hair, a voluminous rounded mop of tight curls",
    ),
    "a08-dress": dict(
        who="young woman",
        outfit="a short-sleeve knee-length BRIGHT CYAN one-piece dress with a white collar and a thin DARK NAVY belt, black flat shoes",
        hair="hair pulled up into one big round BUN on top of the head (a top knot), with a few loose strands framing the face",
    ),
    "a09-labcoat": dict(
        who="young man researcher",
        outfit="a long white lab coat worn open over a BRIGHT CYAN shirt, DARK NAVY trousers, black shoes, small round black glasses",
        hair="shoulder-length LONG hair loosely tied at the nape of the neck",
    ),
    "a10-sailor": dict(
        who="student girl",
        outfit="a sailor-style school uniform: a white top with a big DARK NAVY sailor collar edged with white stripes, a BRIGHT CYAN neckerchief bow, a pleated DARK NAVY skirt, white socks and black loafers",
        hair="long wavy CURLY hair falling past the shoulders, with soft bangs",
    ),
}

PETS = {
    "p01-rabbit": dict(animal="rabbit", design="a fluffy white rabbit with long upright ears with pink insides, a round cotton tail and a small pink nose", grid="16 pixels wide by 18 pixels tall"),
    "p02-squirrel": dict(animal="squirrel", design="a red-brown squirrel with a cream belly and a big bushy tail curled up behind its back", grid="16 pixels wide by 16 pixels tall"),
    "p03-cat": dict(animal="cat", design="an orange tabby cat with darker orange stripes, a white chest and white paws, its tail held up", grid="18 pixels wide by 16 pixels tall"),
    "p04-ferret": dict(animal="ferret", design="a long slim ferret with cream-white fur, a dark brown bandit mask around the eyes, dark brown legs and a dark brown tail", grid="22 pixels wide by 11 pixels tall"),
    "p05-panda": dict(animal="panda", design="a chubby baby giant panda: a white body, black round ears, black eye patches, black legs and a black band over the shoulders", grid="20 pixels wide by 18 pixels tall"),
    "p06-dog": dict(animal="dog", design="a Shiba Inu dog with tan-orange fur, a cream face, cream chest and cream belly, pointed upright ears and a tail curled over its back", grid="20 pixels wide by 18 pixels tall"),
    "p07-turtle": dict(animal="tortoise", design="a small tortoise with a domed olive-green shell with a darker hexagon pattern, a yellow-green head and short stubby yellow-green legs", grid="18 pixels wide by 12 pixels tall"),
}

STYLE = ("Clean 1-pixel dark outline, at most 2-3 flat tones per colour, hard square pixel edges, no anti-aliasing, "
         "no gradients, no blur. No text, no logo. Scaled up large and centered with empty space around the whole body.")


def avatar_prompt(spec):
    return (
        "Draw a NEW character in exactly the same pixel-art style, scale, proportions, outline weight and chunky pixel size "
        f"as the attached sprite: a chibi {spec['who']}, full body, standing idle with relaxed arms at the sides.\n\n"
        f"Outfit: {spec['outfit']}.\n"
        f"Hairstyle: {spec['hair']}, all of the hair in the same VIVID PURPLE (pure violet) colour as the attached sprite.\n"
        "Light peach skin, two dark dot eyes and a tiny mouth.\n\n"
        "Colour keys, keep them exact: vivid purple is used ONLY for the hair; bright cyan ONLY for the parts named bright cyan; "
        "dark navy ONLY for the parts named dark navy. No other purple, cyan, teal, blue or navy anywhere.\n\n"
        "The whole character fits a true pixel grid of about 20 pixels wide by 32 pixels tall, every art pixel a big clearly "
        f"visible square block. {STYLE}"
    )


def pet_prompt(spec):
    return (
        f"Draw a small pet {spec['animal']} in exactly the same pixel-art style, outline weight and chunky pixel size as the attached "
        "sprite. The attached person is only a style and pixel-size reference: do not draw the person.\n\n"
        f"The pet: {spec['design']}. Standing calmly on all four legs, cute and friendly, two dark dot eyes.\n\n"
        f"The whole animal fits a true pixel grid of about {spec['grid']}, every art pixel a big clearly visible square block "
        f"of the same size as in the attached sprite. {STYLE}"
    )


if __name__ == "__main__":
    out = []
    for key, spec in AVATARS.items():
        folder = HERE / "avatars" / key
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "base-prompt.txt").write_bytes(avatar_prompt(spec).encode("utf-8"))
        desc = f"chibi {spec['who']} with {spec['hair']} in vivid purple, wearing {spec['outfit']}"
        (folder / "desc.txt").write_bytes(desc.encode("utf-8"))
        out.append(("avatar", key))
    for key, spec in PETS.items():
        folder = HERE / "pets" / key
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "base-prompt.txt").write_bytes(pet_prompt(spec).encode("utf-8"))
        (folder / "desc.txt").write_bytes(f"small pet {spec['animal']}: {spec['design']}".encode("utf-8"))
        out.append(("pet", key))
    json.dump(out, sys.stdout)
