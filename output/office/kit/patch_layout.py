from pathlib import Path
p = Path("src/web/lib/office/layout.ts")
s = p.read_bytes().decode()

def rep(old, new):
    global s
    assert old in s, old[:80]
    s = s.replace(old, new)

rep('''/** 사무실 배경 그림 위의 좌석과 걷는 길. 좌표는 모두 배경 그림의 픽셀이다. */''', '''/** 사무실 장면의 좌석과 걷는 길. 좌표는 모두 장면 픽셀이다(쿼터뷰 격자를 화면에 투영한 자리). */''')

rep('''  /** 구역마다 바닥 넓이(다각형). 끌어 놓은 자리가 어느 구역인지 가린다. */
  areas?: Partial<Record<Zone, Point[]>>;
}''', '''  /** 구역마다 바닥 넓이(다각형). 끌어 놓은 자리가 어느 구역인지 가린다. */
  areas?: Partial<Record<Zone, Point[]>>;
  /** 쿼터뷰 격자. 있으면 구역·걷는 칸을 격자 칸으로 가리고, 길은 칸을 따라 꺾임이 적게 잡는다. */
  grid?: GridInfo;
}

/** 2:1 쿼터뷰 격자. 칸 (x, y)의 위 꼭짓점이 화면 origin + ((x - y) * halfW, (x + y) * halfH)이다. */
export interface GridInfo {
  cols: number; rows: number;
  origin: Point;
  halfW: number; halfH: number;
  /** 칸마다 구역(y * cols + x). 바깥은 null */
  zones: readonly (Zone | null)[];
  /** 칸마다 걸어 다닐 수 있는지(가구·좌석·바깥이 아님) */
  open: readonly boolean[];
}

/** 격자 좌표(칸 단위, 연속) → 장면 픽셀 */
export const gridToScene = (grid: GridInfo, gx: number, gy: number): Point =>
  [grid.origin[0] + (gx - gy) * grid.halfW, grid.origin[1] + (gx + gy) * grid.halfH];
/** 장면 픽셀 → 격자 좌표(칸 단위, 연속) */
export function sceneToGrid(grid: GridInfo, x: number, y: number): Point {
  const u = (x - grid.origin[0]) / grid.halfW, v = (y - grid.origin[1]) / grid.halfH;
  return [(u + v) / 2, (v - u) / 2];
}
/** 장면 픽셀이 놓인 칸. 격자 밖이면 null */
export function cellAt(grid: GridInfo, x: number, y: number): readonly [number, number] | null {
  const [gx, gy] = sceneToGrid(grid, x, y);
  const cx = Math.floor(gx), cy = Math.floor(gy);
  return cx >= 0 && cy >= 0 && cx < grid.cols && cy < grid.rows ? [cx, cy] : null;
}
/** 칸 가운데(장면 픽셀) */
export const cellCenter = (grid: GridInfo, cx: number, cy: number) => gridToScene(grid, cx + 0.5, cy + 0.5);
/** 걷는 칸의 길 노드 이름 */
export const cellNode = (cx: number, cy: number) => `c:${cx},${cy}`;
/** 장면 픽셀에서 가장 가까운 걷는 칸. 놓은 칸이 벽·가구·바깥이면 둘레를 넓혀 가며 찾는다. */
export function nearestOpenCell(grid: GridInfo, x: number, y: number): readonly [number, number] | null {
  const [gx, gy] = sceneToGrid(grid, x, y);
  const fx = Math.floor(gx), fy = Math.floor(gy);
  let best: [number, number] | null = null, score = Infinity;
  const limit = grid.cols + grid.rows;
  for (let ring = 0; ring < limit; ring++) {
    for (let cy = fy - ring; cy <= fy + ring; cy++) for (let cx = fx - ring; cx <= fx + ring; cx++) {
      if (Math.max(Math.abs(cx - fx), Math.abs(cy - fy)) !== ring) continue;
      if (cx < 0 || cy < 0 || cx >= grid.cols || cy >= grid.rows || !grid.open[cy * grid.cols + cx]) continue;
      const value = Math.hypot(cx + 0.5 - gx, cy + 0.5 - gy);
      if (value < score) { score = value; best = [cx, cy]; }
    }
    // 이번 둘레에서 찾았으면 다음 둘레의 칸은 더 멀다.
    if (best && score <= ring + 0.5) return best;
  }
  return best;
}''')

rep('''/** 배경 좌표가 어느 구역 바닥인지. 벽·바깥이면 null. */
export function zoneAt(layout: OfficeLayout, x: number, y: number): Zone | null {
''', '''/** 장면 좌표가 어느 구역 바닥인지. 벽·바깥이면 null. */
export function zoneAt(layout: OfficeLayout, x: number, y: number): Zone | null {
  if (layout.grid) {
    const cell = cellAt(layout.grid, x, y);
    return cell ? layout.grid.zones[cell[1] * layout.grid.cols + cell[0]] ?? null : null;
  }
''')

