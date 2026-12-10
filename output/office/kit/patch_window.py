from pathlib import Path
p = Path("src/web/components/apps/office-window.tsx")
s = p.read_bytes().decode()

def rep(old, new, count=1):
    global s
    assert s.count(old) == count, (s.count(old), old[:90])
    s = s.replace(old, new)

rep('''import { BUILDINGS, buildingOf, storeBuilding, storedBuilding, type BuildingId } from "../../lib/office/buildings";
import { OfficeSim, TALLIES, type Agent, type OfficeSession, type Tally } from "../../lib/office/sim";
import { blit, clampCamera, LIFT_PX, loadImage, OfficeRenderer, toScene, toScreen, ZONE_COLORS, type Camera, type View } from "../../lib/office/render";
import { zoneAt, type OfficeLayout } from "../../lib/office/layout";''', '''import { BUILDINGS, buildingOf, storeBuilding, storedBuilding, storedSeats, storeSeats, type BuildingId } from "../../lib/office/buildings";
import { OfficeSim, TALLIES, type Agent, type OfficeSession, type Tally } from "../../lib/office/sim";
import { blit, clampCamera, LIFT_PX, loadImage, OfficeRenderer, toScene, toScreen, ZONE_COLORS, type Camera, type DropMark, type View } from "../../lib/office/render";
import { cellAt, nearestOpenCell, zoneAt, type OfficeLayout } from "../../lib/office/layout";
import { SIGN_COLORS, World } from "../../lib/office/world";''')

rep('''  // 사옥 그림과 캐릭터 그림을 모두 받은 뒤 그 사옥의 좌석·길로 시뮬레이션과 그리기 준비를 한다.
  // 사옥을 바꾸면 새 사옥 그림을 다 받을 때까지 지금 사옥을 그대로 그리다가, 모두를 새 사옥 제자리에 앉힌다.
  useEffect(() => {
    let cancelled = false;
    const plan = buildingOf(building);
    // 책상 의자 그림을 받지 못해도 사무실은 연다(의자 없이 앉아 있을 뿐이다).
    const chair = plan.chair ? loadImage(plan.chair.url).catch(() => null) : Promise.resolve(null);
    Promise.all([loadImage(plan.url), loadImage(WORKER_URL), loadImage(BADGE_URL), chair]).then(([background, atlas, badges, chairImage]) => {
      if (cancelled) return;
      engine.current = {
        sim: new OfficeSim(plan.layout, { sitSeconds: SIT_SECONDS, reduced: reduced(), bodies: SPRITES.bodies.length }),
        renderer: new OfficeRenderer(background, atlas, SPRITES, SIT_SECONDS, { image: badges, sheet: BADGES },
          chairImage && plan.chair ? { image: chairImage, anchor: plan.chair.anchor, offset: plan.chair.offset } : null),
      };''', '''  // 사옥 그림 묶음(가구·벽 조각·바닥 재질)과 캐릭터 그림을 모두 받은 뒤 그 사옥의 격자 지도로 시뮬레이션과 그리기 준비를 한다.
  // 사옥을 바꾸면 새 사옥 그림을 다 받을 때까지 지금 사옥을 그대로 그리다가, 모두를 새 사옥 제자리에 앉힌다.
  useEffect(() => {
    let cancelled = false;
    const plan = buildingOf(building);
    Promise.all([loadImage(plan.kit.atlas), loadImage(plan.kit.floors), loadImage(WORKER_URL), loadImage(BADGE_URL)]).then(([kit, floors, atlas, badges]) => {
      if (cancelled) return;
      // 끌어 놓아 고른 자리는 사옥마다 이 브라우저에 남는다.
      const pins = storedSeats(building);
      const world = new World(plan.plan, kit, floors, plan.theme);
      engine.current = {
        sim: new OfficeSim(plan.layout, { sitSeconds: SIT_SECONDS, reduced: reduced(), bodies: SPRITES.bodies.length, pins, onPin: () => storeSeats(building, pins) }),
        renderer: new OfficeRenderer(world, atlas, SPRITES, SIT_SECONDS, { image: badges, sheet: BADGES }),
      };''')

rep('''      current.sim.step(dt);
      current.renderer.draw(current.sim, time, marks.current.hovered, marks.current.selected, talkingNow.current);
      blit(context, current.renderer.scene, camera.current, view.current, current.renderer.backdrop);''', '''      current.sim.step(dt);
      current.renderer.draw(current.sim, time, marks.current.hovered, marks.current.selected, talkingNow.current, dropMark(current));
      blit(context, current.renderer.scene, camera.current, view.current, current.renderer.theme);''')

rep('''  const screenOf = (x: number, y: number) =>''', '''  /** 끌고 있는 캐릭터를 놓을 칸: 발밑 칸(벽·가구면 가장 가까운 걷는 칸)을 그 구역 색으로 빛낸다. 좌석 칸이면 좌석을 빛낸다. */
  function dropMark(current: { sim: OfficeSim }): DropMark | null {
    const id = pointer.current?.dragging ? pointer.current.agent : null;
    const agent = id ? current.sim.agent(id) : undefined;
    const grid = current.sim.layout.grid;
    if (!agent || agent.mode !== "held" || !grid) return null;
    const seat = Object.values(current.sim.layout.zones).flatMap((zone) => zone.seats)
      .find((entry) => { const cell = cellAt(grid, agent.x, agent.y); return entry.cell && cell && entry.cell[0] === cell[0] && entry.cell[1] === cell[1]; });
    const cell = seat?.cell ?? nearestOpenCell(grid, agent.x, agent.y);
    if (!cell) return null;
    const zone = grid.zones[cell[1] * grid.cols + cell[0]] ?? "hall";
    return { cell, color: SIGN_COLORS[zone] };
  }

  const screenOf = (x: number, y: number) =>''')

p.write_bytes(s.encode())
print("ok")
