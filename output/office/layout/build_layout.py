"""Source of truth for layout.json. Edit coordinates here, run to regenerate."""
import json
from pathlib import Path

OUT = Path(r"C:\workspace\agent-session-chain\output\office\layout\layout.json")

# ---------------------------------------------------------------- nodes
N = {}
E = []


def node(name, x, y):
    assert name not in N, name
    N[name] = [int(x), int(y)]


def path(*names):
    for a, b in zip(names, names[1:]):
        E.append([a, b])


# ---- hall
HALL_CENTER = [818, 567]
node("hall-c", 818, 567)
node("hall-n", 818, 470)
node("hall-nw", 730, 478)
node("hall-ne", 905, 478)
node("hall-w", 672, 520)
node("hall-e", 975, 540)
node("hall-s", 818, 604)
node("hall-sw", 735, 590)
node("hall-se", 900, 590)
path("hall-c", "hall-n")
path("hall-c", "hall-w")
path("hall-c", "hall-e")
path("hall-c", "hall-s")
path("hall-n", "hall-nw", "hall-w", "hall-sw", "hall-s", "hall-se", "hall-e", "hall-ne", "hall-n")

# ---- WORKING
node("w-door", 818, 420)
node("w-in", 818, 342)
node("w-c", 815, 295)
node("w-cn", 830, 245)
node("w-hn", 790, 226)
node("w-ap-I", 758, 219)
node("w-fh", 705, 205)
node("w-up1", 692, 180)
node("w-ap-E", 648, 169)
node("w-u3", 628, 157)
node("w-u2", 604, 162)
node("w-u1", 588, 176)
node("w-ap-D", 562, 181)
node("w-a1", 505, 188)
node("w-a2", 484, 222)
node("w-ap-A", 468, 214)
node("w-a3", 482, 268)
node("w-ap-C", 495, 288)
node("w-a4", 465, 314)
node("w-ap-B", 413, 298)
node("w-g1", 525, 340)
node("w-ap-G", 549, 357)
node("w-h1", 755, 309)
node("w-ap-H", 698, 299)
node("w-ce", 880, 262)
node("w-ap-J", 905, 236)
node("w-r1", 905, 312)
node("w-m1", 972, 318)
node("w-ap-K", 985, 292)
node("w-r2", 1048, 285)
node("w-r3", 1058, 245)
node("w-ap-L", 1062, 222)
node("w-m2", 977, 352)
node("w-ap-M", 995, 372)

path("hall-n", "w-door", "w-in", "w-c", "w-cn", "w-hn", "w-ap-I", "w-fh", "w-up1", "w-ap-E", "w-u3", "w-u2", "w-u1", "w-ap-D", "w-a1", "w-a2", "w-a3", "w-a4", "w-g1", "w-ap-G")
path("w-a2", "w-ap-A")
path("w-a3", "w-ap-C")
path("w-a4", "w-ap-B")
path("w-c", "w-h1", "w-ap-H")
path("w-cn", "w-ce", "w-ap-J")
path("w-c", "w-r1", "w-m1", "w-ap-K", "w-r2", "w-r3", "w-ap-L")
path("w-m1", "w-m2", "w-ap-M")

# ---- BLOCKED
node("b-out", 632, 494)
node("b-door", 560, 536)
node("b-vest", 528, 558)
node("b-thr", 486, 547)
node("b-1", 466, 522)
node("b-2", 448, 492)
node("b-3", 418, 473)
node("b-3b", 378, 470)
node("b-4", 340, 469)
node("b-5", 318, 520)
node("b-ap-B5", 328, 553)
node("b-u3", 325, 450)
node("b-u2", 302, 434)
node("b-u1", 268, 421)
node("b-c0", 240, 424)
node("b-c1", 216, 438)
node("b-ap-B1", 200, 474)
node("b-c2", 200, 496)
node("b-ap-B4", 210, 514)
node("b-c3", 188, 530)
node("b-s2", 178, 565)
node("b-ap-B6", 180, 588)
node("b-s1", 150, 591)
node("b-ap-B3", 110, 565)
path("hall-w", "b-out", "b-door", "b-vest", "b-thr", "b-1", "b-2", "b-3", "b-3b", "b-4", "b-5", "b-ap-B5")
path("b-4", "b-u3", "b-u2", "b-u1", "b-c0", "b-c1", "b-ap-B1", "b-c2", "b-c3", "b-s2", "b-ap-B6", "b-s1", "b-ap-B3")
path("b-c2", "b-ap-B4")

