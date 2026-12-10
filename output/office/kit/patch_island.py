from pathlib import Path
root = Path(__file__).resolve().parents[3]

def patch(rel, pairs):
    p = root / rel
    s = p.read_bytes().decode()
    for old, new in pairs:
        assert s.count(old) == 1, (rel, s.count(old), old[:90])
        s = s.replace(old, new)
    p.write_bytes(s.encode())

patch("src/web/lib/office/iso.ts", [
('''  /** 벽에 붙이는 장식(창·문·화이트보드…). span칸 길이이고 기준점은 첫 조각의 시작 꼭짓점 바닥이다. */
  decor: Record<string, { n: KitSprite; w: KitSprite; span: number }>;
}''', '''  /** 벽에 붙이는 장식(창·문·화이트보드…). span칸 길이이고 기준점은 첫 조각의 시작 꼭짓점 바닥이다. */
  decor: Record<string, { n: KitSprite; w: KitSprite; span: number }>;
  /** 떠 있는 섬의 옆면 띠(왼쪽·오른쪽으로 이음매 없이 되풀이). 있으면 바닥 판 옆면 대신 그린다. */
  edge?: KitSprite;
}'''),
(''' * W 벽, G 유리 칸막이, L 낮은 벽, D 문 없는 출입구(위에 인방), d 유리 칸막이의 출입구, O 트인 통로(기둥만), o 낮은 벽의 트인 통로,''',
 ''' * W 벽, Y 나무 판벽, G 유리 칸막이, L 낮은 벽, D 문 없는 출입구(위에 인방), B 나무 판벽의 출입구, d 유리 칸막이의 출입구, O 트인 통로(기둥만), o 낮은 벽의 트인 통로,'''),
('''  W: { kind: "wall", post: "wall", pass: false },''', '''  W: { kind: "wall", post: "wall", pass: false },
  Y: { kind: "wood", post: "wood", pass: false },
  B: { kind: "woodHeader", post: "wood", pass: true },'''),
('''    const rank = (value: string) => ["low", "glass", "wall"].indexOf(value);''', '''    const rank = (value: string) => ["low", "glass", "wood", "wall"].indexOf(value);'''),
])

