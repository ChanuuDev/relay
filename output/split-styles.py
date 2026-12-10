import re
import subprocess

diff = subprocess.run(["git", "diff", "src/web/styles.css"], capture_output=True).stdout.decode("utf-8")
head, *hunks = re.split(r"(?m)^(?=@@ )", diff)
menu = [h for h in hunks if ".menu-item" in h and ".dock" not in h]
assert len(menu) == 2, len(menu)
open("output/styles-menu.patch", "wb").write((head + "".join(menu)).encode("utf-8"))
print("hunks", len(hunks), "menu", len(menu))
