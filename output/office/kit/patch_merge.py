from pathlib import Path
root = Path(__file__).resolve().parents[3]
p = root / "src/web/lib/office/world.ts"
s = p.read_bytes().decode()

def rep(old, new):
    global s
    assert s.count(old) == 1, (s.count(old), old[:90])
    s = s.replace(old, new)

rep('''  /** 벽·장식·가구를 앞뒤 순서로 한 번 그려 둔 층. 출구 유리문이 열리고 닫힐 때만 다시 그린다. */''',
    '''  /** 바닥 위에 벽·장식·가구를 앞뒤 순서로 한 번 그려 둔 층. 출구 유리문이 열리고 닫힐 때만 다시 그린다. */''')
rep('''  /** 정적인 층을 (다시) 그린다. */
  private paintLayer() {
    const context = this.layer.getContext("2d")!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, this.width, this.height);
    context.imageSmoothingEnabled = false;
    for (const item of sortDrawables(this.statics, this.base)) item.paint(context, 0);''', '''  /** 정적인 층(바닥 + 벽·장식·가구)을 (다시) 그린다. */
  private paintLayer() {
    const context = this.layer.getContext("2d")!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, this.width, this.height);
    context.imageSmoothingEnabled = false;
    context.drawImage(this.floor, 0, 0);
    for (const item of sortDrawables(this.statics, this.base)) item.paint(context, 0);''')

rep('''  /** 정적인 것과 캐릭터를 앞뒤 순서로 그린다: 정적인 층을 깔고, 캐릭터와 그 앞에 와야 할 정적인 것만 앞뒤 순서로 다시 그린다.
   *  near: 출구 유리문 근처에 누가 있는지 */
  drawObjects(context: CanvasRenderingContext2D, agents: readonly Drawable[], time: number, near: (point: Point, radius: number) => boolean) {
    const exit = this.plan.layout.exit ? this.plan.layout.nodes[this.plan.layout.exit] : null;
    this.exitOpen = Boolean(exit && near(exit, HALF_W * 2.4));
    if (this.layerOpen !== this.exitOpen) this.paintLayer();
    context.drawImage(this.layer, 0, 0);
    if (!agents.length) return;
    const front = frontStatics(this.statics, this.base.outs, agents).map((index) => this.statics[index]!);
    for (const item of sortDrawables([...front, ...agents])) item.paint(context, time);
  }''', '''  /** 정적인 층(바닥과 벽·장식·가구)을 깐다. 프레임마다 장면 크기 그림을 한 번만 옮긴다. near: 출구 유리문 근처에 누가 있는지 */
  drawBase(context: CanvasRenderingContext2D, near: (point: Point, radius: number) => boolean) {
    const exit = this.plan.layout.exit ? this.plan.layout.nodes[this.plan.layout.exit] : null;
    this.exitOpen = Boolean(exit && near(exit, HALF_W * 2.4));
    if (this.layerOpen !== this.exitOpen) this.paintLayer();
    context.drawImage(this.layer, 0, 0);
  }

  /** 캐릭터와, 그보다 앞에 와야 할 정적인 것만 앞뒤 순서로 다시 그린다. marks: 바닥에 이미 그린 표시(놓을 칸)처럼
   *  앞의 가구가 덮어야 하는 것. 그리지는 않고 앞의 가구를 다시 그리게만 한다. */
  drawFront(context: CanvasRenderingContext2D, agents: readonly Drawable[], time: number, marks: readonly Drawable[] = []) {
    if (!agents.length && !marks.length) return;
    const front = frontStatics(this.statics, this.base.outs, [...agents, ...marks]).map((index) => this.statics[index]!);
    for (const item of sortDrawables([...front, ...agents])) item.paint(context, time);
  }

  /** 칸 하나를 바닥 표시로 본 앞뒤 가리기용 상자(그리지 않는다) */
  cellMark(cell: readonly [number, number]): Drawable {
    const [x, y] = cell;
    const corners = [this.point(x, y), this.point(x + 1, y), this.point(x + 1, y + 1), this.point(x, y + 1)];
    return {
      box: [x + 0.05, x + 0.95, y + 0.05, y + 0.95], layer: 2, paint: () => {},
      rect: [corners[3]![0] - 8, corners[0]![1] - 8, corners[1]![0] + 8, corners[2]![1] + 8],
    };
  }''')
p.write_bytes(s.encode())

p = root / "src/web/lib/office/render.ts"
s = p.read_bytes().decode()
rep('''    context.clearRect(0, 0, this.scene.width, this.scene.height);
    context.drawImage(this.world.floor, 0, 0);
    if (target) this.world.drawTarget(context, target.cell, target.color, time);
    const raised = (agent: Agent) => agent.mode === "held" || agent.mode === "land";
    const agents = sim.agents();''', '''    const raised = (agent: Agent) => agent.mode === "held" || agent.mode === "land";
    const agents = sim.agents();
    const near = (point: Point, radius: number) => agents.some((agent) => Math.hypot(agent.x - point[0], agent.y - point[1]) < radius);
    // 바닥과 벽·가구를 한 번에 깐다. 장면 바깥(하늘)은 비워 둔다.
    context.clearRect(0, 0, this.scene.width, this.scene.height);
    this.world.drawBase(context, near);
    if (target) this.world.drawTarget(context, target.cell, target.color, time);''')
rep('''    const near = (point: Point, radius: number) => agents.some((agent) => Math.hypot(agent.x - point[0], agent.y - point[1]) < radius);
    this.world.drawObjects(context, standing, time, near);''', '''    this.world.drawFront(context, standing, time, target ? [this.world.cellMark(target.cell)] : []);''')
p.write_bytes(s.encode())
print("ok")
