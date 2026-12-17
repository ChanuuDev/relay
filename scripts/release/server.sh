#!/usr/bin/env bash
# 공개 작업(release.yml)이 운영 서버에 손대는 자리는 여기뿐이다. 접속 정보는 환경 변수(비밀)로만 받고 출력하지 않는다.
#   server.sh deploy <web.tgz|->   API_IMAGE·API_BUILD·EXPECT_BUILD·MIGRATES·WEB_BUILD를 환경 변수로 받아 서버를 바꾼다
#   server.sh index <releases.json> 서명한 운영 목록을 브라우저 모드 화면 옆에 둔다
#   server.sh verify <server-check.mjs> 최근 백업을 일회용 DB에 풀어 API_IMAGE를 견준다. 운영 서비스와 자료는 바꾸지 않는다
set -euo pipefail
action="${1:?action}" file="${2:?file}"
: "${DEPLOY_HOST:?}" "${DEPLOY_USER:?}" "${DEPLOY_KEY:?}"
mkdir -p ~/.ssh
key="$HOME/.ssh/deploy_key"
trap 'rm -f "$key"' EXIT
(umask 077; printf '%s\n' "$DEPLOY_KEY" > "$key")
ssh-keyscan -H "$DEPLOY_HOST" >> ~/.ssh/known_hosts 2>/dev/null
to="$DEPLOY_USER@$DEPLOY_HOST"
put() { local dest="${!#}"; scp -q -i "$key" "${@:1:$#-1}" "$to:$dest"; }
run() { ssh -i "$key" "$to" "$@"; }

case "$action" in
  deploy)
    put deploy/compose.yml deploy/backup.sh deploy/deploy-remote.sh deploy/relay.sh deploy/install-cli.sh deploy/render-nginx.sh deploy/render-web-nginx.sh /srv/relay/
    put deploy/nginx/conf.d/00-limits.conf deploy/nginx/conf.d/default.conf /srv/relay/nginx/conf.d/
    put deploy/nginx/relay.conf /srv/relay/nginx/relay.conf.new
    put deploy/nginx/relay-web.conf /srv/relay/nginx/relay-web.conf.new
    put deploy/nginx/relay-web.http.conf /srv/relay/nginx/relay-web.http.conf.new
    # 앞선 시도가 남긴 화면 묶음이 이번 공개에 섞이지 않게 먼저 지운다.
    run rm -f /srv/relay/web.tgz
    if [ "$file" != - ]; then put "$file" /srv/relay/web.tgz; fi
    # 스크립트는 파일로 두고 stdin으로는 토큰·화면 도메인·공휴일 API 인증키 세 줄만 보낸다(docker 명령이 stdin을 삼키지 않게).
    printf '%s\n%s\n%s\n' "${REGISTRY_TOKEN:-}" "${RELAY_WEB_DOMAIN:-}" "${HOLIDAY_API_KEY:-}" \
      | run bash /srv/relay/deploy-remote.sh "$API_IMAGE" "$ACTOR" "$API_BUILD" "$EXPECT_BUILD" "$MIGRATES" "$WEB_BUILD"
    ;;
  index)
    put "$file" /srv/relay/web/releases.json.next
    run 'chmod 644 /srv/relay/web/releases.json.next && mv -f /srv/relay/web/releases.json.next /srv/relay/web/releases.json'
    ;;
  verify)
    put deploy/verify-upgrade.sh /srv/relay/verify-upgrade.sh
    run bash /srv/relay/verify-upgrade.sh - "$API_IMAGE" "$EXPECT_BUILD" < "$file"
    ;;
  *) exit 2 ;;
esac
