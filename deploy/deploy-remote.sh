#!/usr/bin/env bash
# 서버에서 공개 작업(release.yml)이 부른다: 첫 줄로 GHCR 토큰을, 둘째 줄로 브라우저 모드 화면 도메인(없으면 빈 줄)을, 셋째 줄로 공휴일 API 인증키(없으면 빈 줄)를
# stdin에서 읽고, 승인한 후보의 이미지와 화면으로 바꾼다.
#   printf '%s\n%s\n%s\n' "$TOKEN" "$WEB_DOMAIN" "$HOLIDAY_KEY" | bash /srv/relay/deploy-remote.sh <이미지@sha256:…|-> <github actor> <API 빌드|-> <지금 운영이어야 하는 API 빌드|-> <새 DB 변경 true|false> <화면 빌드|->
# 이미지가 -이면 API는 그대로 두고 화면만, 화면 빌드가 -이면 화면은 그대로 두고 API만 바꾼다.
# 화면은 올려 둔 web.tgz를 쓰고, 없으면 앞서 공개해 서버에 남아 있는 같은 빌드로 되돌린다.
# 이미지는 digest로만 받는다: 확인한 그 이미지가 아닌 것은 띄우지 않는다. 지금 운영이 기대한 것과 다르면 아무것도 바꾸지 않는다.
# docker 명령은 stdin을 /dev/null로 돌려 스크립트 입력을 삼키지 않게 한다. 도메인은 로그에 적지 않는다.
set -euo pipefail
IMAGE="${1:?image}"
ACTOR="${2:?actor}"
TAG="${3:?build}"
EXPECT="${4:?expected build}"
MIGRATES="${5:-false}"
WEB_BUILD="${6:--}"
IFS= read -r TOKEN
IFS= read -r WEB_DOMAIN || WEB_DOMAIN=""
IFS= read -r HOLIDAY_KEY || HOLIDAY_KEY=""
cd "${RELAY_SERVER_DIR:-/srv/relay}"
chmod +x backup.sh 2>/dev/null || true
sudo sh /srv/relay/install-cli.sh
relay --help </dev/null

