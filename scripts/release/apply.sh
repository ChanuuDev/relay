#!/usr/bin/env bash
# 운영을 바꾸는 순서(release.yml의 apply가 부른다). 목록을 올리기 전에 끊겼으면 같은 입력으로 다시 돌리면 이어서 끝나고,
# 목록까지 올라갔으면 match가 서버를 그 목록에 맞춘다.
set -euo pipefail
image="ghcr.io/$(echo "$GITHUB_REPOSITORY_OWNER" | tr '[:upper:]' '[:lower:]')/relay-api"
facts=$(mktemp)
tell() { echo "$1" | tee -a "$GITHUB_STEP_SUMMARY"; }
promote() { : > "$facts"; GITHUB_OUTPUT="$facts" bun scripts/release/promote.ts "$@"; }
fact() { sed -n "s/^$1=//p" "$facts" | tail -n 1; }

upload_index() {
  mkdir -p upload
  cp next.json upload/releases.json
  if ! gh release view production --json tagName >/dev/null 2>&1; then
    gh release create production --prerelease --target "$GITHUB_SHA" --title "운영 목록" --notes "Relay가 업데이트를 확인할 때 읽는 서명된 목록입니다. 설치 파일은 각 버전의 릴리스에 있습니다."
  fi
  gh release upload production upload/releases.json --clobber
}

# 서버를 목록(파일)의 지금 운영에 맞춘다.
match_server() {
  promote server --index "$1"
  local web=-
  if gh release download "v$(fact web_version)" --pattern web.tgz --dir match --clobber 2>/dev/null; then web=match/web.tgz; fi
  API_IMAGE="$image@$(fact digest)" API_BUILD=$(fact api_build) EXPECT_BUILD=- MIGRATES=false WEB_BUILD=$(fact web_build) bash scripts/release/server.sh deploy "$web"
}

case "$1" in
  publish)
    promote plan --candidate candidate --index releases.json --expected "$EXPECTED" --scope "$SCOPE" --reason "$REASON"
    scope=$(fact scope) version=$(fact version) commit=$(fact commit)
    api_image=- api_build=- web=- web_build=-
    case ",$scope," in *,api,*) api_image="$image@$(fact digest)"; api_build=$(fact api_build) ;; esac
    case ",$scope," in *,web,*) web=candidate/web.tgz; web_build=$(fact web_build) ;; esac
    expect=$(fact current_api_build) migrates=$(fact migrates)
    promote files --candidate candidate --index releases.json --scope "$scope"
    # 서명까지 되는 것을 본 뒤에 서버를 바꾼다. 서명하지 못하면 아무것도 바뀌지 않은 채 멈춘다.
    promote publish --candidate candidate --index releases.json --expected "$EXPECTED" --scope "$scope" --reason "$REASON" --out next.json
    if [ "$api_image$web" != -- ]; then
      API_IMAGE=$api_image API_BUILD=$api_build EXPECT_BUILD=$expect MIGRATES=$migrates WEB_BUILD=$web_build bash scripts/release/server.sh deploy "$web"
      tell "서버 반영 완료 · API $api_build · 화면 $web_build"
    fi
    if [ "$CANDIDATE_TAG" = "$CANDIDATE" ]; then
      # 이번에 바꾸지 않는 구성의 파일은 공개하지 않는다.
      jq -r --arg scope "$scope" '($scope | split(",")) as $s | .components | to_entries[] | select(.key as $k | $s | index($k) | not) | .value.files[]?.name' candidate/candidate.json \
        | while read -r name; do gh release delete-asset "$CANDIDATE" "$name" --yes; done
      jq -r '(.notes[] | "- " + .), "", "후보 " + .id' candidate/candidate.json > notes.md
      gh release edit "$CANDIDATE" --tag "v$version" --target "$commit" --title "Relay $version" --notes-file notes.md --draft=false --latest
    fi
    upload_index
    bash scripts/release/server.sh index next.json
    tell "운영 $version 공개 · 바꾼 구성 $scope"
    ;;
  withdraw)
    promote withdraw --release "$RELEASE" --reason "$REASON" --index releases.json --out next.json
    # 새 설치를 먼저 막는다. 내려받는 중인 기기도 바꾸기 직전에 이 목록을 다시 본다.
    upload_index
    bash scripts/release/server.sh index next.json
    tell "$RELEASE 철회 · 지금 운영 $(fact current)"
    match_server next.json
    tell "서버를 직전 운영으로 되돌렸습니다."
    ;;
  match)
    [ -f releases.json ] || { echo "아직 공개한 운영 목록이 없습니다."; exit 1; }
    match_server releases.json
    cp releases.json next.json
    bash scripts/release/server.sh index next.json
    tell "서버를 운영 $(fact version)에 맞췄습니다."
    ;;
  *) exit 2 ;;
esac