patch("src/web/lib/office/world.ts", [
# 깔개는 바닥 층에 그린다(정적 목록에서 뺀다)
('''    for (const item of plan.items) list.push(this.itemDrawable(item));
    return list;''', '''    // 바닥 깔개(러그)는 바닥 층에 그렸으므로 앞뒤를 가릴 필요가 없다.
    for (const item of plan.items) if (!item.item.floor) list.push(this.itemDrawable(item));
    return list;'''),
('''      list.push({ box, layer: 0, solid: wall.kind === "wall" || wall.kind === "header", rect''', '''      list.push({ box, layer: 0, solid: wall.kind === "wall" || wall.kind === "header" || wall.kind === "wood" || wall.kind === "woodHeader", rect'''),
('''layer: 0, solid: post.kind === "wall", rect''', '''layer: 0, solid: post.kind === "wall" || post.kind === "wood", rect'''),
('''    // 바닥 판 옆면: 아래쪽(+y)과 오른쪽(+x)이 바깥인 칸의 모서리를 판 두께만큼 내려 그린다.
    context.setTransform(1, 0, 0, 1, 0, 0);
    for (let y = 0; y < grid.rows; y++) for (let x = 0; x < grid.cols; x++) {
      if (!cellOf(x, y)) continue;
      if (!cellOf(x, y + 1)) this.slabFace(context, this.point(x, y + 1), this.point(x + 1, y + 1), theme.slab[0]);
      if (!cellOf(x + 1, y)) this.slabFace(context, this.point(x + 1, y + 1), this.point(x + 1, y), theme.slab[1]);
    }''', '''    // 바닥 판 옆면: 아래쪽(+y)과 오른쪽(+x)이 바깥인 칸의 모서리를 판 두께만큼 내려 그린다.
    // 섬 옆면 띠가 있으면(자작나무 사옥) 이끼·흙·늘어진 뿌리 띠를 모서리를 따라 기울여 잇는다.
    context.setTransform(1, 0, 0, 1, 0, 0);
    const edge = kit.edge ? this.edgePattern(context, kit.edge) : null;
    for (let y = 0; y < grid.rows; y++) for (let x = 0; x < grid.cols; x++) {
      if (!cellOf(x, y)) continue;
      if (!cellOf(x, y + 1)) {
        if (edge) this.edgeFace(context, edge, this.point(x, y + 1), this.point(x + 1, y + 1), this.point(0, y + 1), 0.5, 0.94);
        else this.slabFace(context, this.point(x, y + 1), this.point(x + 1, y + 1), theme.slab[0]);
      }
      if (!cellOf(x + 1, y)) {
        if (edge) this.edgeFace(context, edge, this.point(x + 1, y + 1), this.point(x + 1, y), this.point(x + 1, 0), -0.5, 0.8);
        else this.slabFace(context, this.point(x + 1, y + 1), this.point(x + 1, y), theme.slab[1]);
      }
    }'''),
('''    // 벽 아래 그늘: 벽 양쪽 바닥으로 번지는 그러데이션. 바닥이 있는 칸 밖으로는 새지 않게 자른다.''', '''    // 바닥 깔개(러그): 재질·칸 선 위, 벽·가구 그늘 아래에 깐다. 사람이 밟고 지나간다.
    context.setTransform(1, 0, 0, 1, 0, 0);
    for (const item of plan.items) {
      if (!item.item.floor) continue;
      const [x, y] = this.point(item.x, item.y);
      this.blitSprite(context, item.item, x, y, item.flip);
    }
    iso();

    // 벽 아래 그늘: 벽 양쪽 바닥으로 번지는 그러데이션. 바닥이 있는 칸 밖으로는 새지 않게 자른다.'''),
('''  private slabFace(context: CanvasRenderingContext2D, a: Point, b: Point, color: string) {''', '''  /** 섬 옆면 띠를 무늬로 만든다(가로로만 되풀이). */
  private edgePattern(context: CanvasRenderingContext2D, sprite: KitSprite) {
    const [sx, sy, sw, sh] = sprite.r;
    const strip = document.createElement("canvas");
    strip.width = sw; strip.height = sh;
    strip.getContext("2d")!.drawImage(this.atlas, sx, sy, sw, sh, 0, 0, sw, sh);
    return { pattern: context.createPattern(strip, "repeat-x")!, height: sh, lift: sprite.a[1] };
  }

  /** 섬 옆면 한 칸: a→b 모서리 아래로 띠를 기울여 붙인다. origin은 그 모서리 줄의 기준점(띠가 줄을 따라 끊김 없이 이어진다), shade는 면 밝기 */
  private edgeFace(context: CanvasRenderingContext2D, edge: { pattern: CanvasPattern; height: number; lift: number }, a: Point, b: Point, origin: Point, slope: number, shade: number) {
    const top = edge.lift;
    edge.pattern.setTransform(new DOMMatrix([1, slope, 0, 1, origin[0], origin[1] - top]));
    context.save();
    context.fillStyle = edge.pattern;
    context.beginPath();
    context.moveTo(a[0], a[1] - top);
    context.lineTo(b[0], b[1] - top);
    context.lineTo(b[0], b[1] - top + edge.height);
    context.lineTo(a[0], a[1] - top + edge.height);
    context.closePath();
    context.fill();
    if (shade < 1) { context.globalCompositeOperation = "source-atop"; context.fillStyle = `rgba(0, 0, 0, ${1 - shade})`; context.fill(); }
    context.restore();
  }

  private slabFace(context: CanvasRenderingContext2D, a: Point, b: Point, color: string) {'''),
])
print("ok")
