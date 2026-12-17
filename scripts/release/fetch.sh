#!/usr/bin/env bash
# 운영 목록과 고른 후보를 받는다(release.yml의 plan·apply가 부른다). files를 주면 후보의 파일까지 받는다.
set -euo pipefail
gh release download production --pattern releases.json --output releases.json --clobber 2>/dev/null || rm -f releases.json
if [ ! -f releases.json ]; then
  # 아직 공개한 적이 없다. 기준이 되는 지금 운영 이미지의 digest를 그 커밋의 태그에서 찾는다.
  image="ghcr.io/$(echo "$GITHUB_REPOSITORY_OWNER" | tr '[:upper:]' '[:lower:]')/relay-api"
  printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin >/dev/null
  digest=$(docker buildx imagetools inspect "$image:$(jq -r .components.api.build scripts/release/baseline.json)" --format '{{.Manifest.Digest}}')
  echo "RELAY_BASELINE_API_DIGEST=$digest" >> "$GITHUB_ENV"
fi
[ "$ACTION" = publish ] || exit 0
[[ "$CANDIDATE" =~ ^c-([0-9]+\.[0-9]+\.[0-9]+)-[0-9a-f]{12}-[0-9]+$ ]] || { echo "후보 ID의 형식이 아닙니다."; exit 1; }
# 파일까지 공개하고 끊긴 시도를 다시 돌리면 후보가 이미 v<버전>으로 옮겨져 있다.
tag=$CANDIDATE
gh release view "$tag" --json tagName >/dev/null 2>&1 || tag="v${BASH_REMATCH[1]}"
mkdir -p candidate
if [ "${1:-}" = files ]; then gh release download "$tag" --dir candidate --clobber
else gh release download "$tag" --dir candidate --clobber --pattern candidate.json --pattern 'verification-*.json'; fi
[ "$(jq -r .id candidate/candidate.json)" = "$CANDIDATE" ] || { echo "고른 후보가 아닌 파일입니다."; exit 1; }
echo "CANDIDATE_TAG=$tag" >> "$GITHUB_ENV"
