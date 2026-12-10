import pathlib
import sys

root = pathlib.Path(sys.argv[1])
here = pathlib.Path(__file__).parent
path = root / "tests" / "office.test.ts"
s = path.read_bytes().decode("utf-8")


def rep(old, new):
    global s
    if s.count(old) != 1:
        raise SystemExit(f"match count {s.count(old)}: {old[:70]!r}")
    s = s.replace(old, new)


rep(
    'import { CHAT_LINE_SECONDS, HOME_SECONDS, HURRY, LINGER_MS, OfficeSim, WALK_SPEED, type OfficeSession } from "../src/web/lib/office/sim";',
    'import { CHAT_GAP, HOME_SECONDS, HURRY, LINGER_MS, OfficeSim, WALK_SPEED, type Agent, type OfficeSession, type Talk } from "../src/web/lib/office/sim";\n'
    'import { agentName, CHAT_TAIL, fits, LINE_GAP, lineSeconds, pickScript, resolveLines, SCRIPTS, speaks, taskName, timeline, type ChatContext, type Cond } from "../src/web/lib/office/chat";',
)
rep(
    "const run = (sim: OfficeSim, seconds: number) => { for (let t = 0; t < seconds; t += 0.05) sim.step(0.05); };\n",
    (here / "helpers.ts").read_bytes().decode("utf-8"),
)
start = s.index('  test("idle agents in the hall now and then walk up to a colleague')
end = s.index('  test("lobby agents do not stand still')
s = s[:start] + (here / "new_tests.ts").read_bytes().decode("utf-8") + "\n" + s[end:]
rep("a finished session that ended waits in the lobby for ten minutes", "a finished session that ended waits in the lobby for a minute")
rep("    // 10분이 지나면 스스로", "    // 1분이 지나면 스스로")
s = s.rstrip("\n") + "\n" + (here / "chat_tests.ts").read_bytes().decode("utf-8")
path.write_bytes(s.encode("utf-8"))
print("ok")
