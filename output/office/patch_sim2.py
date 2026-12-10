from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def patch(path, pairs):
    p = ROOT / path
    s = p.read_bytes().decode("utf-8")
    for a, b in pairs:
        assert s.count(a) == 1, (path, a[:80], s.count(a))
        s = s.replace(a, b)
    p.write_bytes(s.encode("utf-8"))


patch("src/web/lib/office/sim.ts", [
    ("""  /** 차지한 자리(좌석 노드 또는 홀 배회 지점). 떠나는 중이면 null. */
  spot: string | null;
  leaving: boolean;""", """  /** 차지한 자리(좌석 노드 또는 홀 배회 지점). 떠나는 중이면 null. */
  spot: string | null;
  /** 떠나는 중: out은 목록에서 빠져 조용히 사라지고, home은 작업을 마치고 세션이 끝나 퇴근한다. */
  leaving: false | "out" | "home";
  /** 작업 상태가 바뀌어 새 구역으로 서둘러 가는 중(빠른 걸음) */
  hurry: boolean;"""),
    ("""export const zoneOf = (status: SessionStatus | null): Zone => status ?? "hall";
""", """export const zoneOf = (status: SessionStatus | null): Zone => status ?? "hall";
/** 작업을 마치고(완료) 세션도 끝났으면 퇴근한 것이다. 사무실에 남지 않는다. */
export const wentHome = (session: Pick<OfficeSession, "status" | "endedAt">) => session.status === "done" && Boolean(session.endedAt);
/** 범례가 세는 묶음: 구역들과 퇴근 */
export type Tally = Zone | "home";
export const TALLIES: readonly Tally[] = [...WORK_ZONES, "hall", "home"];
"""),
    ("""const APPEAR_SECONDS = 0.6;
const VANISH_SECONDS = 0.5;""", """/** 상태가 바뀌어 옮길 때의 걸음 배율 */
export const HURRY = 2.2;
const APPEAR_SECONDS = 0.6;
const VANISH_SECONDS = 0.5;
/** 퇴근할 때 빛기둥 속으로 사라지는 시간 */
export const HOME_SECONDS = 1.1;"""),
    ("""  private totals: Record<Zone, number> = { hall: 0, working: 0, blocked: 0, handoff: 0, done: 0 };""",
     """  private totals: Record<Tally, number> = { hall: 0, working: 0, blocked: 0, handoff: 0, done: 0, home: 0 };"""),
    ("""  /** 구역마다 보이는 인원과 전체 인원 */
  counts(): Record<Zone, { shown: number; total: number }> {
    const shown: Record<Zone, number> = { hall: 0, working: 0, blocked: 0, handoff: 0, done: 0 };
    for (const agent of this.byId.values()) if (!agent.leaving) shown[agent.zone] += 1;
    return Object.fromEntries((Object.keys(shown) as Zone[]).map((zone) => [zone, { shown: shown[zone], total: this.totals[zone] }])) as Record<Zone, { shown: number; total: number }>;
  }""", """  /** 구역마다 보이는 인원과 전체 인원. 퇴근한 세션은 보이지 않고 수만 센다. */
  counts(): Record<Tally, { shown: number; total: number }> {
    const shown: Record<Tally, number> = { hall: 0, working: 0, blocked: 0, handoff: 0, done: 0, home: 0 };
    for (const agent of this.byId.values()) if (!agent.leaving) shown[agent.zone] += 1;
    return Object.fromEntries(TALLIES.map((tally) => [tally, { shown: shown[tally], total: this.totals[tally] }])) as Record<Tally, { shown: number; total: number }>;
  }"""),
    ("""    const totals: Record<Zone, number> = { hall: 0, working: 0, blocked: 0, handoff: 0, done: 0 };
    const chosen = new Map<string, { session: OfficeSession; zone: Zone }>();
    for (const session of sessions) {
      const zone = zoneOf(session.status);""", """    const totals: Record<Tally, number> = { hall: 0, working: 0, blocked: 0, handoff: 0, done: 0, home: 0 };
    const chosen = new Map<string, { session: OfficeSession; zone: Zone }>();
    const home = new Map<string, OfficeSession>();
    for (const session of sessions) {
      if (wentHome(session)) { totals.home += 1; home.set(session.id, session); continue; }
      const zone = zoneOf(session.status);"""),
    ("""    // 자리를 먼저 비운 뒤 새로 고른다. 그래야 구역을 옮기는 세션이 빈자리를 바로 얻는다.
    for (const agent of this.byId.values()) {
      const next = chosen.get(agent.id);
      if (!next) { if (!agent.leaving) this.leave(agent); continue; }
      agent.session = next.session;
      if (agent.zone !== next.zone || agent.leaving) { this.release(agent); agent.zone = next.zone; agent.leaving = false; }
    }
    const first = !this.synced;""", """    const first = !this.synced;
    // 자리를 먼저 비운 뒤 새로 고른다. 그래야 구역을 옮기는 세션이 빈자리를 바로 얻는다.
    for (const agent of this.byId.values()) {
      const next = chosen.get(agent.id);
      if (!next) {
        const finished = home.get(agent.id);
        if (finished) agent.session = finished;
        const kind = finished ? "home" : "out";
        if (agent.leaving !== kind && agent.leaving !== "home") this.leave(agent, kind);
        continue;
      }
      agent.session = next.session;
      if (agent.zone !== next.zone || agent.leaving) {
        // 작업 상태가 바뀌면 새 구역으로 서둘러 간다. 처음 들어오거나 다시 돌아온 세션은 보통 걸음이다.
        agent.hurry = agent.zone !== next.zone && !agent.leaving && !first;
        this.release(agent); agent.zone = next.zone; agent.leaving = false;
      }
    }"""),
    ("""      id: session.id, session, look: lookFor(session.id, this.options.bodies), zone, spot, leaving: false,""",
     """      id: session.id, session, look: lookFor(session.id, this.options.bodies), zone, spot, leaving: false, hurry: false,"""),
    ("""  private leave(agent: Agent) {
    this.release(agent);
    agent.leaving = true;
    this.retarget(agent);
  }""", """  private leave(agent: Agent, kind: "out" | "home") {
    this.release(agent);
    agent.leaving = kind;
    agent.hurry = false;
    this.retarget(agent);
  }"""),
    ("""  private arrive(agent: Agent, instant = false) {
    agent.path = [];""", """  private arrive(agent: Agent, instant = false) {
    agent.path = [];
    agent.hurry = false;"""),
    ("""        case "vanish":
          agent.alpha = Math.max(0, agent.alpha - dt / VANISH_SECONDS);""", """        case "vanish":
          agent.alpha = Math.max(0, agent.alpha - dt / (agent.leaving === "home" ? HOME_SECONDS : VANISH_SECONDS));"""),
    ("""    let budget = WALK_SPEED * dt;""", """    let budget = WALK_SPEED * (agent.hurry ? HURRY : 1) * dt;"""),
])

patch("src/web/lib/office/render.ts", [
    ("""    case "walk": return loop(agent.view === "front" ? "front_walk" : "back_walk");""",
     """    case "walk": return loop(agent.view === "front" ? "front_walk" : "back_walk", agent.hurry ? 1.8 : 1);"""),
])
print("ok")
