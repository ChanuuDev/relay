#!/bin/bash
# Draw every base still (avatars and pets) with codex, a few at a time. Usage: gen_bases.sh [version] [only...]
SG="${SPRITE_GEN:-$HOME/.claude/skills/sprite-gen/.venv/Scripts/sprite-gen.exe}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -W)"
REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd -W)"
WORK_ROOT="${OFFICE_ASSETS_WORK_DIR:-$REPO_ROOT/.local/office-work}"
WORK_DIR="$WORK_ROOT/cast"
cd "$WORK_DIR" || exit 1
HERE="$(pwd -W)"
REF="${OFFICE_STYLE_REF:-$SCRIPT_DIR/../sources/char/base-v3.png}"
VERSION="${1:-v1}"; shift || true
ONLY="$*"

one() {
  kind="$1"; key="$2"
  dir="$kind/$key"
  [ -n "$ONLY" ] && ! echo " $ONLY " | grep -q " $key " && return 0
  [ -f "$dir/base-$VERSION.png" ] && return 0
  extra=()
  [ "$kind" = pets ] && extra=(--body-plan quadruped)
  "$SG" gen --provider codex --model gpt-6.1-sol --prompt-file "$HERE/$dir/base-prompt.txt" --ref "$REF" \
    --direction front_diagonal --facing right "${extra[@]}" --transparent --chroma-key green \
    --out "$HERE/$dir/base-$VERSION.png" --report "$HERE/$dir/base-$VERSION.json" > "$dir/base-$VERSION.log" 2>&1
  echo "$key $? $(date +%T)"
}
export -f one
export SG HERE REF VERSION ONLY

{ for d in avatars/*/; do echo "avatars $(basename "$d")"; done; for d in pets/*/; do echo "pets $(basename "$d")"; done; } \
  | xargs -P 6 -L 1 bash -c 'one "$0" "$1"'
echo BASES_DONE
