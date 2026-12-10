from pathlib import Path
root = Path(__file__).resolve().parents[3]

def patch(rel, pairs):
    p = root / rel
    s = p.read_bytes().decode()
    for old, new in pairs:
        assert s.count(old) == 1, (rel, s.count(old), old[:90])
        s = s.replace(old, new)
    p.write_bytes(s.encode())

# 장면 아래쪽에 그림자가 들어갈 여백
patch("src/web/lib/office/iso.ts", [
('''/** 장면 가장자리 여백 */
const MARGIN = 36;''', '''/** 장면 가장자리 여백 */
const MARGIN = 36;
/** 아래쪽 여백 더하기: 바닥 판 아래로 떨어지는 그림자가 잘리지 않게 한다. */
const DROP = 44;'''),
('''  const height = Math.ceil(2 * MARGIN + WALL_H + (cols + rows) * HALF_H + SLAB_H);''',
 '''  const height = Math.ceil(2 * MARGIN + WALL_H + (cols + rows) * HALF_H + SLAB_H + DROP);'''),
])

patch("src/web/lib/office/world.ts", [
('''  /** 벽 뒤에 가린 캐릭터 실루엣 색 */
  ghost: string;
}''', '''  /** 벽 뒤에 가린 캐릭터 실루엣 색 */
  ghost: string;
  /** 사무실 아래에 까는 배경 그림 주소. 못 받으면 하늘색 그러데이션만 깐다. */
  backdrop?: string;
  /** 배경 위에 떠 있는 사무실이 바닥에 드리우는 그림자 색 */
  drop: string;
}'''),
('''    // 바닥 판 옆면: 아래쪽(+y)과 오른쪽(+x)이 바깥인 칸의 모서리를 판 두께만큼 내려 그린다.
    context.setTransform(1, 0, 0, 1, 0, 0);''', '''    // 떠 있는 사무실의 그림자: 바닥 모양을 아래로 내려 흐리게 깐다. 배경과 사무실이 붙어 보인다.
    context.save();
    context.filter = "blur(14px)";
    context.fillStyle = theme.drop;
    context.setTransform(HALF_W, HALF_H, -HALF_W, HALF_H, ox, oy + SLAB_H + 18);
    context.fill(this.floorClip());
    context.restore();

    // 바닥 판 옆면: 아래쪽(+y)과 오른쪽(+x)이 바깥인 칸의 모서리를 판 두께만큼 내려 그린다.
    context.setTransform(1, 0, 0, 1, 0, 0);'''),
])

