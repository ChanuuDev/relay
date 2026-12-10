from pathlib import Path
root = Path(__file__).resolve().parents[3]
p = root / "src/web/lib/office/world.ts"
s = p.read_bytes().decode()

def rep(old, new):
    global s
    assert s.count(old) == 1, (s.count(old), old[:90])
    s = s.replace(old, new)

rep('''/** 정적인 것끼리의 앞뒤(한 번만 잰다) */
function staticOrder(items: readonly Drawable[]) {''', '''/**
 * 캐릭터마다 다시 그려야 할 정적인 것: 캐릭터와 화면에서 겹치고 그보다 앞인 것, 그리고 그것보다 앞에서 겹치는 것(이어서).
 * 정적인 층을 통째로 깔고 캐릭터를 그린 뒤 이것들만 다시 그리면, 전부를 매 프레임 앞뒤 순서로 그린 것과 같은 그림이 된다.
 */
export function frontStatics(statics: readonly Drawable[], outs: readonly (readonly number[])[], agents: readonly Drawable[]) {
  const picked = new Set<number>();
  const queue: number[] = [];
  for (const agent of agents) {
    statics.forEach((item, index) => {
      if (picked.has(index) || !overlaps(agent.rect, item.rect) || drawBefore(agent, item) !== true) return;
      picked.add(index);
      queue.push(index);
    });
  }
  while (queue.length) for (const next of outs[queue.pop()!]!) if (!picked.has(next)) { picked.add(next); queue.push(next); }
  return [...picked].sort((a, b) => a - b);
}

/** 정적인 것끼리의 앞뒤(한 번만 잰다) */
function staticOrder(items: readonly Drawable[]) {''')

rep('''  private readonly statics: Drawable[];
  private readonly base: ReturnType<typeof staticOrder>;
  /** 출구 유리문이 열려 있는지(누가 가까이 오면 열린다) */
  private exitOpen = false;''', '''  private readonly statics: Drawable[];
  private readonly base: ReturnType<typeof staticOrder>;
  /** 벽·장식·가구를 앞뒤 순서로 한 번 그려 둔 층. 출구 유리문이 열리고 닫힐 때만 다시 그린다. */
  private readonly layer: HTMLCanvasElement;
  private layerOpen: boolean | null = null;
  /** 출구 유리문이 열려 있는지(누가 가까이 오면 열린다) */
  private exitOpen = false;''')

rep('''    this.statics = this.buildStatics();
    this.base = staticOrder(this.statics);
  }''', '''    this.statics = this.buildStatics();
    this.base = staticOrder(this.statics);
    this.layer = document.createElement("canvas");
    this.layer.width = this.width;
    this.layer.height = this.height;
  }

  /** 정적인 층을 (다시) 그린다. */
  private paintLayer() {
    const context = this.layer.getContext("2d")!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, this.width, this.height);
    context.imageSmoothingEnabled = false;
    for (const item of sortDrawables(this.statics, this.base)) item.paint(context, 0);
    this.layerOpen = this.exitOpen;
  }''')

rep('''    if (!flip) { context.drawImage(this.atlas, sx, sy, sw, sh, Math.round(x - ax), Math.round(y - ay), sw, sh); return; }
    context.save();
    context.translate(Math.round(x + ax), Math.round(y - ay));
    context.scale(-1, 1);
    context.drawImage(this.atlas, sx, sy, sw, sh, 0, 0, sw, sh);
    context.restore();''', '''    if (!flip) { context.drawImage(this.atlas, sx, sy, sw, sh, Math.round(x - ax), Math.round(y - ay), sw, sh); return; }
    // save/restore는 프레임마다 쌓이면 비싸다. 뒤집기 변환만 걸었다가 되돌린다.
    context.setTransform(-1, 0, 0, 1, Math.round(x + ax), Math.round(y - ay));
    context.drawImage(this.atlas, sx, sy, sw, sh, 0, 0, sw, sh);
    context.setTransform(1, 0, 0, 1, 0, 0);''')

rep('''  /** 정적인 것과 캐릭터를 앞뒤 순서로 그린다. near: 출구 유리문 근처에 누가 있는지 */
  drawObjects(context: CanvasRenderingContext2D, agents: readonly Drawable[], time: number, near: (point: Point, radius: number) => boolean) {
    const exit = this.plan.layout.exit ? this.plan.layout.nodes[this.plan.layout.exit] : null;
    this.exitOpen = Boolean(exit && near(exit, HALF_W * 2.4));
    const order = agents.length ? sortDrawables([...this.statics, ...agents], this.base) : sortDrawables(this.statics, this.base);
    for (const item of order) item.paint(context, time);
  }''', '''  /** 정적인 것과 캐릭터를 앞뒤 순서로 그린다: 정적인 층을 깔고, 캐릭터와 그 앞에 와야 할 정적인 것만 앞뒤 순서로 다시 그린다.
   *  near: 출구 유리문 근처에 누가 있는지 */
  drawObjects(context: CanvasRenderingContext2D, agents: readonly Drawable[], time: number, near: (point: Point, radius: number) => boolean) {
    const exit = this.plan.layout.exit ? this.plan.layout.nodes[this.plan.layout.exit] : null;
    this.exitOpen = Boolean(exit && near(exit, HALF_W * 2.4));
    if (this.layerOpen !== this.exitOpen) this.paintLayer();
    context.drawImage(this.layer, 0, 0);
    if (!agents.length) return;
    const front = frontStatics(this.statics, this.base.outs, agents).map((index) => this.statics[index]!);
    for (const item of sortDrawables([...front, ...agents])) item.paint(context, time);
  }''')
p.write_bytes(s.encode())

# 캐릭터 그리기에서도 save/restore를 뺀다.
p = root / "src/web/lib/office/render.ts"
s = p.read_bytes().decode()
rep('''      context.save();
      if (agent.flip) { context.translate(left + w, top); context.scale(-1, 1); context.drawImage(this.variant(agent.look), sx, sy, sw, sh, 0, 0, w, h); }
      else context.drawImage(this.variant(agent.look), sx, sy, sw, sh, left, top, w, h);
      context.restore();
      context.globalAlpha = 1;''', '''      if (agent.flip) {
        context.setTransform(-1, 0, 0, 1, left + w, top);
        context.drawImage(this.variant(agent.look), sx, sy, sw, sh, 0, 0, w, h);
        context.setTransform(1, 0, 0, 1, 0, 0);
      } else context.drawImage(this.variant(agent.look), sx, sy, sw, sh, left, top, w, h);
      context.globalAlpha = 1;''')
p.write_bytes(s.encode())
print("ok")
