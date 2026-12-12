"""Shared repository, source and work-directory resolution for office asset scripts.

Build inputs (what build_cast.py and build_kit.py read) are tracked in tools/office-assets/sources/<kind>, so a fresh
clone can rebuild the atlases. Generation scripts draw into an untracked work directory; collect_sources.py copies
the inputs a build needs from there into sources/.

Work directory resolution order:
1. CLI flag: --work-dir <path> (or --work-dir=<path>)
2. Environment variable: OFFICE_ASSETS_WORK_DIR (points to the root containing cast/, kit/, char/)
3. Default: <repo>/.local/office-work/<kind>
"""
from __future__ import annotations

import os
from pathlib import Path


def find_repo_root(start: str | Path) -> Path:
    current = Path(start).resolve()
    if current.is_file():
        current = current.parent
    for candidate in (current, *current.parents):
        if (candidate / "package.json").is_file() and (candidate / "src" / "web").is_dir():
            return candidate
    raise RuntimeError(f"Could not locate Relay repository root from {start}")


def pop_work_dir_arg(argv: list[str]) -> tuple[str | None, list[str]]:
    work_dir: str | None = None
    rest: list[str] = []
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--work-dir":
            if i + 1 >= len(argv):
                raise ValueError("--work-dir requires a path argument")
            work_dir = argv[i + 1]
            i += 2
            continue
        if arg.startswith("--work-dir="):
            work_dir = arg.split("=", 1)[1]
            i += 1
            continue
        rest.append(arg)
        i += 1
    return work_dir, rest


def resolve_work_dir(kind: str, cli_work_dir: str | None = None, start: str | Path = __file__) -> Path:
    if cli_work_dir:
        return Path(cli_work_dir).expanduser().resolve()
    env_root = os.environ.get("OFFICE_ASSETS_WORK_DIR", "").strip()
    if env_root:
        root = Path(env_root).expanduser().resolve()
        return root if root.name == kind else root / kind
    return find_repo_root(start) / ".local" / "office-work" / kind


def resolve_source_dir(kind: str, cli_work_dir: str | None = None) -> Path:
    """Where a build reads its inputs: the tracked sources, or the folder given with --work-dir."""
    if cli_work_dir:
        return Path(cli_work_dir).expanduser().resolve()
    return Path(__file__).resolve().parent / "sources" / kind