patch("src/web/lib/office/render.ts", [
('''/** 장면을 화면 캔버스에 옮긴다. 바깥은 사옥의 하늘색으로 채우고, 줄일 때는 부드럽게, 두 배 넘게 키울 때는 도트를 그대로 키운다. */
export function blit(context: CanvasRenderingContext2D, scene: HTMLCanvasElement, camera: Camera, view: View, theme?: Theme) {
  const { width, height } = scene;
  const scale = fitScale(view, width, height) * camera.zoom;
  const device = scale * view.dpr;
  const { width: canvasWidth, height: canvasHeight } = context.canvas;
  context.setTransform(1, 0, 0, 1, 0, 0);
  if (theme) {
    const sky = context.createLinearGradient(0, 0, 0, canvasHeight);
    sky.addColorStop(0, theme.sky[0]);
    sky.addColorStop(1, theme.sky[1]);
    context.fillStyle = sky;
    context.fillRect(0, 0, canvasWidth, canvasHeight);
    const glow''', '''/** 배경을 화면 가득(cover) 깐다. 확대·이동할 때 사무실보다 덜 움직여(시차) 멀리 있는 풍경처럼 보인다. */
export function drawBackdrop(context: CanvasRenderingContext2D, image: HTMLImageElement, camera: Camera, view: View, width: number, height: number) {
  const { width: canvasWidth, height: canvasHeight } = context.canvas;
  const iw = image.naturalWidth, ih = image.naturalHeight;
  if (!iw || !ih) return;
  // 시차로 밀려도 가장자리가 비지 않게 조금 더 크게 깐다.
  const cover = Math.max(canvasWidth / iw, canvasHeight / ih) * 1.08 * (1 + (camera.zoom - 1) * 0.12);
  const w = iw * cover, h = ih * cover;
  const sceneScale = fitScale(view, width, height) * camera.zoom * view.dpr;
  const shiftX = -(camera.cx - width / 2) * sceneScale * 0.12;
  const shiftY = -(camera.cy - height / 2) * sceneScale * 0.12;
  const x = Math.min(0, Math.max(canvasWidth - w, (canvasWidth - w) / 2 + shiftX));
  const y = Math.min(0, Math.max(canvasHeight - h, (canvasHeight - h) / 2 + shiftY));
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, x, y, w, h);
}

/** 장면을 화면 캔버스에 옮긴다. 바깥은 사옥 배경(없으면 하늘색)으로 채우고, 줄일 때는 부드럽게, 두 배 넘게 키울 때는 도트를 그대로 키운다. */
export function blit(context: CanvasRenderingContext2D, scene: HTMLCanvasElement, camera: Camera, view: View, theme?: Theme, backdrop?: HTMLImageElement | null) {
  const { width, height } = scene;
  const scale = fitScale(view, width, height) * camera.zoom;
  const device = scale * view.dpr;
  const { width: canvasWidth, height: canvasHeight } = context.canvas;
  context.setTransform(1, 0, 0, 1, 0, 0);
  if (theme) {
    const sky = context.createLinearGradient(0, 0, 0, canvasHeight);
    sky.addColorStop(0, theme.sky[0]);
    sky.addColorStop(1, theme.sky[1]);
    context.fillStyle = sky;
    context.fillRect(0, 0, canvasWidth, canvasHeight);
    if (backdrop) drawBackdrop(context, backdrop, camera, view, width, height);
    const glow'''),
])

patch("src/web/components/apps/office-window.tsx", [
('''  const engine = useRef<{ sim: OfficeSim; renderer: OfficeRenderer } | null>(null);''', '''  const engine = useRef<{ sim: OfficeSim; renderer: OfficeRenderer; backdrop: HTMLImageElement | null } | null>(null);'''),
('''    Promise.all([loadImage(plan.kit.atlas), loadImage(plan.kit.floors), loadImage(WORKER_URL), loadImage(BADGE_URL)]).then(([kit, floors, atlas, badges]) => {''', '''    // 배경 그림을 받지 못해도 사무실은 연다(하늘색 그러데이션만 깐다).
    const backdrop = plan.theme.backdrop ? loadImage(plan.theme.backdrop).catch(() => null) : Promise.resolve(null);
    Promise.all([loadImage(plan.kit.atlas), loadImage(plan.kit.floors), loadImage(WORKER_URL), loadImage(BADGE_URL), backdrop]).then(([kit, floors, atlas, badges, backdropImage]) => {'''),
('''        renderer: new OfficeRenderer(world, atlas, SPRITES, SIT_SECONDS, { image: badges, sheet: BADGES }),
      };''', '''        renderer: new OfficeRenderer(world, atlas, SPRITES, SIT_SECONDS, { image: badges, sheet: BADGES }),
        backdrop: backdropImage,
      };'''),
('''      blit(context, current.renderer.scene, camera.current, view.current, current.renderer.theme);''', '''      blit(context, current.renderer.scene, camera.current, view.current, current.renderer.theme, current.backdrop);'''),
])

for name, url, drop in (("night", "/office/backdrop-night.webp?v=1", "rgba(0, 0, 8, 0.6)"),
                        ("birch", "/office/backdrop-birch.webp?v=1", "rgba(96, 72, 40, 0.3)"),
                        ("oak", "/office/backdrop-oak.webp?v=1", "rgba(30, 8, 24, 0.5)")):
    rel = f"src/web/lib/office/map-{name}.ts"
    p = root / rel
    s = p.read_bytes().decode()
    anchor = "  ghost: "
    at = s.index(anchor)
    end = s.index("\n", at) + 1
    s = s[:end] + f'  backdrop: "{url}",\n  drop: "{drop}",\n' + s[end:]
    p.write_bytes(s.encode())
print("ok")
