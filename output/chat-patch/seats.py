import json, re, sys
from PIL import Image, ImageDraw
src = open("src/web/lib/office/office-data.ts", encoding="utf-8").read()
layout = json.loads(re.search(r"export const LAYOUT: OfficeLayout = (\{.*?\});\n", src, re.S).group(1))
img = Image.open("src/web/public/office/background.webp").convert("RGB")
d = ImageDraw.Draw(img)
for zone, z in layout["zones"].items():
    for seat in z["seats"]:
        x, y = seat["chair"]
        ax, ay = layout["nodes"][seat["approach"]]
        d.ellipse([x-5, y-5, x+5, y+5], outline=(255, 0, 255), width=2)
        d.line([x, y, ax, ay], fill=(255, 255, 0), width=1)
        d.text((x+7, y-6), seat["id"], fill=(255, 0, 255))
img.crop((330, 100, 1150, 620)).resize((1640, 1040)).save("output/chat-patch/seats-working.png")
img.crop((40, 380, 420, 640)).resize((1140, 780)).save("output/chat-patch/seats-blocked.png")
img.crop((1180, 460, 1460, 620)).resize((840, 480)).save("output/chat-patch/seats-handoff.png")
