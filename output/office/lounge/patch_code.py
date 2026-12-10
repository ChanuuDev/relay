"""앞 보고 앉기(lounge)·의자 가림(cover)을 코드에 넣는다. 바이트로 읽고 써서 줄바꿈을 그대로 둔다."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def patch(rel, pairs):
    p = ROOT / rel
    s = p.read_bytes().decode("utf-8")
    for old, new in pairs:
        assert s.count(old) == 1, (rel, old[:80], s.count(old))
        s = s.replace(old, new)
    p.write_bytes(s.encode("utf-8"))


patch("src/web/lib/office/layout.ts", [(
    '''/** 앉는 자리. stand가 있으면 의자 대신 그 방향을 보고 서서 머문다(인계 방의 서서 나누는 자리). chair는 발이 닿는 바닥이다.
 *  앉으면 등을 보이고 오른쪽 위 책상을 보며, flip이면 왼쪽 위 책상을 본다. */
export interface Seat { id: string; chair: Point; approach: string; flip?: boolean; stand?: { view: "front" | "back"; flip?: boolean } }''',
    '''/** 앉는 자리. stand가 있으면 의자 대신 그 방향을 보고 서서 머문다(인계 방의 서서 나누는 자리). chair는 발이 닿는 바닥이다.
 *  앉으면 등을 보이고 오른쪽 위 책상을 보며, flip이면 왼쪽 위 책상을 본다.
 *  lounge면 소파·안락의자에 앞(오른쪽 아래, flip이면 왼쪽 아래)을 보고 앉으며, chair는 발이 닿는 바닥이다.
 *  cover는 사옥의 의자 가림 그림에서 이 의자(등받이)를 잘라 낸 상자 [x, y, w, h]다. 앉은 사람 앞에 다시 그려 등받이가 등을 가린다. */
export interface Seat {
  id: string; chair: Point; approach: string; flip?: boolean;
  stand?: { view: "front" | "back"; flip?: boolean };
  lounge?: { flip?: boolean };
  cover?: readonly [number, number, number, number];
}'''),
])

patch("src/web/lib/office/sim.ts", [
    ('''    if (agent.spot?.startsWith("seat:")) {
      // 앉으면 등을 보이고 책상을 본다. 모니터가 왼쪽 위에 있는 자리는 좌우를 뒤집는다.
      agent.view = "back"; agent.flip = Boolean(seat?.flip);
      this.setMode(agent, instant ? "seated" : "sitdown");
      return;
    }''',
     '''    if (agent.spot?.startsWith("seat:")) {
      // 앉으면 등을 보이고 책상을 본다. 모니터가 왼쪽 위에 있는 자리는 좌우를 뒤집는다. 소파·안락의자는 앞을 보고 앉는다.
      if (seat?.lounge) { agent.view = "front"; agent.flip = Boolean(seat.lounge.flip); }
      else { agent.view = "back"; agent.flip = Boolean(seat?.flip); }
      // 로비 소파에 앉은 세션은 한참 쉬다가 다른 자리로 옮긴다.
      agent.rest = roams(agent.zone) ? (instant ? 3 : 8) + this.random() * 12 : Infinity;
      this.setMode(agent, instant ? "seated" : "sitdown");
      return;
    }'''),
    ('''        case "seated":
          break;
      }''',
     '''        case "seated":
          if (!roams(agent.zone) || agent.leaving || this.options.reduced) break;
          agent.rest -= dt;
          if (agent.rest <= 0) this.wander(agent);
          break;
      }'''),
    ('''    this.release(agent);
    this.taken.set(free, agent.id);
    agent.spot = free;
    this.go(agent);
  }''',
     '''    this.release(agent);
    this.taken.set(free, agent.id);
    agent.spot = free;
    // 소파에 앉아 있었으면 먼저 일어선다. 다 일어서면 길을 잡는다.
    if (agent.mode === "seated") this.setMode(agent, "standup");
    else this.go(agent);
  }'''),
])

patch("src/web/lib/office/render.ts", [
    ('export type AnimName = "front_idle" | "back_idle" | "front_walk" | "back_walk" | "sit" | "type" | "seat" | "grab";',
     'export type AnimName = "front_idle" | "back_idle" | "front_walk" | "back_walk" | "sit" | "type" | "seat" | "grab" | "lounge";'),
    ('''  const sit = anims.sit.frames.length;
  const progress = Math.min(sit - 1, Math.floor((agent.t / sitSeconds) * sit));
  switch (agent.mode) {''',
     '''  const sit = anims.sit.frames.length;
  const progress = Math.min(sit - 1, Math.floor((agent.t / sitSeconds) * sit));
  // 소파·안락의자에는 앞을 보고 앉는다. 앉고 일어서는 동안에도 같은 칸을 쓴다.
  const sitting = agent.mode === "seated" || agent.mode === "sitdown" || agent.mode === "standup";
  if (sitting && agent.view === "front" && anims.lounge) return loop("lounge");
  switch (agent.mode) {'''),
    ('''  constructor(private readonly background: HTMLImageElement, private readonly atlas: HTMLImageElement,
    private readonly sheet: SpriteSheet, private readonly sitSeconds: number,
    private readonly badges?: { image: HTMLImageElement; sheet: BadgeSheet }) {''',
     '''  /** cover: 배경과 같은 크기에 의자만 남긴 그림. 좌석마다 cover 상자를 그 의자 깊이에 다시 그려 앉은 사람의 등을 등받이가 가린다. */
  constructor(private readonly background: HTMLImageElement, private readonly atlas: HTMLImageElement,
    private readonly sheet: SpriteSheet, private readonly sitSeconds: number,
    private readonly badges?: { image: HTMLImageElement; sheet: BadgeSheet }, private readonly cover?: HTMLImageElement | null) {'''),
    ('''    // 들린 캐릭터는 다른 모든 것보다 앞에 그린다.
    const raised = (agent: Agent) => (agent.mode === "held" || agent.mode === "land" ? 1 : 0);
    const agents = sim.agents().sort((a, b) => raised(a) - raised(b) || a.y - b.y || a.x - b.x);
    this.boxes = [];
    for (const agent of agents) {''',
     '''    // 발 위치(y) 순으로 캐릭터와 의자 가림 조각을 함께 그린다. 의자는 같은 깊이에 앉은 사람보다 뒤에(앞쪽에) 그려 등받이가 등을 가린다.
    // 들린 캐릭터는 다른 모든 것보다 앞에 그린다.
    const raised = (agent: Agent) => (agent.mode === "held" || agent.mode === "land" ? 1 : 0);
    const items: { depth: number; order: number; agent?: Agent; cover?: readonly [number, number, number, number] }[] =
      sim.agents().map((agent) => ({ depth: raised(agent) ? Infinity : agent.y, order: agent.x, agent }));
    if (this.cover) {
      for (const zone of Object.values(sim.layout.zones)) for (const seat of zone.seats) {
        if (seat.cover) items.push({ depth: seat.chair[1] + 0.5, order: 0, cover: seat.cover });
      }
    }
    items.sort((a, b) => a.depth - b.depth || a.order - b.order);
    this.boxes = [];
    for (const item of items) {
      if (item.cover) {
        const [cx, cy, cw, ch] = item.cover;
        context.globalAlpha = 1;
        context.drawImage(this.cover!, cx, cy, cw, ch, cx, cy, cw, ch);
        continue;
      }
      const agent = item.agent!;'''),
])

patch("src/web/components/apps/office-window.tsx", [
    ('''    Promise.all([loadImage(plan.url), loadImage(WORKER_URL), loadImage(BADGE_URL)]).then(([background, atlas, badges]) => {''',
     '''    // 의자 가림 그림은 없어도 사무실은 연다(등받이가 사람 뒤에 보일 뿐이다).
    const cover = plan.cover ? loadImage(plan.cover).catch(() => null) : Promise.resolve(null);
    Promise.all([loadImage(plan.url), loadImage(WORKER_URL), loadImage(BADGE_URL), cover]).then(([background, atlas, badges, chairs]) => {'''),
    ('''        renderer: new OfficeRenderer(background, atlas, SPRITES, SIT_SECONDS, { image: badges, sheet: BADGES }),''',
     '''        renderer: new OfficeRenderer(background, atlas, SPRITES, SIT_SECONDS, { image: badges, sheet: BADGES }, chairs),'''),
])

patch("src/web/lib/office/buildings.ts", [
    ('''  url: string;
  layout: OfficeLayout;
}''',
     '''  url: string;
  /** 배경과 같은 크기에 의자만 남긴 투명 그림. 좌석의 cover 상자를 여기서 잘라 앉은 사람 앞에 다시 그린다. */
  cover?: string;
  layout: OfficeLayout;
}'''),
])
print("patched")
