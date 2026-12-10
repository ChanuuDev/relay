import json, pathlib
p = pathlib.Path("server/drizzle/meta/_journal.json")
raw = p.read_bytes().decode("utf-8")
crlf = "\r\n" in raw
data = json.loads(raw)
data["entries"].append({"idx": 1, "version": "7", "when": 1793923200000, "tag": "0001_note_images", "breakpoints": True})
out = json.dumps(data, indent=2) + "\n"
if crlf: out = out.replace("\n", "\r\n")
p.write_bytes(out.encode("utf-8"))
