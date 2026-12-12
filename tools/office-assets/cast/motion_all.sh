#!/bin/bash
# Run motion.sh for every subject, a few at a time. Usage: motion_all.sh [version] [only...]
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
WORK_ROOT="${OFFICE_ASSETS_WORK_DIR:-$REPO_ROOT/.local/office-work}"
cd "$WORK_ROOT/cast" || exit 1
VERSION="${1:-v1}"; shift || true
ONLY="$*"
export SCRIPT_DIR VERSION ONLY CONC="${CONC:-2}"
{ for d in pets/*/ avatars/*/; do echo "$(dirname "$d") $(basename "$d")"; done; } | while read -r kind key; do
  if [ -z "$ONLY" ] || echo " $ONLY " | grep -q " $key "; then echo "$kind $key"; fi
done | xargs -P "${PARALLEL:-5}" -L 1 bash -c 'bash "$SCRIPT_DIR/motion.sh" "$0" "$1" "$VERSION"'
echo MOTION_ALL_DONE