rep('''const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);''', '''const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** 격자에서 방향을 꺾을 때 더하는 거리. 같은 길이면 꺾임이 적은(곧게 뻗은) 길을 고른다. */
const TURN_COST = 10;

/** 길찾기용 최소 힙 */
class Heap {
  private readonly items: [number, string][] = [];
  get size() { return this.items.length; }
  push(score: number, id: string) {
    const items = this.items;
    items.push([score, id]);
    let index = items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (items[parent]![0] <= score) break;
      [items[parent], items[index]] = [items[index]!, items[parent]!];
      index = parent;
    }
  }
  pop(): [number, string] {
    const items = this.items;
    const top = items[0]!;
    const last = items.pop()!;
    if (items.length) {
      items[0] = last;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1, right = left + 1;
        let smallest = index;
        if (left < items.length && items[left]![0] < items[smallest]![0]) smallest = left;
        if (right < items.length && items[right]![0] < items[smallest]![0]) smallest = right;
        if (smallest === index) break;
        [items[smallest], items[index]] = [items[index]!, items[smallest]!];
        index = smallest;
      }
    }
    return top;
  }
}''')

rep('''    // 홀 가운데는 가까운 길 노드 셋과 잇는다. 홀은 트인 바닥이라 곧게 걸어도 가로막는 것이 없다.
    this.points.set(HALL_CENTER, layout.hall.center);
    const nearest = [...Object.entries(layout.nodes)]
      .sort(([, a], [, b]) => distance(a, layout.hall.center) - distance(b, layout.hall.center)).slice(0, 3);
    for (const [id] of nearest) this.link(HALL_CENTER, id);
    layout.hall.spawn.forEach((point, index) => { this.points.set(spawnNode(index), point); this.link(spawnNode(index), HALL_CENTER); });
    layout.hall.wander.forEach((point, index) => { this.points.set(wanderNode(index), point); this.link(wanderNode(index), HALL_CENTER); });''', '''    // 홀 가운데는 가까운 길 노드 셋과 잇는다. 홀은 트인 바닥이라 곧게 걸어도 가로막는 것이 없다.
    // 격자 사무실은 홀에도 가구가 있으므로 홀 가운데·나타나는 자리·배회 자리를 그 칸의 길 노드에만 잇는다.
    this.points.set(HALL_CENTER, layout.hall.center);
    const nearest = [...Object.entries(layout.nodes)]
      .sort(([, a], [, b]) => distance(a, layout.hall.center) - distance(b, layout.hall.center)).slice(0, layout.grid ? 1 : 3);
    for (const [id] of nearest) this.link(HALL_CENTER, id);
    const hub = (point: Point) => (layout.grid ? this.closest(point) : HALL_CENTER);
    layout.hall.spawn.forEach((point, index) => { this.points.set(spawnNode(index), point); this.link(spawnNode(index), hub(point)); });
    layout.hall.wander.forEach((point, index) => { this.points.set(wanderNode(index), point); this.link(wanderNode(index), hub(point)); });''')

rep('''  private link(a: string, b: string) {''', '''  /** 지도의 길 노드 중 가장 가까운 것 */
  private closest(point: Point) {
    let best = HALL_CENTER, score = Infinity;
    for (const [id, node] of Object.entries(this.layout.nodes)) {
      const value = distance(node, point);
      if (value < score) { score = value; best = id; }
    }
    return best;
  }

  private link(a: string, b: string) {''')

start = s.index('''  /** from에서 to까지 거쳐 갈 노드''')
end = s.rindex('}')
new_route = '''  /** from에서 to까지 거쳐 갈 노드(from은 빼고 to는 넣는다). 길이 없으면 null. 좌석 노드는 끝점일 때만 지난다.
   *  격자 사무실은 같은 길이면 꺾임이 적은 길을 고른다. */
  route(from: string, to: string): string[] | null {
    if (from === to) return [];
    const turn = this.layout.grid ? TURN_COST : 0;
    const best = new Map<string, number>([[from, 0]]);
    const previous = new Map<string, string>();
    const done = new Set<string>();
    const open = new Heap();
    open.push(0, from);
    while (open.size) {
      const [score, current] = open.pop();
      if (done.has(current)) continue;
      done.add(current);
      if (current === to) break;
      const here = this.point(current);
      const back = previous.get(current);
      const before = back ? this.point(back) : null;
      for (const next of this.links.get(current) ?? []) {
        if (done.has(next) || (next !== to && next !== from && next.startsWith("seat:"))) continue;
        const there = this.point(next);
        let value = score + distance(here, there);
        if (turn && before) {
          const cross = (here[0] - before[0]) * (there[1] - here[1]) - (here[1] - before[1]) * (there[0] - here[0]);
          if (Math.abs(cross) > 1) value += turn;
        }
        if (value < (best.get(next) ?? Infinity)) { best.set(next, value); previous.set(next, current); open.push(value, next); }
      }
    }
    if (!previous.has(to)) return null;
    const path = [to];
    while (path[0] !== from) path.unshift(previous.get(path[0]!)!);
    return path.slice(1);
  }
'''
s = s[:start] + new_route + s[end:]
p.write_bytes(s.encode())
print("ok")
