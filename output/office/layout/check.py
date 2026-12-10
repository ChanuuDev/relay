"""Sanity checks for layout.json: ids exist, coords in image, every seat reachable from the hall."""
import json
import math
from collections import defaultdict, deque
from pathlib import Path

data = json.loads((Path(__file__).resolve().parent / "layout.json").read_text(encoding="utf-8"))
W, H = data["image"]["width"], data["image"]["height"]
nodes = data["nodes"]


def inside(p, what):
    assert len(p) == 2 and all(isinstance(v, int) for v in p), f"{what}: not an int pair {p}"
    assert 0 <= p[0] < W and 0 <= p[1] < H, f"{what}: {p} outside {W}x{H}"


for k, p in nodes.items():
    inside(p, f"node {k}")
adj = defaultdict(set)
for a, b in data["edges"]:
    assert a in nodes, f"edge references missing node {a}"
    assert b in nodes, f"edge references missing node {b}"
    assert a != b, f"self edge {a}"
    adj[a].add(b)
    adj[b].add(a)

hall = data["hall"]
inside(hall["center"], "hall.center")
for i, p in enumerate(hall["spawn"]):
    inside(p, f"spawn[{i}]")
for i, p in enumerate(hall["wander"]):
    inside(p, f"wander[{i}]")

start = min(nodes, key=lambda k: math.dist(nodes[k], hall["center"]))
seen = {start}
q = deque([start])
while q:
    n = q.popleft()
    for m in adj[n]:
        if m not in seen:
            seen.add(m)
            q.append(m)

ids = set()
total = 0
for zname, z in data["zones"].items():
    assert z["door"] in nodes, f"{zname}: door {z['door']} missing"
    assert z["door"] in seen, f"{zname}: door {z['door']} unreachable"
    for s in z["seats"]:
        assert s["id"] not in ids, f"duplicate seat id {s['id']}"
        ids.add(s["id"])
        inside(s["chair"], f"seat {s['id']}.chair")
        assert s["approach"] in nodes, f"seat {s['id']}: approach {s['approach']} missing"
        assert s["approach"] in seen, f"seat {s['id']}: approach {s['approach']} unreachable from {start}"
        total += 1
    print(f"{zname:8s} seats={len(z['seats'])}")

unreached = sorted(set(nodes) - seen)
assert not unreached, f"nodes not connected to the hall: {unreached}"
print(f"OK: {len(nodes)} nodes, {len(data['edges'])} edges, {total} seats, start={start}")