# ---- HANDOFF
node("o-out", 1015, 532)
node("o-door", 1082, 565)
node("o-vest", 1118, 590)
node("o-thr", 1160, 576)
node("o-1", 1192, 556)
node("o-2", 1240, 535)
node("o-3", 1320, 530)
node("o-ap-H1", 1342, 546)
path("hall-e", "o-out", "o-door", "o-vest", "o-thr", "o-1", "o-2", "o-3", "o-ap-H1")
# o-H2 / o-H3 dropped: their chairs sit on the front strip that is closed off by the
# box stack (left), the plant (right) and desks with only ~4 px gaps -> no clean path.

# ---- DONE
node("d-door", 818, 692)
node("d-in", 818, 718)
node("d-t1", 770, 728)
node("d-t2", 745, 733)
node("d-t3", 724, 735)   # narrow band between plant pot and D2 pc tower (~7 px gap)
node("d-t4", 700, 748)
node("d-w1", 662, 785)
node("d-w2", 672, 820)
node("d-ap-D2", 690, 840)
node("d-p1", 683, 857)
node("d-p2", 662, 884)   # d-p1 -> d-p2 passes a ~6 px gap between D1 leg and D3 corner
node("d-ap-D3", 668, 914)
node("d-b1", 640, 900)
node("d-b2", 615, 898)
node("d-ap-D1", 612, 882)
node("d-g1", 797, 770)
node("d-g2", 796, 842)
node("d-ap-D4", 804, 858)
node("d-e1", 880, 748)
node("d-e2", 925, 768)
node("d-e3", 930, 800)
node("d-ap-D5", 938, 826)
path("hall-s", "d-door", "d-in", "d-t1", "d-t2", "d-t3", "d-t4", "d-w1", "d-w2", "d-ap-D2", "d-p1", "d-p2", "d-ap-D3")
path("d-p2", "d-b1", "d-b2", "d-ap-D1")
path("d-in", "d-g1", "d-g2", "d-ap-D4")
path("d-in", "d-e1", "d-e2", "d-e3", "d-ap-D5")
# D6 (chair boxed in behind the printer counter) and D7 (only ~4 px gaps around the
# big plant pot) are left out.

# ---------------------------------------------------------------- seats
SEATS = {
    "working": [
        ("w-I", 778, 191, "w-ap-I"),
        ("w-H", 702, 271, "w-ap-H"),
        ("w-J", 930, 212, "w-ap-J"),
        ("w-K", 1002, 262, "w-ap-K"),
        ("w-M", 1024, 359, "w-ap-M"),
        ("w-L", 1084, 193, "w-ap-L"),
        ("w-E", 660, 145, "w-ap-E"),
        ("w-D", 580, 150, "w-ap-D"),
        ("w-A", 459, 191, "w-ap-A"),
        ("w-C", 513, 261, "w-ap-C"),
        ("w-G", 569, 334, "w-ap-G"),
        ("w-B", 393, 274, "w-ap-B"),
    ],
    "blocked": [
        ("b-B5", 352, 534, "b-ap-B5"),
        ("b-B1", 179, 447, "b-ap-B1"),
        ("b-B4", 240, 486, "b-ap-B4"),
        ("b-B6", 213, 580, "b-ap-B6"),
        ("b-B3", 95, 521, "b-ap-B3"),
    ],
    "handoff": [
        ("o-H1", 1374, 545, "o-ap-H1"),
    ],
    "done": [
        ("d-D4", 828, 837, "d-ap-D4"),
        ("d-D2", 707, 809, "d-ap-D2"),
        ("d-D5", 973, 818, "d-ap-D5"),
        ("d-D3", 705, 906, "d-ap-D3"),
        ("d-D1", 594, 862, "d-ap-D1"),
    ],
}
DOORS = {"working": "w-door", "blocked": "b-door", "handoff": "o-door", "done": "d-door"}

SPAWN = [[760, 545], [876, 545], [745, 575], [892, 575], [782, 598], [855, 598], [818, 525], [818, 600]]
WANDER = [[700, 470], [935, 470], [680, 545], [960, 560], [700, 590], [935, 590], [818, 455], [650, 505]]


def build():
    zones = {}
    for z, seats in SEATS.items():
        zones[z] = {
            "seats": [{"id": s, "chair": [x, y], "approach": a} for s, x, y, a in seats],
            "door": DOORS[z],
        }
    data = {
        "image": {"width": 1676, "height": 938},
        "zones": zones,
        "hall": {"center": HALL_CENTER, "spawn": SPAWN, "wander": WANDER},
        "nodes": N,
        "edges": E,
    }
    OUT.write_text(json.dumps(data, indent=2), encoding="utf-8")
    print("wrote", OUT, len(N), "nodes", len(E), "edges")


if __name__ == "__main__":
    build()
