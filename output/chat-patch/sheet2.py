import json, re, sys
from PIL import Image, ImageDraw
src = open("src/web/lib/office/office-data.ts", encoding="utf-8").read()
layout = json.loads(re.search(r"export const LAYOUT: OfficeLayout = (\{.*?\});\n", src, re.S).group(1))
img = Image.open("src/web/public/office/background.webp").convert("RGB")
seats = [s for z in ("working", "blocked", "handoff") for s in layout["zones"][z]["seats"] if "stand" not in s]
part = int(sys.argv[1])
seats = seats[part * 9:(part + 1) * 9]
W, H, S = 130, 110, 5
cols = 3
rows = (len(seats) + cols - 1) // cols
sheet = Image.new("RGB", (cols * W * S, rows * (H * S + 40)), (0, 0, 0))
for i, seat in enumerate(seats):
    x, y = seat["chair"]
    crop = img.crop((x - W // 2, y - H + 25, x + W // 2, y + 25)).resize((W * S, H * S), Image.NEAREST)
    d = ImageDraw.Draw(crop)
    cx, cy = W // 2 * S, (H - 25) * S
    d.ellipse([cx - 10, cy - 10, cx + 10, cy + 10], outline=(255, 0, 255), width=4)
    c, r = i % cols, i // cols
    sheet.paste(crop, (c * W * S, r * (H * S + 40) + 40))
    ImageDraw.Draw(sheet).text((c * W * S + 10, r * (H * S + 40) + 10), seat["id"], fill=(255, 255, 0))
sheet = sheet.resize((sheet.width // 2, sheet.height // 2), Image.LANCZOS)
sheet.save(f"output/chat-patch/seat-sheet-{part}.png")
print([s["id"] for s in seats])
