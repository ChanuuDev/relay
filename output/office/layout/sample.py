import sys
from PIL import Image

im = Image.open(r"C:\workspace\agent-session-chain\output\office\bg\bg-v1.png").convert("RGB")
pts = [tuple(map(int, a.split(","))) for a in sys.argv[1:]]
for x, y in pts:
    print((x, y), im.getpixel((x, y)))
