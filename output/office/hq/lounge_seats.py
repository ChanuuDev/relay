"""로비 소파·안락의자 앉는 자리를 좌표 JSON에 넣고(야간 본사는 office-data.ts에서 직접) 미리 보기를 만든다.

앉는 자리 chair는 발이 닿는 바닥, 엉덩이는 그보다 13px 위(lounge 칸의 허리 높이)라 방석 앞 가장자리 바로 앞 바닥을 찍는다.
"""
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA = HERE.parents[2] / "src" / "web" / "lib" / "office" / "office-data.ts"

# 사옥마다: 새로 넣을 앉는 자리 [id, chair, approach, flip], 새 노드, 새 간선
PLAN = {
    "birch": {
        "seats": [
            ["l-s1", [242, 640], "l-sf", False],   # 소파 왼쪽 자리
            ["l-s2", [293, 622], "l-sf", False],   # 소파 오른쪽 자리
            ["l-a1", [400, 625], "l-au", True],    # 위 안락의자(탁자 쪽 왼쪽 아래를 봄)
            ["l-a2", [370, 693], "l-al", True],    # 아래 안락의자
        ],
        "nodes": {"l-sf": [255, 660], "l-au": [385, 645], "l-al": [350, 712]},
        "edges": [["l-r", "l-sf"], ["d-in", "l-al"], ["l-al", "l-au"], ["l-sf", "l-al"]],
    },
    "oak": {
        "seats": [
            ["l-a1", [680, 823], "l-w1", False],   # 왼쪽 안락의자
            ["l-s1", [843, 815], "l-sf", True],    # 소파(왼쪽 아래를 봄) 위쪽 자리
            ["l-s2", [883, 832], "l-sf", True],    # 소파 아래쪽 자리
            ["l-a2", [823, 893], "l-fa", True],    # 앞 안락의자
        ],
        "nodes": {"l-b": [968, 900], "l-fa": [800, 928], "l-w1": [700, 868], "l-n": [765, 795], "l-sf": [840, 845]},
        "edges": [["l-e1", "l-b"], ["l-b", "l-fa"], ["l-fa", "l-w1"], ["l-w1", "l-n"], ["l-n", "l-sf"]],
    },
    "night": {
        "seats": [
            ["l-s1", [908, 774], "l-sv", False],   # 소파 왼쪽 자리
            ["l-s2", [942, 763], "l-sv", False],   # 소파 오른쪽 자리
        ],
        "nodes": {"l-sv": [893, 798]},
        "edges": [["l-e2", "l-sv"]],
    },
}


def apply(layout, plan):
    seats = layout["zones"]["done"]["seats"]
    ids = {s["id"] for s in seats}
    for sid, chair, approach, flip in plan["seats"]:
        seat = {"id": sid, "chair": chair, "approach": approach, "lounge": {"flip": True} if flip else {}}
        if sid in ids:
            seats[[s["id"] for s in seats].index(sid)] = seat
        else:
            seats.append(seat)
    # 로비에 들어온 세션이 소파·안락의자부터 앉도록 앉는 자리를 앞에 둔다(자리는 목록 순서대로 채운다).
    layout["zones"]["done"]["seats"] = [s for s in seats if "lounge" in s] + [s for s in seats if "lounge" not in s]
    layout["nodes"].update(plan["nodes"])
    for edge in plan["edges"]:
        if edge not in layout["edges"] and edge[::-1] not in layout["edges"]:
            layout["edges"].append(edge)
    return layout


def main(name):
    plan = PLAN[name]
    if name == "night":
        text = DATA.read_bytes().decode("utf-8")
        m = re.search(r"^export const LAYOUT: OfficeLayout = (.*);$", text, flags=re.M)
        layout = apply(json.loads(m.group(1)), plan)
        (HERE / "night-layout.json").write_bytes(json.dumps(layout, ensure_ascii=False, indent=1).encode("utf-8"))
        if "--export" in sys.argv:
            line = "export const LAYOUT: OfficeLayout = " + json.dumps(layout, ensure_ascii=False) + ";"
            text = text[: m.start()] + line + text[m.end():]
            DATA.write_bytes(text.encode("utf-8"))
            print("exported night LAYOUT")
    else:
        path = HERE / f"{name}-layout.json"
        layout = apply(json.loads(path.read_text(encoding="utf-8")), plan)
        path.write_bytes(json.dumps(layout, ensure_ascii=False, indent=1).encode("utf-8"))
    print(name, "done seats", [s["id"] for s in layout["zones"]["done"]["seats"]])


if __name__ == "__main__":
    main(sys.argv[1])
