#!/usr/bin/env bash
# 실제 배포 스크립트에 임시 저장소와 모의 Docker, 인증서, 외부 요청을 연결한다.
set -euo pipefail
cd "$(dirname "$0")"
src=$PWD
export RELAY_SERVER_DIR
RELAY_SERVER_DIR=$(mktemp -d)
trap 'rm -rf -- "$RELAY_SERVER_DIR"' EXIT
cd "$RELAY_SERVER_DIR"
mkdir -p tools nginx/conf.d web/releases/old
ln -s releases/old web/current
cp "$src"/render-*.sh .
echo RELAY_DOMAIN=api.example.invalid > .env
echo 'set $relay_api http://relay-api:3000;' > nginx/conf.d/relay.conf
export PATH="$PWD/tools:$PATH"
for tool in sudo sleep; do ln -s /bin/true "tools/$tool"; done
printf '#!/bin/sh\nexit 0\n' > tools/relay
chmod +x tools/relay
cat > tools/docker <<'EOF'
#!/usr/bin/env bash
echo "$*" >> trace
case "$*" in
  login*) cat >/dev/null ;;
  *wget*)
    # 지금 서비스 중인 쪽은 앞서 배포한 빌드를, 새로 띄운 쪽은 이번 빌드를 답한다.
    if grep -q "up -d --no-deps --force-recreate" trace; then
      if [ "$FAULT" = internal ]; then exit 1; fi
      echo "{\"build\":\"$TAG\"}"
    else echo "{\"build\":\"$LIVE\"}"; fi ;;
  *pg_dump*) if [ "$FAULT" = backup ]; then exit 1; fi; echo dump ;;
  *pg_restore*) cat >/dev/null ;;
  *'nginx -s reload'*) grep -h 'set $relay_api ' nginx/conf.d/*.conf >> trace ;;
  *'orker process'*) exit 1 ;;
esac
EOF
cat > tools/curl <<'EOF'
#!/usr/bin/env bash
case "$*" in
  *build.json) [ "$FAULT" != web ] && cat web/current/build.json ;;
  *) [ "$FAULT" != external ] && echo "{\"build\":\"$TAG\"}" ;;
esac
EOF
chmod +x tools/{docker,curl}
DIGEST=sha256:$(printf '%064d' 1)
export LIVE=000000000000
# deploy <새 빌드> <고장> [기대한 운영 빌드] [바꿀 것: both|api|web|kept(서버에 남은 화면)] [DB 변경]
deploy() {
  export TAG=$1 FAULT=$2
  local expect=${3:-$LIVE} what=${4:-both} migrates=${5:-false} image="relay-api@$DIGEST" build=$1
  : > trace
  cp "$src/nginx/relay.conf" nginx/relay.conf.new
  cp "$src/nginx/relay-web.conf" nginx/relay-web.conf.new
  rm -f web.tgz
  local web=-
  if [ "$what" != api ]; then web=$TAG; fi
  if [ "$what" = both ] || [ "$what" = web ]; then echo "\"$TAG\"" > build.json; tar -czf web.tgz build.json; fi
  if [ "$what" = web ] || [ "$what" = kept ]; then image=-; build=-; fi
  printf '\nweb.example.invalid\n\n' | bash "$src/deploy-remote.sh" "$image" test "$build" "$expect" "$migrates" "$web" || return 1
  if [ "$image" != - ]; then LIVE=$TAG; fi
}
deploy aaaaaaaaaaaa ok
grep -qx COMPOSE_PROFILES=green .env
grep -qx "RELAY_API_IMAGE=relay-api@$DIGEST" .env
grep -q 'stop -t 30 relay-api$' trace
grep -q aaaaaaaaaaaa web/builds/v/aaaaaaaaaaaa/build.json
for fault in internal external web; do
  if deploy bbbbbbbbbbbb "$fault"; then exit 1; fi
  grep -qx COMPOSE_PROFILES=green .env
  grep -q aaaaaaaaaaaa web/current/build.json
  grep -q aaaaaaaaaaaa web/builds/v/aaaaaaaaaaaa/build.json
  for conf in relay relay-web; do grep -q 'http://relay-api-green:3000' "nginx/conf.d/$conf.conf"; done
  if grep -q 'stop -t 30 relay-api-green' trace; then exit 1; fi
done
# 후보를 확인한 뒤 운영이 바뀌었거나 digest가 없으면 아무것도 바꾸지 않는다.
if deploy bbbbbbbbbbbb ok 999999999999; then exit 1; fi
if grep -Eq 'pull|up -d|reload' trace; then exit 1; fi
: > trace; rm -f web.tgz
if printf '\n\n\n' | bash "$src/deploy-remote.sh" relay-api:latest test bbbbbbbbbbbb - false; then exit 1; fi
[ ! -s trace ]
# 새 DB 변경이 있으면 백업을 받은 뒤에만 새 컨테이너를 띄운다.
if deploy bbbbbbbbbbbb backup "$LIVE" both true; then exit 1; fi
if grep -q 'force-recreate' trace; then exit 1; fi
deploy cccccccccccc ok "$LIVE" both true
[ "$(grep -n pg_dump trace | cut -d: -f1 | head -1)" -lt "$(grep -n force-recreate trace | cut -d: -f1 | head -1)" ]
[ -s backups/relay-before-cccccccccccc.dump ]
grep -qx COMPOSE_PROFILES=blue .env
grep -q cccccccccccc web/current/build.json
grep -q 'stop -t 30 relay-api-green' trace
# 화면만 바꾸는 공개는 API 컨테이너를, API만 바꾸는 긴급 패치는 화면을 건드리지 않는다.
deploy dddddddddddd ok "$LIVE" web
grep -qx COMPOSE_PROFILES=blue .env
grep -q dddddddddddd web/current/build.json
if grep -Eq 'pull|force-recreate|stop -t 30' trace; then exit 1; fi
# 앞 화면을 쓰는 탭은 제 빌드의 파일을 계속 받는다.
grep -q cccccccccccc web/builds/v/cccccccccccc/build.json
deploy eeeeeeeeeeee ok "$LIVE" api
grep -qx COMPOSE_PROFILES=green .env
grep -q dddddddddddd web/current/build.json
# 철회하면 서버에 남아 있는 앞 화면으로 돌아간다. 남아 있지 않은 화면이면 아무것도 바꾸지 않는다.
deploy cccccccccccc ok "$LIVE" kept
grep -q cccccccccccc web/current/build.json
if deploy 999999999999 ok "$LIVE" kept; then exit 1; fi
grep -q cccccccccccc web/current/build.json
# 화면은 지금 것과 앞 둘만 남기고, 지운 화면의 자리는 함께 없앤다.
for next in 111111111111 222222222222 333333333333; do deploy "$next" ok "$LIVE" web; done
grep -q 111111111111 web/builds/v/111111111111/build.json
[ ! -e web/builds/v/aaaaaaaaaaaa ] && [ ! -L web/builds/v/aaaaaaaaaaaa ]
[ "$(find web/builds/v -xtype l | wc -l)" = 0 ]
echo 'Blue-Green 전환, 내부·외부·화면 검사 실패 복구, 기준이 바뀐 공개 거절, DB 백업, 일부 구성만 바꾸기, 남은 화면으로 되돌리기, 빌드별 화면 자리 통과'
