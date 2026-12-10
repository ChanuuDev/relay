import json, re
from PIL import Image, ImageDraw
src = open("src/web/lib/office/office-data.ts", encoding="utf-8").read()
layout = json.loads(re.search(r"export const LAYOUT: OfficeLayout = (\{.*?\});\n", src, re.S).group(1))
img = Image.open("src/web/public/office/background.webp").convert("RGB")
seats = [s for z in ("working", "blocked", "handoff") for s in layout["zones"][z]["seats"] if "stand" not in s]
W, H, S = 170, 140, 3
cols = 6
rows = (len(seats) + cols - 1) // cols
sheet = Image.new("RGB", (cols * W * S, rows * (H * S + 30)), (0, 0, 0))
for i, seat in enumerate(seats):
    x, y = seat["chair"]
    crop = img.crop((x - W // 2, y - H + 30, x + W // 2, y + 30)).resize((W * S, H * S), Image.NEAREST)
    d = ImageDraw.Draw(crop)
    cx, cy = W // 2 * S, (H - 30) * S
    d.ellipse([cx - 8, cy - 8, cx + 8, cy + 8], outline=(255, 0, 255), width=3)
    # 오른쪽 위(기본)와 왼쪽 위(flip) 방향 표시
    d.line([cx, cy, cx + 90, cy - 50], fill=(0, 255, 0), width=3)
    d.line([cx, cy, cx - 90, cy - 50], fill=(255, 80, 80), width=3)
    c, r = i % cols, i // cols
    sheet.paste(crop, (c * W * S, r * (H * S + 30) + 30))
    ImageDraw.Draw(sheet).text((c * W * S + 8, r * (H * S + 30) + 8), seat["id"], fill=(255, 255, 0))
sheet.save("output/chat-patch/seat-sheet.png")
print([s["id"] for s in seats])