RELAY_DOMAIN=""
RELAY_WEB_DOMAIN=""
scrub() {
  local line
  while IFS= read -r line || [ -n "$line" ]; do
    if [ -n "$RELAY_DOMAIN" ]; then line=${line//"$RELAY_DOMAIN"/<domain>}; fi
    if [ -n "$RELAY_WEB_DOMAIN" ]; then line=${line//"$RELAY_WEB_DOMAIN"/<web-domain>}; fi
    printf '%s\n' "$line"
  done
}

reload_nginx() {
  local out
  if ! out=$(docker compose exec -T nginx nginx -t </dev/null 2>&1); then
    echo "nginx 설정 검사 실패" >&2
    printf '%s\n' "$out" | scrub >&2
    return 1
  fi
  if ! out=$(docker compose exec -T nginx nginx -s reload </dev/null 2>&1); then
    echo "nginx 재적재 실패" >&2
    printf '%s\n' "$out" | scrub >&2
    return 1
  fi
}

run_compose() {
  local out
  if ! out=$(docker compose "$@" </dev/null 2>&1); then
    printf '%s\n' "$out" | scrub >&2
    return 1
  fi
}

# 기존 단일 서비스 이름을 blue로 유지해 첫 전환 중에도 요청을 받는다.
umask 077
exec 9>.deploy.lock
flock -w 10 9 || { echo "another deployment is running" >&2; exit 1; }
API=1
if [ "$IMAGE" = - ]; then
  API=0
elif ! [[ "$IMAGE" =~ @sha256:[a-f0-9]{64}$ && "$TAG" =~ ^[a-f0-9]{12}$ ]]; then
  echo "image digest and build are required" >&2; exit 1
fi
WEB=0
if [ "$WEB_BUILD" != - ]; then WEB=1; else rm -f web.tgz; fi
[[ "$WEB_BUILD" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "web build is invalid" >&2; exit 1; }
web_matches() { grep -Fq "\"$WEB_BUILD\"" "$1/build.json" 2>/dev/null; }
[ "$API" = 1 ] || [ "$WEB" = 1 ] || { echo "nothing to deploy" >&2; exit 1; }
active=relay-api
next=relay-api-green
profile=green
if grep -qs 'http://relay-api-green:3000' nginx/conf.d/relay.conf nginx/conf.d/relay-web.conf; then
  active=relay-api-green
  next=relay-api
  profile=blue
fi
health() { docker compose exec -T "$1" wget -T 3 -qO- http://127.0.0.1:3000/api/v1/health </dev/null 2>/dev/null; }
# 후보를 확인할 때 기준으로 삼은 운영이 그대로인지 먼저 본다. 이미 새 빌드면 앞선 시도가 서버까지 끝낸 것이라 이어서 한다.
if [ "$EXPECT" != - ] && ! health "$active" | grep -Eq '"build"[[:space:]]*:[[:space:]]*"('"$EXPECT"'|'"$TAG"')"'; then
  echo "production changed since the candidate was verified" >&2; exit 1
fi
# 실제 자료 확인(verify-upgrade.sh)이 돌고 있으면 그만두게 해 메모리를 비운다. 뒷정리는 그쪽이 한다.
docker rm -f relay-verify-read relay-verify-api relay-verify-pg </dev/null >/dev/null 2>&1 || true
if [ "$API" = 0 ]; then next=$active; fi
matches_build() {
  if [ "$API" = 1 ]; then grep -Eq '"build"[[:space:]]*:[[:space:]]*"'"$TAG"'"'; else grep -q '"build"'; fi
}
backup=$(mktemp -d .deploy.XXXXXX)
cp .env "$backup/env"
for conf in relay.conf relay-web.conf; do
  if [ -f "nginx/conf.d/$conf" ]; then cp "nginx/conf.d/$conf" "$backup/$conf"; fi
done
previous=$(readlink web/current || true)
candidate=0
switched=0
nginx_changed=0
release=""
kept_web=0
stage="init"
rollback() {
  local status=$?
  trap - EXIT
  if [ "$status" -ne 0 ]; then
    echo "deploy failed at stage: $stage" >&2
    df -h / 2>/dev/null | tail -n 1 >&2 || true
    cp "$backup/env" .env 2>/dev/null || true
    for conf in relay.conf relay-web.conf; do
      if [ -f "$backup/$conf" ]; then cp "$backup/$conf" "nginx/conf.d/$conf" && chmod 644 "nginx/conf.d/$conf"; else rm -f "nginx/conf.d/$conf"; fi
    done
    if [ "$switched" = 1 ]; then
      if [ -n "$previous" ]; then ln -sfn "$previous" web/current.next; mv -Tf web/current.next web/current; else rm -f web/current; fi
    fi
    if [ "$nginx_changed" = 1 ]; then
      reload_nginx || echo "nginx rollback failed" >&2
    fi
    if [ "$candidate" = 1 ]; then docker compose --profile blue --profile green stop -t 30 "$next" </dev/null >/dev/null 2>&1 || true; fi
    if [ -n "$release" ] && [ "$kept_web" = 0 ] && [ "$switched" != 1 ]; then rm -rf "$release"; fi
    echo "deployment rolled back" >&2
  fi
  rm -rf "$backup"
  exit "$status"
}
trap rollback EXIT
trap 'exit 1' HUP INT TERM

# 도메인은 비공개 환경 파일 또는 기존 nginx 설정에서 읽는다.
sh ./render-nginx.sh nginx/relay.conf.new nginx/relay.conf.new
RELAY_DOMAIN=$(sed -n 's/^RELAY_DOMAIN=//p' .env | tail -n 1)
if sudo test -f "certbot/conf/live/$RELAY_DOMAIN/fullchain.pem"; then
  mv -f nginx/relay.conf.new nginx/relay.conf.rendered
else
  rm -f nginx/relay.conf.new nginx/relay.conf.rendered
fi

# 같은 화면을 다시 올려도 서비스 중인 폴더와 분리한다.
if [ "$WEB" = 1 ]; then
  mkdir -p web/releases
  if [ ! -f web.tgz ]; then
    stage="web-kept"
    for kept in web/releases/*/; do if web_matches "${kept%/}"; then release="${kept%/}"; kept_web=1; fi; done
    [ -n "$release" ] || { echo "that web build is not kept on this server" >&2; exit 1; }
  else
    release=$(mktemp -d "web/releases/web.XXXXXX")
    tar -xzf web.tgz -C "$release"
    chmod 755 web web/releases "$release"
    chmod -R a+rX "$release"
    rm -f web.tgz
    web_matches "$release" || { echo "web archive is not the approved build" >&2; exit 1; }
  fi
fi
# 화면 도메인은 Actions 비밀(둘째 줄)이나 비공개 환경 파일에서 읽는다. 없으면(3) 브라우저 모드를 쓰지 않는 서버다.
# 인증서가 없으면 ACME만 받는 1단계 설정으로 먼저 발급받고 2단계 설정으로 바꾼다. relay-api의 CORS 허용 목록도 같은 출처로 맞춘다.
rm -f nginx/relay-web.conf.rendered
WEB_READY=0
web_code=0
RELAY_WEB_DOMAIN="$WEB_DOMAIN" sh ./render-web-nginx.sh nginx/relay-web.conf.new nginx/relay-web.conf.rendered || web_code=$?
if [ "$web_code" -eq 0 ]; then
  RELAY_WEB_DOMAIN=$(sed -n 's/^RELAY_WEB_DOMAIN=//p' .env | tail -n 1)
  if ! sudo test -f "certbot/conf/live/$RELAY_WEB_DOMAIN/fullchain.pem"; then
    stage="certbot-http"
    sh ./render-web-nginx.sh nginx/relay-web.http.conf.new nginx/conf.d/relay-web.conf
    nginx_changed=1
    reload_nginx || { rm -f nginx/conf.d/relay-web.conf; exit 1; }
    if ! docker compose run --rm --no-deps --entrypoint certbot certbot certonly --webroot -w /var/www/certbot -d "$RELAY_WEB_DOMAIN" \
      --register-unsafely-without-email --agree-tos --no-eff-email --non-interactive </dev/null >/dev/null 2>&1; then
      echo "브라우저 모드 화면 인증서를 받지 못했습니다(DNS가 이 서버를 가리키는지 확인)." >&2
    fi
  fi
  if sudo test -f "certbot/conf/live/$RELAY_WEB_DOMAIN/fullchain.pem"; then
    WEB_READY=1
  else
    rm -f nginx/relay-web.conf.rendered
  fi
elif [ "$web_code" -ne 3 ]; then
  exit "$web_code"
fi
rm -f nginx/relay-web.conf.new nginx/relay-web.http.conf.new

if [ "$API" = 1 ]; then
printf '%s' "$TOKEN" | docker login ghcr.io -u "$ACTOR" --password-stdin
unset TOKEN
# 고른 이미지 digest를 .env에 남겨 두어 나중에 compose up을 다시 해도 같은 이미지를 쓴다.
awk '!/^(RELAY_API_IMAGE|COMPOSE_PROFILES)=/' .env > .env.next
echo "COMPOSE_PROFILES=$profile" >> .env.next
echo "RELAY_API_IMAGE=${IMAGE}" >> .env.next
# 공휴일 API 인증키: Actions 비밀로 받았으면 .env의 값을 바꾸고, 비어 있으면 서버에 직접 둔 값을 그대로 둔다. 값은 출력하지 않는다.
if [ -n "$HOLIDAY_KEY" ]; then
  grep -v '^HOLIDAY_API_KEY=' .env.next > .env.key || true
  printf 'HOLIDAY_API_KEY=%s\n' "$HOLIDAY_KEY" >> .env.key
  mv .env.key .env.next
fi
unset HOLIDAY_KEY
mv .env.next .env && chmod 600 .env
# 이전 커밋 태그가 붙은 미사용 이미지를 pull 전에 먼저 정리해 디스크 부족을 막는다(실행 중인 컨테이너의 이미지는 보존).
stage="prune-before-pull"
docker compose --profile blue --profile green rm -f "$next" </dev/null >/dev/null 2>&1 || true
docker image prune -af </dev/null >/dev/null 2>&1 || true
stage="pull"
run_compose pull "$next"
docker logout ghcr.io </dev/null >/dev/null
# 되돌릴 자리를 남기기 전에는 DB를 바꾸지 않는다. 새 컨테이너가 뜨면서 DB 변경을 적용하므로 그 앞에서 받는다.
if [ "$MIGRATES" = true ]; then
  stage="backup"
  mkdir -p backups
  dump="backups/relay-before-$TAG.dump"
  docker compose exec -T postgres pg_dump -Fc -U relay relay </dev/null > "$dump.tmp"
  docker compose exec -T postgres pg_restore -l < "$dump.tmp" >/dev/null
  mv -f "$dump.tmp" "$dump"
  echo "database backup ready"
fi
stage="up-base"
run_compose up -d --no-recreate postgres nginx certbot
candidate=1
stage="up-next"
run_compose up -d --no-deps --force-recreate "$next"

stage="candidate-health"
ready=0
for i in $(seq 1 45); do
  if health "$next" | matches_build; then
    ready=1; break
  fi
  sleep 2
done
[ "$ready" = 1 ] || { echo "candidate health failed" >&2; exit 1; }
fi

# 두 출처를 한 번의 reload로 바꾼다. 기존 worker는 진행 중인 요청을 마친다.
stage="nginx-switch"
for conf in relay.conf relay-web.conf; do
  src="nginx/$conf.rendered"
  if [ ! -f "$src" ]; then src="nginx/conf.d/$conf"; fi
  [ -f "$src" ] || continue
  sed -E "s@http://relay-api(-green)?:3000@http://$next:3000@g" "$src" > "nginx/conf.d/$conf.next"
  chmod 644 "nginx/conf.d/$conf.next"
  mv -f "nginx/conf.d/$conf.next" "nginx/conf.d/$conf"
  rm -f "nginx/$conf.rendered"
done
nginx_changed=1
reload_nginx
verify_route() {
  for i in $(seq 1 10); do
    if curl -fsS --max-time 5 "$1/api/v1/health" 2>/dev/null | matches_build; then return 0; fi
    sleep 1
  done
  return 1
}
stage="verify-api"
if sudo test -f "certbot/conf/live/$RELAY_DOMAIN/fullchain.pem"; then verify_route "https://$RELAY_DOMAIN"; fi
stage="verify-web"
if [ "$WEB_READY" = 1 ]; then verify_route "https://$RELAY_WEB_DOMAIN"; fi
if [ "$WEB" = 1 ]; then
  # 화면을 바꾸기 전에 이 빌드의 자리(/v/<빌드>/)를 먼저 연다. 앞 빌드의 자리는 그대로 두어 열린 화면이 제 파일을 계속 받는다.
  mkdir -p web/builds/v
  chmod 755 web/builds web/builds/v
  ln -sfn "../../${release#web/}" "web/builds/v/$WEB_BUILD.next"
  mv -Tf "web/builds/v/$WEB_BUILD.next" "web/builds/v/$WEB_BUILD"
  switched=1
  ln -sfn "${release#web/}" web/current.next
  mv -Tf web/current.next web/current
  stage="verify-build"
  if [ "$WEB_READY" = 1 ]; then
    curl -fsS --max-time 10 "https://$RELAY_WEB_DOMAIN/build.json" 2>/dev/null | cmp -s - "$release/build.json"
  fi
fi
trap - EXIT HUP INT TERM
rm -rf "$backup"
echo "relay-api healthy"
if [ "$API" = 1 ]; then
# nginx가 구 worker를 정리한 뒤에만 이전 컨테이너를 내린다.
for i in $(seq 1 160); do
  sleep 2
  if docker compose exec -T nginx sh -c 'ps | grep -q "[w]orker process is shutting down"' </dev/null; then continue; fi
  docker compose --profile blue --profile green stop -t 30 "$active" </dev/null >/dev/null 2>&1
  break
done
fi
if [ "$WEB" = 1 ]; then find web/releases -mindepth 1 -maxdepth 1 -type d ! -path "$release" -printf '%T@ %p\n' | sort -rn | tail -n +3 | cut -d' ' -f2- | xargs -r rm -rf; find web/builds/v -xtype l -delete 2>/dev/null || true; fi
docker image prune -af </dev/null >/dev/null 2>&1 || true
