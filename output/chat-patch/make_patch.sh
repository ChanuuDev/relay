#!/usr/bin/env bash
# 이 세션의 변경만 HEAD 기준 패치로 만든다(같은 작업 트리의 다른 세션 변경은 뺀다).
set -euo pipefail
cd /c/workspace/agent-session-chain
out=output/chat-patch/mine.patch
git diff HEAD -- src/web/lib/office/sim.ts src/web/lib/office/render.ts tests/office.test.ts tests/office.spec.ts README.md src/web/DESIGN.md > "$out"
git diff --no-index -- /dev/null src/web/lib/office/chat.ts >> "$out" || true
# office-window.tsx는 토스트 문구 한 줄만: HEAD 판에 그 한 줄만 바꾼 판과 비교한다.
tmp=$(mktemp -d)
mkdir -p "$tmp/a/src/web/components/apps" "$tmp/b/src/web/components/apps"
git show HEAD:src/web/components/apps/office-window.tsx > "$tmp/a/src/web/components/apps/office-window.tsx"
sed 's/로비로 갑니다\. 10분 뒤 퇴근합니다\./로비로 갑니다. 1분 뒤 퇴근합니다./' "$tmp/a/src/web/components/apps/office-window.tsx" > "$tmp/b/src/web/components/apps/office-window.tsx"
(cd "$tmp" && git diff --no-index -- a/src/web/components/apps/office-window.tsx b/src/web/components/apps/office-window.tsx) >> "$out" || true
rm -rf "$tmp"
grep -c '^diff --git' "$out"
