from pathlib import Path
root = Path(__file__).resolve().parents[3]

def patch(rel, pairs):
    p = root / rel
    s = p.read_bytes().decode()
    for old, new in pairs:
        assert s.count(old) == 1, (rel, s.count(old), old[:90])
        s = s.replace(old, new)
    p.write_bytes(s.encode())

# ---------------------------------------------------------------- sim: 놓을 자리 계산을 한 곳에
patch("src/web/lib/office/sim.ts", [
('''    const grid = this.layout.grid;
    if (!grid) return;
    const at: Point = [agent.x, agent.y];
    const seat = this.seatNear(at);
    const cell = nearestOpenCell(grid, at[0], at[1]);
    if (cell) {
      [agent.x, agent.y] = cellCenter(grid, cell[0], cell[1]);
      agent.node = cellNode(cell[0], cell[1]);
      agent.loose = false;
    }
    if (agent.leaving) return;
    if (seat) { this.pin(agent, seat); return; }
    // 홀·로비의 빈 바닥에 놓으면 그 칸에 머문다.
    const zone = cell ? zoneAt(this.layout, agent.x, agent.y) : null;
    const node = cell ? cellNode(cell[0], cell[1]) : null;
    if (node && zone === agent.zone && roams(zone) && !this.taken.has(node) && !this.agents().some((other) => other !== agent && other.spot === node)) {
      this.release(agent);
      this.taken.set(node, agent.id);
      agent.spot = node;
    }
  }
''', '''    const grid = this.layout.grid;
    const target = this.dropTarget(id, agent.x, agent.y);
    if (!grid || !target) return;
    [agent.x, agent.y] = cellCenter(grid, target.land[0], target.land[1]);
    agent.node = cellNode(target.land[0], target.land[1]);
    agent.loose = false;
    if (agent.leaving) return;
    if (target.seat) { this.pin(agent, target.seat); return; }
    // 홀·로비의 빈 바닥에 놓으면 그 칸에 머문다.
    if (target.stay) {
      this.release(agent);
      this.taken.set(target.stay, agent.id);
      agent.spot = target.stay;
    }
  }

  /**
   * 들고 있는 캐릭터를 (x, y) 바닥에 놓으면 어떻게 되는지. 끄는 동안 보여 주는 표시와 실제로 놓을 때 같은 답을 쓴다.
   * land: 내려앉을 걷는 칸, seat: 고를 좌석(좌석 칸 위이거나 같은 구역의 빈 좌석 곁), cell: 빛낼 칸(좌석이면 좌석 칸),
   * zone: 그 칸의 구역, swap: 그 좌석에 앉아 있어 자리를 맞바꿀 동료, stay: 홀·로비에서 머물 칸 노드.
   */
  dropTarget(id: string, x: number, y: number) {
    const grid = this.layout.grid;
    const agent = this.byId.get(id);
    if (!grid || !agent) return null;
    const land = nearestOpenCell(grid, x, y);
    if (!land) return null;
    const seat = this.seatNear([x, y]);
    const seatCell = seat ? this.seats.get(seat)?.cell : undefined;
    const cell = seatCell ?? land;
    const zone = grid.zones[cell[1] * grid.cols + cell[0]] ?? null;
    const holder = seat ? this.taken.get(seat) : undefined;
    const swap = holder && holder !== id && this.seatZone.get(seat!) === agent.zone ? holder : null;
    const node = cellNode(land[0], land[1]);
    const stay = !seat && zone === agent.zone && roams(agent.zone) && !this.taken.has(node)
      && !this.agents().some((other) => other !== agent && other.spot === node) ? node : null;
    return { land, cell, seat, zone, swap, stay };
  }
'''),
])

