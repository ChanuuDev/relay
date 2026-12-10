from pathlib import Path

p = Path(__file__).resolve().parents[2] / "tests" / "office.test.ts"
s = p.read_bytes().decode("utf-8")
start = s.index('  test("a finished session that ended goes home')
end = s.index('  test("a status change hurries the agent')
new = '''  test("a finished session that ended waits in the lobby for ten minutes, then walks out; ones gone longer never come in", () => {
    let now = Date.parse("2026-11-02T12:00:00.000Z");
    const sim = new OfficeSim(layout, { sitSeconds: 0.5, random: seeded(8), clock: () => now });
    const a = session("a", "working");
    const longAgo = new Date(now - LINGER_MS - 1000).toISOString();
    sim.sync([a, session("gone", "done", { endedAt: longAgo })]);
    expect(sim.agent("gone")).toBeUndefined();
    expect(sim.counts().home).toEqual({ shown: 0, total: 1 });
    // 작업을 마치고 세션이 끝나면 먼저 로비(완료 구역)로 서둘러 간다.
    sim.sync([{ ...a, status: "done", endedAt: new Date(now).toISOString() }]);
    const agent = sim.agent("a")!;
    expect(agent).toMatchObject({ zone: "done", leaving: false, hurry: true, homeAt: now + LINGER_MS });
    run(sim, 0.6 + 600 / (WALK_SPEED * HURRY));
    expect(agent.mode).toBe("sitdown");
    run(sim, 1);
    expect(agent.leaving).toBe(false);
    // 10분이 지나면 스스로 일어나 나가서 사라진다(출구가 없는 배치는 홀 가운데로).
    now += LINGER_MS;
    run(sim, 0.05);
    expect(agent).toMatchObject({ leaving: "home", spot: null });
    expect(sim.counts().home.total).toBe(2);
    run(sim, 0.6 + 400 / WALK_SPEED);
    expect(agent.mode).toBe("vanish");
    expect(agent.node).toBe(HALL_CENTER);
    run(sim, HOME_SECONDS + 0.1);
    expect(sim.agent("a")).toBeUndefined();
  });

  test("grabbing lifts the agent off its seat; dropped in place it lands and hurries back to its own seat", () => {
    const sim = new OfficeSim(layout, { sitSeconds: 0.5, random: seeded(10) });
    sim.sync([session("a", "working")]);
    expect(sim.grab("a")).toBe(true);
    const agent = sim.agent("a")!;
    expect(agent.mode).toBe("held");
    run(sim, 0.3);
    expect(agent.lift).toBe(1);
    sim.hold("a", 150, 150);
    expect(agent).toMatchObject({ x: 150, y: 150, loose: true, flip: true });
    sim.drop("a");
    expect(agent.mode).toBe("land");
    run(sim, 0.3);
    expect(agent).toMatchObject({ mode: "walk", hurry: true, lift: 0 });
    run(sim, 600 / (WALK_SPEED * HURRY));
    expect(agent).toMatchObject({ mode: "sitdown", spot: seatNode("w1"), hurry: false });
    expect([agent.x, agent.y]).toEqual([200, 40]);
  });

  test("a status change while held waits for the drop, then walks from the drop point to the new zone", () => {
    const sim = new OfficeSim(layout, { sitSeconds: 0.5, random: seeded(11) });
    const a = session("a", "working");
    sim.sync([a]);
    sim.grab("a");
    sim.hold("a", 60, 150);
    sim.sync([{ ...a, status: "blocked" }]);
    const agent = sim.agent("a")!;
    expect(agent).toMatchObject({ mode: "held", zone: "blocked", spot: seatNode("b1") });
    sim.drop("a");
    run(sim, 0.3 + 200 / (WALK_SPEED * HURRY));
    expect(agent).toMatchObject({ zone: "blocked" });
    expect(["sitdown", "seated"]).toContain(agent.mode);
    expect(sim.grab("missing")).toBe(false);
  });

  test("a drop point maps to the zone whose floor polygon holds it", () => {
    const withAreas: OfficeLayout = { ...layout, areas: { working: [[150, 0], [250, 0], [250, 90], [150, 90]], hall: [[150, 100], [250, 100], [250, 200], [150, 200]] } };
    expect(zoneAt(withAreas, 200, 40)).toBe("working");
    expect(zoneAt(withAreas, 200, 150)).toBe("hall");
    expect(zoneAt(withAreas, 10, 10)).toBeNull();
    expect(inside([[0, 0], [10, 0], [0, 10]], 2, 2)).toBe(true);
    expect(inside([[0, 0], [10, 0], [0, 10]], 8, 8)).toBe(false);
  });

'''
s = s[:start] + new + s[end:]
s = s.replace('import { HALL_CENTER, seatNode, WalkGraph, type OfficeLayout } from "../src/web/lib/office/layout";',
              'import { HALL_CENTER, inside, seatNode, WalkGraph, zoneAt, type OfficeLayout } from "../src/web/lib/office/layout";')
s = s.replace('import { HOME_SECONDS, HURRY, OfficeSim, WALK_SPEED, type OfficeSession } from "../src/web/lib/office/sim";',
              'import { HOME_SECONDS, HURRY, LINGER_MS, OfficeSim, WALK_SPEED, type OfficeSession } from "../src/web/lib/office/sim";')
p.write_bytes(s.encode("utf-8"))
print("ok")
