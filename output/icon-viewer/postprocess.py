"""Codex가 만든 1024px 아이콘을 Dock용 256px PNG로 다듬는다(다른 타일형 아이콘과 같은 11–245px, 아래쪽 그림자)."""
from PIL import Image, ImageFilter
import numpy as np

src = Image.open("viewer.png").convert("RGBA")
rgb = src.convert("RGB")
alpha = src.getchannel("A")
# 모양: 알파 200 이상을 안쪽으로 4px 깎아 번짐·어두운 테두리를 없앤다.
mask = alpha.point(lambda a: 255 if a > 200 else 0)
mask = mask.filter(ImageFilter.MinFilter(9))
mask = mask.filter(ImageFilter.GaussianBlur(0.8))
# 바깥 색을 안쪽 이웃 색으로 번져 채워 반투명 가장자리가 검정과 섞이지 않게 한다.
arr = np.array(rgb).astype(np.float32)
m = (np.array(mask) > 128)
for _ in range(6):
    blurred = np.array(Image.fromarray(arr.astype(np.uint8)).filter(ImageFilter.BoxBlur(3))).astype(np.float32)
    arr[~m] = blurred[~m]
    m = np.array(Image.fromarray(m.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(7))) > 128
rgb = Image.fromarray(arr.astype(np.uint8))
rgb.putalpha(mask)
# 타일 범위를 재서 256px 캔버스의 11–245px에 맞춘다.
box = mask.getbbox()
tile = rgb.crop(box)
size = 234
w, h = tile.size
scale = size / max(w, h)
tile = tile.convert("RGBa").resize((round(w * scale), round(h * scale)), Image.LANCZOS).convert("RGBA")
canvas = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
x = (256 - tile.width) // 2
y = (256 - tile.height) // 2
# 그림자: 아래로 6px, 흐림 3, 26%
shadow = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
shadow_alpha = Image.new("L", (256, 256), 0)
shadow_alpha.paste(tile.getchannel("A"), (x, y + 6))
shadow_alpha = shadow_alpha.filter(ImageFilter.GaussianBlur(3)).point(lambda a: int(a * 0.26))
shadow.putalpha(shadow_alpha)
canvas = Image.alpha_composite(canvas, shadow)
canvas.alpha_composite(tile, (x, y))
canvas.save("viewer-256.png")
print("saved", canvas.size, box)