# ---------------------------------------------------------------- 창: 표시는 dropTarget을 그대로 쓴다
patch("src/web/components/apps/office-window.tsx", [
('''  /** 끌고 있는 캐릭터를 놓을 칸: 발밑 칸(벽·가구면 가장 가까운 걷는 칸)을 그 구역 색으로 빛낸다. 좌석 칸이면 좌석을 빛낸다. */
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
  }''', '''  /** 끌고 있는 캐릭터를 놓을 칸: 놓으면 앉을 좌석(없으면 내려앉을 칸)을 그 구역 색으로 빛내고, 자리를 맞바꿀 동료에게 고리를 두른다. */
  function dropMark(current: { sim: OfficeSim }): DropMark | null {
    const id = pointer.current?.dragging ? pointer.current.agent : null;
    const agent = id ? current.sim.agent(id) : undefined;
    if (!id || !agent || agent.mode !== "held") return null;
    const target = current.sim.dropTarget(id, agent.x, agent.y);
    if (!target) return null;
    return { cell: target.cell, color: SIGN_COLORS[target.zone ?? "hall"], swap: target.swap };
  }'''),
('''import { cellAt, nearestOpenCell, zoneAt, type OfficeLayout } from "../../lib/office/layout";''', '''import { zoneAt, type OfficeLayout } from "../../lib/office/layout";'''),
])

