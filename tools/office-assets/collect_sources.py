"""Copy the build inputs of newly generated art from the work directory into the tracked sources/ folder.

Only the files build_cast.py and build_kit.py read are copied: extracted frames, the cut-out sheets and the texture sheet.
Raw generations, logs and previews stay behind. Files already in sources/ are kept unless the work directory has a newer
drawing of the same name.

Usage: collect_sources.py [--work-dir <root holding cast/ and kit/>]
"""
import shutil
import sys
from pathlib import Path

from paths import pop_work_dir_arg, resolve_source_dir, resolve_work_dir

PATTERNS = {
    "cast": ["avatars/*/run1/frames/*/*/frame-[0-9].png", "pets/*/run1/frames/*/*/frame-[0-9].png"],
    "kit": ["*/*_cut.png", "*/textures.png"],
}


def main():
    cli, _ = pop_work_dir_arg(sys.argv[1:])
    copied = same = 0
    for kind, patterns in PATTERNS.items():
        work = Path(cli).expanduser().resolve() / kind if cli else resolve_work_dir(kind)
        for source in sorted(path for pattern in patterns for path in work.glob(pattern)):
            target = resolve_source_dir(kind) / source.relative_to(work)
            if target.exists() and target.read_bytes() == source.read_bytes():
                same += 1
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
            copied += 1
    print(f"copied {copied}, unchanged {same}")


if __name__ == "__main__":
    main()
