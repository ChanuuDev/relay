"""Write src/web/lib/office/office-data.ts from layout.json, sprites.json and the badge sheet."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT.parents[1] / "src" / "web" / "lib" / "office" / "office-data.ts"

# the floor point under a chair sits this far below the cushion centre (bg px)
SEAT_DROP = 7
# hip of the seated frames relative to the feet anchor (sprite px); placed on the cushion centre
SEATED_HIP = (-9, -10)
BADGES = {"working": [1, 1, 16, 15], "blocked": [18, 1, 15, 15], "handoff": [34, 1, 15, 15], "done": [50, 1, 15, 15], "ended": [66, 1, 17, 15]}
VERSION = 3
# idle loops: breathe a few times, blink once (frame 2 has the eyes shut)
SEQUENCES = {body: {"front_idle": [0, 1, 0, 1, 0, 1, 3, 2, 3, 1, 0, 1]} for body in (0, 1)}


def main():
    layout = json.loads((ROOT / "layout" / "layout.json").read_text(encoding="utf-8"))
    sprites = json.loads((ROOT / "sprites.json").read_text(encoding="utf-8"))
    for zone in layout["zones"].values():
        for seat in zone["seats"]:
            x, y = seat["chair"]
            seat["chair"] = [x, y + SEAT_DROP]
    # hand-placed extras: standing spots where a chair is boxed in by furniture
    extra = json.loads((ROOT / "layout-extra.json").read_text(encoding="utf-8"))
    for name, zone in extra["zones"].items():
        layout["zones"][name]["seats"].extend(zone["seats"])
    # the DONE room became a clock-out lobby: drop its desk paths, keep the doorway, add the lobby spots and exit
    for name, zone in extra.get("replace", {}).items():
        layout["zones"][name]["seats"] = zone["seats"]
    prefix, keep = extra.get("dropPrefix"), set(extra.get("keepNodes", []))
    if prefix:
        gone = {k for k in layout["nodes"] if k.startswith(prefix) and k not in keep}
        layout["nodes"] = {k: v for k, v in layout["nodes"].items() if k not in gone}
        layout["edges"] = [e for e in layout["edges"] if not (set(e) & gone)]
    layout["nodes"].update(extra["nodes"])
    layout["edges"].extend(extra["edges"])
    layout["exit"] = extra.get("exit")
    layout["areas"] = extra.get("areas", {})
    for anims in sprites["bodies"]:
        feet = anims["sit"]["anchor"]
        seated = [feet[0] + SEATED_HIP[0], feet[1] + SEATED_HIP[1] + SEAT_DROP]
        for name in ("type", "seat"):
            anims[name]["anchor"] = seated
        frames = len(anims["sit"]["frames"])
        anims["sit"]["anchors"] = [
            [round(feet[0] + (seated[0] - feet[0]) * i / (frames - 1)), round(feet[1] + (seated[1] - feet[1]) * i / (frames - 1))]
            for i in range(frames)
        ]
    for body, anims in enumerate(sprites["bodies"]):
        for name, sequence in SEQUENCES.get(body, {}).items():
            anims[name]["sequence"] = sequence
    sit = sprites["bodies"][0]["sit"]
    sit_seconds = len(sit["frames"]) / sit["fps"]
    clean = {k: layout[k] for k in ("image", "zones", "hall", "nodes", "edges", "exit", "areas")}
    text = f"""// 사무실 배경의 좌석·길 좌표와 캐릭터 아틀라스 칸 정보. 그림을 만들 때 저장소 밖 작업 폴더(output/office)의 build_data.py로 생성했다.
// 좌표는 배경 그림 픽셀이며 손으로 고쳐도 된다. 그림을 바꾸면 아래 ?v= 판 번호를 올린다.
import type {{ OfficeLayout }} from "./layout";
import type {{ BadgeSheet, SpriteSheet }} from "./render";

export const BACKGROUND_URL = "/office/background.webp?v={VERSION}";
export const WORKER_URL = "/office/worker.png?v={VERSION}";
export const BADGE_URL = "/office/badges.png?v={VERSION}";
/** 의자에 앉는 애니메이션 길이(초) */
export const SIT_SECONDS = {sit_seconds};

export const LAYOUT: OfficeLayout = {json.dumps(clean, ensure_ascii=False)};

export const SPRITES: SpriteSheet = {json.dumps({k: sprites[k] for k in ("scale", "bodies", "palette", "bases")}, ensure_ascii=False)};

export const BADGES: BadgeSheet = {json.dumps({"scale": 1, "icons": BADGES})};
"""
    OUT.write_bytes(text.encode("utf-8"))
    print("wrote", OUT, "seats", {k: len(v["seats"]) for k, v in layout["zones"].items()})


if __name__ == "__main__":
    main()