# ---------------------------------------------------------------- 렌더러: 맞바꿀 동료 고리, 벽 뒤 실루엣
patch("src/web/lib/office/render.ts", [
('''/** 끌어 놓을 칸 표시 */
export interface DropMark { cell: readonly [number, number]; color: string }''', '''/** 끌어 놓을 칸 표시. swap: 놓으면 자리를 맞바꿀 동료 */
export interface DropMark { cell: readonly [number, number]; color: string; swap?: string | null }'''),
('''      if (lifted > 0) this.shadow(agent, 1 - agent.lift * 0.45);
      else if (agent.id === selected || agent.id === hovered) this.ring(agent, agent.id === selected);''', '''      if (lifted > 0) this.shadow(agent, 1 - agent.lift * 0.45);
      else if (target?.swap === agent.id) this.ring(agent, true, target.color);
      else if (agent.id === selected || agent.id === hovered) this.ring(agent, agent.id === selected);'''),
('''      standing.push({ box: [gx - r, gx + r, gy - r, gy + r], rect: [frame.left, frame.head - 4, frame.left + frame.w, frame.top + frame.h], layer: 2, paint: () => paint(frame) });''', '''      standing.push({ box: [gx - r, gx + r, gy - r, gy + r], rect: [frame.left, frame.head - 4, frame.left + frame.w, frame.top + frame.h], layer: 2,
        paint: () => paint(frame), ghost: () => this.ghost(frame, frame.agent.id === selected || frame.agent.id === hovered || frame.agent.id === target?.swap) });'''),
('''  /** 발밑 그림자. 들린 동안에는 작고 옅어져 높이를 알려 준다. */''', '''  /** 벽 뒤에 가린 캐릭터의 실루엣. 게임처럼 벽 너머에서도 누가 어디 있는지 보이고, 고른 캐릭터는 더 진하다. */
  private ghost(frame: { agent: Agent; sx: number; sy: number; sw: number; sh: number; w: number; h: number; left: number; top: number }, strong: boolean) {
    const { agent, sx, sy, sw, sh, w, h, left, top } = frame;
    const canvas = this.silhouette;
    if (canvas.width < w || canvas.height < h) { canvas.width = Math.max(canvas.width, Math.ceil(w)); canvas.height = Math.max(canvas.height, Math.ceil(h)); }
    const scratch = canvas.getContext("2d")!;
    scratch.globalCompositeOperation = "source-over";
    scratch.clearRect(0, 0, canvas.width, canvas.height);
    scratch.imageSmoothingEnabled = false;
    if (agent.flip) { scratch.setTransform(-1, 0, 0, 1, w, 0); scratch.drawImage(this.variant(agent.look), sx, sy, sw, sh, 0, 0, w, h); scratch.setTransform(1, 0, 0, 1, 0, 0); }
    else scratch.drawImage(this.variant(agent.look), sx, sy, sw, sh, 0, 0, w, h);
    // 원래 색을 옅게 남기고 사옥 빛깔로 물들인다.
    scratch.globalCompositeOperation = "source-atop";
    scratch.fillStyle = this.world.theme.ghost;
    scratch.fillRect(0, 0, w, h);
    const context = this.sceneContext;
    context.globalAlpha = agent.alpha * (strong ? 0.7 : 0.42);
    context.drawImage(canvas, 0, 0, w, h, left, top, w, h);
    context.globalAlpha = 1;
  }

  /** 발밑 그림자. 들린 동안에는 작고 옅어져 높이를 알려 준다. */'''),
('''  /** 고른 캐릭터는 컨셉처럼 발밑에 빛나는 청록 고리, 올려 둔 캐릭터는 옅은 흰 고리. */
  private ring(agent: Agent, selected: boolean) {
    const context = this.sceneContext;
    context.save();
    context.lineWidth = selected ? 2.5 : 2;
    context.strokeStyle = selected ? "rgba(62, 230, 240, 0.95)" : "rgba(255, 255, 255, 0.7)";
    context.shadowColor = selected ? "rgba(62, 230, 240, 0.9)" : "rgba(255, 255, 255, 0.5)";
    context.shadowBlur = selected ? 8 : 5;
    context.fillStyle = selected ? "rgba(62, 230, 240, 0.16)" : "rgba(255, 255, 255, 0.1)";''', '''  /** 고른 캐릭터는 컨셉처럼 발밑에 빛나는 청록 고리, 올려 둔 캐릭터는 옅은 흰 고리. color: 자리를 맞바꿀 동료에게 두르는 구역 색 고리 */
  private ring(agent: Agent, selected: boolean, color?: string) {
    const context = this.sceneContext;
    context.save();
    context.lineWidth = selected ? 2.5 : 2;
    context.strokeStyle = color ?? (selected ? "rgba(62, 230, 240, 0.95)" : "rgba(255, 255, 255, 0.7)");
    context.shadowColor = color ?? (selected ? "rgba(62, 230, 240, 0.9)" : "rgba(255, 255, 255, 0.5)");
    context.shadowBlur = selected ? 8 : 5;
    context.fillStyle = color ? `${color}33` : selected ? "rgba(62, 230, 240, 0.16)" : "rgba(255, 255, 255, 0.1)";'''),
('''  /** 좌석 노드 → 좌석(앉은 사람의 앞뒤를 좌석 칸으로 잰다) */
  private readonly seats: Map<string, PlannedSeat>;''', '''  /** 좌석 노드 → 좌석(앉은 사람의 앞뒤를 좌석 칸으로 잰다) */
  private readonly seats: Map<string, PlannedSeat>;
  /** 벽 뒤 실루엣을 물들이는 작은 그림판 */
  private readonly silhouette = document.createElement("canvas");'''),
])

