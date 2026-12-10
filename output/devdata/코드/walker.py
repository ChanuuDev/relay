import os
from pathlib import Path

class Walker:
    """폴더를 걷는다."""
    def __init__(self, root: str) -> None:
        self.root = Path(root)

    def run(self, limit: int = 100) -> list[str]:
        found = []
        for entry in self.root.rglob("*"):
            if entry.is_file() and len(found) < limit:
                found.append(str(entry))  # 경로를 모은다
        return found

if __name__ == "__main__":
    print(Walker(os.getcwd()).run())
