"""Print pixel colours down a column: python column.py x y0 y1 [step]"""
import sys
from PIL import Image

im = Image.open(r"C:\workspace\agent-session-chain\output\office\bg\bg-v1.png").convert("RGB")
x, y0, y1 = map(int, sys.argv[1:4])
step = int(sys.argv[4]) if len(sys.argv) > 4 else 1
for y in range(y0, y1 + 1, step):
    r, g, b = im.getpixel((x, y))
    print(x, y, (r, g, b), "#" * (int((r + g + b) / 3) // 8))
