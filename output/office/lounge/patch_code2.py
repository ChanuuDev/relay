"""cover(배경 조각) 방식을 사옥별 의자 스프라이트 방식으로 바꾼다."""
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
    ''' *  lounge면 소파·안락의자에 앞(오른쪽 아래, flip이면 왼쪽 아래)을 보고 앉으며, chair는 발이 닿는 바닥이다.
 *  cover는 사옥의 의자 가림 그림에서 이 의자(등받이)를 잘라 낸 상자 [x, y, w, h]다. 앉은 사람 앞에 다시 그려 등받이가 등을 가린다. */
export interface Seat {
  id: string; chair: Point; approach: string; flip?: boolean;
  stand?: { view: "front" | "back"; flip?: boolean };
  lounge?: { flip?: boolean };
  cover?: readonly [number, number, number, number];
}''',
    ''' *  책상 자리(stand·lounge가 없는 자리)에는 사옥의 의자 스프라이트를 앉은 사람 앞에 그려 등받이가 등을 가린다.
 *  lounge면 배경의 소파·안락의자에 앞(오른쪽 아래, flip이면 왼쪽 아래)을 보고 앉으며, chair는 발이 닿는 바닥이다. */
export interface Seat {
  id: string; chair: Point; approach: string; flip?: boolean;
  stand?: { view: "front" | "back"; flip?: boolean };
  lounge?: { flip?: boolean };
}

/** 책상 자리인지(의자를 그릴 자리). */
export const deskSeat = (seat: Seat) => !seat.stand && !seat.lounge;'''),
])

patch("src/web/lib/office/render.ts", [
    ('import { HALL_CENTER } from "./layout";', 'import { deskSeat, HALL_CENTER } from "./layout";'),
    ('''export type BadgeName = "working" | "blocked" | "handoff" | "done" | "ended";''',
     '''export type BadgeName = "working" | "blocked" | "handoff" | "done" | "ended";
/** 책상 의자 그림(등을 보이고 오른쪽 위를 향함). anchor는 그림 안 받침 가운데 바닥, offset은 좌석 점에서 그 바닥까지(flip이면 x를 뒤집는다). */
export interface ChairSprite { image: HTMLImageElement; anchor: readonly [number, number]; offset: readonly [number, number] }'''),
    ('''  /** cover: 배경과 같은 크기에 의자만 남긴 그림. 좌석마다 cover 상자를 그 의자 깊이에 다시 그려 앉은 사람의 등을 등받이가 가린다. */
  constructor(private readonly background: HTMLImageElement, private readonly atlas: HTMLImageElement,
    private readonly sheet: SpriteSheet, private readonly sitSeconds: number,
    private readonly badges?: { image: HTMLImageElement; sheet: BadgeSheet }, private readonly cover?: HTMLImageElement | null) {''',
     '''  /** chair: 책상 자리마다 그 의자 깊이에 그릴 의자. 앉은 사람보다 앞에 그려 등받이가 등을 가린다. */
  constructor(private readonly background: HTMLImageElement, private readonly atlas: HTMLImageElement,
    private readonly sheet: SpriteSheet, private readonly sitSeconds: number,
    private readonly badges?: { image: HTMLImageElement; sheet: BadgeSheet }, private readonly chair?: ChairSprite | null) {'''),
    ('''    // 발 위치(y) 순으로 캐릭터와 의자 가림 조각을 함께 그린다. 의자는 같은 깊이에 앉은 사람보다 뒤에(앞쪽에) 그려 등받이가 등을 가린다.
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
      const agent = item.agent!;''',
     '''    // 발 위치(y) 순으로 캐릭터와 책상 의자를 함께 그린다. 의자는 같은 깊이에 앉은 사람보다 나중에(앞에) 그려 등받이가 등을 가리고,
    // 의자 뒤를 지나는 사람은 의자에 가려진다. 들린 캐릭터는 다른 모든 것보다 앞에 그린다.
    const raised = (agent: Agent) => (agent.mode === "held" || agent.mode === "land" ? 1 : 0);
    const items: { depth: number; order: number; agent?: Agent; seat?: Seat }[] =
      sim.agents().map((agent) => ({ depth: raised(agent) ? Infinity : agent.y, order: agent.x, agent }));
    if (this.chair) {
      for (const zone of Object.values(sim.layout.zones)) for (const seat of zone.seats) {
        if (deskSeat(seat)) items.push({ depth: seat.chair[1] + 0.5, order: 0, seat });
      }
    }
    items.sort((a, b) => a.depth - b.depth || a.order - b.order);
    this.boxes = [];
    for (const item of items) {
      if (item.seat) { this.drawChair(item.seat); continue; }
      const agent = item.agent!;'''),
    ('''  /** 발밑 그림자. 들린 동안에는 작고 옅어져 높이를 알려 준다. */''',
     '''  /** 책상 의자 하나. 모니터가 왼쪽 위에 있는 자리(flip)는 좌우를 뒤집는다. */
  private drawChair(seat: Seat) {
    const { image, anchor, offset } = this.chair!;
    const context = this.sceneContext;
    const flip = Boolean(seat.flip);
    const x = seat.chair[0] + (flip ? -offset[0] : offset[0]);
    const y = seat.chair[1] + offset[1] - anchor[1];
    context.globalAlpha = 1;
    if (flip) {
      context.save();
      context.translate(x + anchor[0] + 1, y);
      context.scale(-1, 1);
      context.drawImage(image, 0, 0);
      context.restore();
    } else context.drawImage(image, x - anchor[0], y);
  }

  /** 발밑 그림자. 들린 동안에는 작고 옅어져 높이를 알려 준다. */'''),
])

patch("src/web/components/apps/office-window.tsx", [
    ('''    // 의자 가림 그림은 없어도 사무실은 연다(등받이가 사람 뒤에 보일 뿐이다).
    const cover = plan.cover ? loadImage(plan.cover).catch(() => null) : Promise.resolve(null);
    Promise.all([loadImage(plan.url), loadImage(WORKER_URL), loadImage(BADGE_URL), cover]).then(([background, atlas, badges, chairs]) => {''',
     '''    // 책상 의자 그림을 받지 못해도 사무실은 연다(의자 없이 앉아 있을 뿐이다).
    const chair = plan.chair ? loadImage(plan.chair.url).catch(() => null) : Promise.resolve(null);
    Promise.all([loadImage(plan.url), loadImage(WORKER_URL), loadImage(BADGE_URL), chair]).then(([background, atlas, badges, chairImage]) => {'''),
    ('''        renderer: new OfficeRenderer(background, atlas, SPRITES, SIT_SECONDS, { image: badges, sheet: BADGES }, chairs),''',
     '''        renderer: new OfficeRenderer(background, atlas, SPRITES, SIT_SECONDS, { image: badges, sheet: BADGES },
          chairImage && plan.chair ? { image: chairImage, anchor: plan.chair.anchor, offset: plan.chair.offset } : null),'''),
])

patch("src/web/lib/office/buildings.ts", [
    ('''  url: string;
  /** 배경과 같은 크기에 의자만 남긴 투명 그림. 좌석의 cover 상자를 여기서 잘라 앉은 사람 앞에 다시 그린다. */
  cover?: string;
  layout: OfficeLayout;
}''',
     '''  url: string;
  /** 책상 자리마다 그릴 의자(등을 보이고 오른쪽 위를 향함). 배경에는 책상 자리 의자가 지워져 있다. */
  chair?: { url: string; anchor: readonly [number, number]; offset: readonly [number, number] };
  layout: OfficeLayout;
}'''),
])
print("patched")
