"""이 저장소에 커밋된 프로젝트 스킬 사본을 scripts/install-skill.ps1이 만드는 모양 그대로 새로 쓴다(커밋하지 않는 도구)."""
import pathlib
import re

HINTS = {"relay-session": "argument-hint: codex|claude|grok|cursor", "relay-memo": "argument-hint: <memo-id|folder-id|query>"}
for name, hint in HINTS.items():
    source = pathlib.Path("skills", name)
    skill = (source / "SKILL.md").read_bytes()
    openai = (source / "agents" / "openai.yaml").read_bytes()
    # Codex(.agents)는 원문 그대로와 agents/openai.yaml, Claude Code(.claude)는 머리에 argument-hint를 더한다.
    codex = pathlib.Path(".agents", "skills", name)
    (codex / "agents").mkdir(parents=True, exist_ok=True)
    (codex / "SKILL.md").write_bytes(skill)
    (codex / "agents" / "openai.yaml").write_bytes(openai)
    claude = pathlib.Path(".claude", "skills", name)
    claude.mkdir(parents=True, exist_ok=True)
    text = skill.decode("utf-8")
    (claude / "SKILL.md").write_bytes(re.sub(r"^---\r?\n", "---\n" + hint + "\n", text, count=1).encode("utf-8"))
    print("refreshed", name)
