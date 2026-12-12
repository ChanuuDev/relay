"""Write the motion requests: one shared request for every avatar, one per pet species."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from paths import pop_work_dir_arg, resolve_work_dir

SCRIPT_DIR = Path(__file__).resolve().parent
_CLI_WORK_DIR, _ = pop_work_dir_arg(sys.argv[1:])
WORK_DIR = resolve_work_dir("cast", _CLI_WORK_DIR, __file__)
FRONT = "45-degree three-quarter-front view facing camera-right"
BACK = "45-degree three-quarter-back view facing camera-right and away from the viewer"

AVATAR = {
    "down45_idle": {"frames": 4, "fps": 4, "loop": True, "action": f"standing idle in a {FRONT}, relaxed arms at the sides, subtle breathing: the chest and shoulders rise one pixel and settle, one blink"},
    "up45_idle": {"frames": 4, "fps": 4, "loop": True, "action": f"standing idle in a {BACK} (back of the head and the back of the outfit visible, face hidden), relaxed arms at the sides, subtle breathing: shoulders rise one pixel and settle"},
    "down45_walk": {"frames": 6, "fps": 10, "loop": True, "action": f"walking cycle in a {FRONT}: legs alternate stride, arms swing opposite to the legs, slight head bob, hair swings a little; contact, passing, contact, passing poses evenly spaced"},
    "up45_walk": {"frames": 6, "fps": 10, "loop": True, "action": f"walking cycle in a {BACK} (back of the head visible, face hidden): legs alternate stride, arms swing opposite to the legs, slight head bob, hair swings a little"},
    "up45_sit": {"frames": 4, "fps": 8, "loop": False, "action": f"sitting down onto an invisible office chair in a {BACK}: frame 1 standing, frame 2 knees bending and hips lowering, frame 3 almost seated, frame 4 fully seated with thighs horizontal, knees bent 90 degrees, forearms reaching forward as if onto a desk. Do not draw the chair or the desk"},
    "up45_type": {"frames": 4, "fps": 6, "loop": True, "action": f"seated on an invisible office chair in a {BACK}, thighs horizontal, knees bent 90 degrees, both forearms forward typing on an invisible keyboard: hands alternate up and down by one or two pixels, head nods slightly. Do not draw the chair, desk or keyboard"},
    "up45_seat": {"frames": 4, "fps": 3, "loop": True, "action": f"seated on an invisible office chair in a {BACK}, thighs horizontal, knees bent 90 degrees, hands resting on the lap, relaxed, subtle breathing: shoulders rise one pixel and settle. Do not draw the chair or the desk"},
    "down45_grab": {"frames": 6, "fps": 10, "loop": True, "action": f"lifted off the ground and dangling in mid-air, held up by the back of the collar as if pinched by an invisible giant hand from above (do not draw the hand): the collar is pulled up behind the neck, shoulders hunched up to the ears, both legs kicking and both arms flailing in a panicked comic struggle, feet well off the ground, {FRONT}. Each frame a different flail pose so the loop reads as wriggling"},
    "down45_lounge": {"frames": 4, "fps": 3, "loop": True, "action": f"sitting relaxed on an invisible low sofa seat (do not draw any furniture): a seated pose seen in {FRONT}, bottom resting at knee height, thighs pointing forward toward the camera, knees bent, lower legs hanging straight down so both shoes rest flat on the ground, both hands resting on the knees, back upright and slightly leaning back, calm content face. The four frames are a slow idle loop: tiny breathing rise and fall of the shoulders, and one frame with the eyes closed for a blink"},
}

# per species: how it moves, how it cries, how it sleeps and how it greets a person
PETS = {
    "p01-rabbit": dict(walk="hopping forward: both hind legs push off together, the body stretches in the air, the front paws land first, the hind legs follow, ears bounce", cry="nose twitching and ears flicking, mouth opening in a small squeak, one front paw thumping", sleep="loaf position: lying down with paws tucked under the body and ears folded flat along the back, eyes closed", greet="sitting up on its hind legs looking up and to the right at a person with a happy face, front paws raised, nose twitching, ears perked"),
    "p02-squirrel": dict(walk="scampering forward in quick little bounds, the bushy tail flowing and bobbing behind", cry="sitting up on its hind legs chattering: mouth opening and closing, the bushy tail flicking up and down", sleep="curled up in a ball with the bushy tail wrapped over the body like a blanket, eyes closed", greet="sitting up on its hind legs looking up and to the right at a person, holding a tiny acorn in its front paws, tail swishing happily"),
    "p03-cat": dict(walk="trotting walk cycle with diagonal leg pairs, tail held up with a gentle curve at the tip", cry="meowing: head lifted, mouth opening wide and closing, tail swishing", sleep="curled up in a round ball on the floor with the tail wrapped around the body, eyes closed", greet="rubbing its cheek and side affectionately toward the right as if against a person's leg, eyes half closed and content, tail raised high and quivering"),
    "p04-ferret": dict(walk="slinky bounding walk: the long body arches and stretches like an inchworm, legs moving in quick pairs", cry="head raised, mouth opening in a little squeak, the long body wiggling", sleep="curled up into a tight donut shape on the floor with the tail around the body, eyes closed", greet="standing up on its hind legs with the long body stretched upright, looking up and to the right at a person, front paws dangling, happy face"),
    "p05-panda": dict(walk="slow clumsy waddle on all four legs, the round body rocking side to side", cry="sitting on its bottom with the head raised, mouth opening in a little bleat, paws waving", sleep="lying on its tummy sprawled flat on the floor, chin on the front paws, eyes closed", greet="sitting on its bottom like a plush toy, both front paws raised up toward a person on the right, happy face, rocking slightly"),
    "p06-dog": dict(walk="happy trotting walk cycle with diagonal leg pairs, the curled tail bouncing", cry="barking: front legs braced, head thrust forward and up, mouth opening wide and closing, ears perked", sleep="curled up in a ball on the floor with the nose tucked under the curled tail, eyes closed", greet="sitting in front of a person on the right, looking up with a big open-mouthed happy face and the tongue out, the curled tail wagging fast side to side"),
    "p07-turtle": dict(walk="slow crawl: the stubby legs step one at a time, the head stretched forward, the shell rocking slightly", cry="the neck stretching up out of the shell, mouth opening in a big slow yawn, then closing", sleep="the head and legs pulled into the shell, only the shell visible resting on the floor, perfectly still except a tiny breathing rise", greet="the neck stretched up high and the head tilted toward a person on the right, a slow happy blink, one front foot lifted"),
}


def pet_request(spec):
    return {
        "down45_idle": {"frames": 4, "fps": 4, "loop": True, "action": f"standing idle on all four legs in a {FRONT}, breathing gently, the tail swaying a little, one blink"},
        "up45_idle": {"frames": 4, "fps": 4, "loop": True, "action": f"standing idle on all four legs in a {BACK} (the back and the tail visible, the face hidden), breathing gently, the tail swaying a little"},
        "down45_walk": {"frames": 6, "fps": 10, "loop": True, "action": f"moving in a {FRONT}: {spec['walk']}. A seamless loop with evenly spaced poses"},
        "up45_walk": {"frames": 6, "fps": 10, "loop": True, "action": f"moving in a {BACK} (the back and the tail visible, the face hidden): {spec['walk']}. A seamless loop with evenly spaced poses"},
        "down45_cry": {"frames": 4, "fps": 6, "loop": True, "action": f"calling out in a {FRONT}: {spec['cry']}"},
        "down45_jump": {"frames": 6, "fps": 10, "loop": True, "action": f"a happy hop straight up in place in a {FRONT}: frame 1 crouching low, frame 2 springing up with the legs extended, frame 3 legs tucked in the air at the top, frame 4 stretching the legs down to land, frame 5 landing squashed, frame 6 settling back to standing"},
        "down45_sleep": {"frames": 4, "fps": 2, "loop": True, "action": f"asleep on the floor in a {FRONT}: {spec['sleep']}; a slow breathing loop where the body rises and falls by one pixel"},
        "down45_interact": {"frames": 4, "fps": 6, "loop": True, "action": f"greeting a person in a {FRONT}: {spec['greet']}. Do not draw the person"},
    }


def main():
    (SCRIPT_DIR / "avatar-request.json").write_bytes(json.dumps({"states": AVATAR}, ensure_ascii=False, indent=2).encode("utf-8"))
    for key, spec in PETS.items():
        pet_dir = WORK_DIR / "pets" / key
        pet_dir.mkdir(parents=True, exist_ok=True)
        (pet_dir / "request.json").write_bytes(json.dumps({"states": pet_request(spec)}, ensure_ascii=False, indent=2).encode("utf-8"))
    print("ok")


if __name__ == "__main__":
    main()