# ---------------------------------------------------------------- 세계: 단단한 벽 표시와 실루엣 그리기
patch("src/web/lib/office/world.ts", [
('''  /** 가구: 앉은 사람보다 앞에 그린다(책상 의자) */
  cover?: boolean;
  paint: (context: CanvasRenderingContext2D, time: number) => void;
}''', '''  /** 가구: 앉은 사람보다 앞에 그린다(책상 의자) */
  cover?: boolean;
  /** 사람 키보다 높은 불투명 벽(뒤에 선 캐릭터를 실루엣으로 보인다) */
  solid?: boolean;
  paint: (context: CanvasRenderingContext2D, time: number) => void;
  /** 캐릭터: 단단한 벽에 가렸을 때 그 위에 그리는 실루엣 */
  ghost?: (context: CanvasRenderingContext2D) => void;
}'''),
('''  /** 바닥 글자 색 */
  logo: string;
}''', '''  /** 바닥 글자 색 */
  logo: string;
  /** 벽 뒤에 가린 캐릭터 실루엣 색 */
  ghost: string;
}'''),
('''      list.push({ box, layer: 0, rect: this.spriteRect(sprite, x, y), paint: (context) => this.blitSprite(context, sprite, x, y) });
    }
    for (const post of plan.posts) {''', '''      list.push({ box, layer: 0, solid: wall.kind === "wall" || wall.kind === "header", rect: this.spriteRect(sprite, x, y), paint: (context) => this.blitSprite(context, sprite, x, y) });
    }
    for (const post of plan.posts) {'''),
('''      list.push({ box: [post.x - THIN, post.x + THIN, post.y - THIN, post.y + THIN], layer: 0, rect: this.spriteRect(sprite, x, y), paint: (context) => this.blitSprite(context, sprite, x, y) });''', '''      list.push({ box: [post.x - THIN, post.x + THIN, post.y - THIN, post.y + THIN], layer: 0, solid: post.kind === "wall", rect: this.spriteRect(sprite, x, y), paint: (context) => this.blitSprite(context, sprite, x, y) });'''),
('''    const front = frontStatics(this.statics, this.base.outs, [...agents, ...marks]).map((index) => this.statics[index]!);
    for (const item of sortDrawables([...front, ...agents])) item.paint(context, time);
  }''', '''    const front = frontStatics(this.statics, this.base.outs, [...agents, ...marks]).map((index) => this.statics[index]!);
    for (const item of sortDrawables([...front, ...agents])) item.paint(context, time);
    // 단단한 벽 뒤에 가린 캐릭터는 실루엣을 덧그린다.
    for (const agent of agents) {
      if (agent.ghost && hidden(agent, front)) agent.ghost(context);
    }
  }'''),
('''/** 정적인 것끼리의 앞뒤(한 번만 잰다) */''', '''/** 캐릭터가 앞에 선 단단한 벽에 몸의 절반 넘게 가렸는지(화면 상자 기준) */
export function hidden(agent: Drawable, statics: readonly Drawable[]) {
  const [left, top, right, bottom] = agent.rect;
  const area = Math.max(1, (right - left) * (bottom - top));
  let covered = 0;
  for (const item of statics) {
    if (!item.solid || !overlaps(agent.rect, item.rect) || drawBefore(agent, item) !== true) continue;
    const w = Math.min(right, item.rect[2]) - Math.max(left, item.rect[0]);
    const h = Math.min(bottom, item.rect[3]) - Math.max(top, item.rect[1]);
    covered += Math.max(0, w) * Math.max(0, h);
  }
  return covered / area > 0.5;
}

/** 정적인 것끼리의 앞뒤(한 번만 잰다) */'''),
])

# 사옥 색: 실루엣 빛깔, 오크 유리·자작나무 로고, 야간 코트걸이 자리
patch("src/web/lib/office/map-birch.ts", [
('''  logo: "rgba(120, 88, 46, 0.26)",''', '''  logo: "rgba(120, 88, 46, 0.34)",
  ghost: "rgba(70, 96, 150, 0.85)",'''),
])
patch("src/web/lib/office/map-night.ts", [
('''  logo: "rgba(140, 170, 255, 0.3)",''', '''  logo: "rgba(140, 170, 255, 0.3)",
  ghost: "rgba(150, 190, 255, 0.85)",'''),
('''{ sprite: "coatrack", x: 13, y: 13 }''', '''{ sprite: "coatrack", x: 13, y: 21 }'''),
])
patch("src/web/lib/office/map-oak.ts", [
('''  logo: "rgba(176, 120, 52, 0.32)",''', '''  logo: "rgba(176, 120, 52, 0.32)",
  ghost: "rgba(255, 196, 140, 0.85)",'''),
])
print("ok")
