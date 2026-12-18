#!/usr/bin/env bash
# 기존 nginx와 인증서 갱신만 공유한다. 운영 compose 파일, 서비스, DB와 .env는 변경하지 않는다.
set -euo pipefail
umask 077
work=$PWD
live=/srv/relay
stage=/srv/relay-stage
web=$live/web/staging
conf=$live/nginx/conf.d/relay-stage.conf
exec 3>&1 4>&2
exec >/dev/null 2>&1
step=preflight
say() { printf '%s\n' "$*" >&4; }
trap 'rc=$?; if [ "$rc" != 0 ]; then say "staging failed at $step"; fi' EXIT
read -r site
read -r image
read -r build
read -r screen
read -r candidate
[[ "$candidate" =~ ^c-[0-9]+\.[0-9]+\.[0-9]+-[a-f0-9]{12}-[0-9]+$ ]]
read -r actor
read -r password
[[ "$site" =~ ^[a-z0-9-]+-staging[.][a-z0-9.-]+$ && "$image" =~ ^ghcr.io/[a-z0-9_-]+/relay-api@sha256:[0-9a-f]{64}$ ]]
[[ "$build" =~ ^[a-f0-9]{12}$ && "$screen" =~ ^[a-z0-9_-]+$ ]]
! grep -Fxq "RELAY_WEB_DOMAIN=$site" "$live/.env" || exit 1
! grep -Fxq "RELAY_DOMAIN=$site" "$live/.env" || exit 1
exec 9>"$live/.deploy.lock"
flock -w 180 9
edge() { (cd "$live" && docker compose "$@" </dev/null); }
proxy=$(edge ps -q nginx)
test -n "$proxy"
free=$(awk '/^MemAvailable/ {print int($2/1024)}' /proc/meminfo)
disk=$(df -Pm "$live" | awk 'END {print $4}')
say "Available memory ${free}MB, disk ${disk}MB"
[ "$free" -ge 520 ] && [ "$disk" -ge 2048 ] || exit 75
step=prepare
if [ ! -d "$stage" ]; then sudo install -d -m 700 -o "$(id -u)" -g "$(id -g)" "$stage"; fi
cd "$stage"
test "$PWD" = "$(realpath "$stage")"
if [ ! -s db-password ]; then openssl rand -hex 32 > db-password; fi
export STAGE_PASSWORD=$(cat db-password)
export STAGE_IMAGE=$image STAGE_SITE=$site
printf 'STAGE_PASSWORD=%s\nSTAGE_IMAGE=%s\nSTAGE_SITE=%s\n' "$STAGE_PASSWORD" "$image" "$site" > .env
export DOCKER_CONFIG="$work/auth"
mkdir -p "$DOCKER_CONFIG"
if ! docker image inspect "$image"; then
  printf '%s' "$password" | docker login ghcr.io -u "$actor" --password-stdin
  docker pull "$image"
fi
unset password
install -m 600 "$work/compose.yml" compose.yml
dc() { docker compose -p relay-stage -f compose.yml "$@" </dev/null; }
step=containers
dc config -q
dc up -d --wait --wait-timeout 100
[ "$(docker network inspect -f '{{.Internal}}' relay-stage_store)" = true ]
[ "$(docker network inspect -f '{{.Internal}}' relay-stage_front)" = true ]
if ! docker network inspect -f '{{range .Containers}}{{println .Name}}{{end}}' relay-stage_front | grep -Fxq "$(docker inspect -f '{{.Name}}' "$proxy" | cut -c2-)"; then
  docker network connect relay-stage_front "$proxy"
fi
step=api
health=$(dc exec -T stage-api wget -qO- http://127.0.0.1:3000/api/v1/health)
[[ $health == *'"environment":"staging"'* && $health == *\"build\":\"$build\"* ]]
step=assets
mkdir -p "$web/builds/v" "$web/releases"
chmod 755 "$web" "$web/builds" "$web/builds/v" "$web/releases"
release=$(mktemp -d "$web/releases/web.XXXXXX")
tar -xzf "$work/web.tgz" --no-same-owner -C "$release"
grep -Fq "\"$screen\"" "$release/build.json"
chmod -R a+rX "$release"
ln -sfn "../../releases/${release##*/}" "$web/builds/v/$screen.next"
mv -Tf "$web/builds/v/$screen.next" "$web/builds/v/$screen"
ln -sfn "releases/${release##*/}" "$web/current.next"
mv -Tf "$web/current.next" "$web/current"

# 먼저 임시 설정을 검사하고, 실패하면 앞 설정을 되돌린다.
apply_conf() {
  if [ -f "$conf" ]; then cp "$conf" "$work/previous"; fi
  install -m 644 "$1" "$conf.next"
  mv -f "$conf.next" "$conf"
  if ! edge exec -T nginx nginx -t || ! edge exec -T nginx nginx -s reload; then
    if [ -f "$work/previous" ]; then cp "$work/previous" "$conf"; else rm -f "$conf"; fi
    return 1
  fi
}
step=certificate
if ! sudo test -f "$live/certbot/conf/live/$site/fullchain.pem"; then
  sed "s/__RELAY_WEB_DOMAIN__/$site/g" "$work/relay-web.http.conf" > "$work/http"
  apply_conf "$work/http"
  edge run --rm --no-deps --entrypoint certbot certbot certonly --webroot -w /var/www/certbot -d "$site" \
    --register-unsafely-without-email --agree-tos --no-eff-email --non-interactive
fi
step=https
sed -e "s/__RELAY_WEB_DOMAIN__/$site/g" -e "s|__RELAY_ENVIRONMENT__\"|staging\"><meta name=\"relay-candidate\" content=\"$candidate\"|g" \
  -e 's|/srv/relay-web/|/srv/relay-web/staging/|g' -e 's|http://relay-api:3000|http://stage-api:3000|g' \
  "$work/relay-web.conf" > "$work/https"
grep -q 'http://stage-api:3000' "$work/https"
apply_conf "$work/https"
step=verify
for i in {1..20}; do
  if curl -fsS --max-time 4 "https://$site/api/v1/health" | grep -q '"environment":"staging"' &&
     curl -fsS --max-time 4 "https://$site/" > "$work/index" &&
     grep -q 'name="relay-environment" content="staging"' "$work/index" &&
     grep -Fq "name=\"relay-candidate\" content=\"$candidate\"" "$work/index"; then break; fi
  [ "$i" -lt 20 ] || exit 1
  sleep 2
done
say "Staging API, database, HTTPS and web environment verified"
if [ -f "$work/recipient.pub" ]; then
  step=device
  dc exec -T stage-api node dist/cli.js token create --name mobile-review --json |
    sed -n 's/.*"token":"\([^"]*\)".*/\1/p' | openssl pkeyutl -encrypt -pubin -inkey "$work/recipient.pub" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 >&3
fi
