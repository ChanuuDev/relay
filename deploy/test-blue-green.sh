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
  *wget*) if [ "$FAULT" = internal ]; then exit 1; fi; echo "{\"build\":\"$TAG\"}" ;;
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
deploy() {
  export TAG=$1 FAULT=$2
  : > trace
  cp "$src/nginx/relay.conf" nginx/relay.conf.new
  cp "$src/nginx/relay-web.conf" nginx/relay-web.conf.new
  echo "$TAG" > build.json
  tar -czf web.tgz build.json
  printf '\nweb.example.invalid\n\n' | bash "$src/deploy-remote.sh" "relay-api:$TAG" test
}
deploy aaaaaaaaaaaa ok
grep -qx COMPOSE_PROFILES=green .env
grep -q 'stop -t 30 relay-api$' trace
for fault in internal external web; do
  if deploy bbbbbbbbbbbb "$fault"; then exit 1; fi
  grep -qx COMPOSE_PROFILES=green .env
  grep -qx aaaaaaaaaaaa web/current/build.json
  for conf in relay relay-web; do grep -q 'http://relay-api-green:3000' "nginx/conf.d/$conf.conf"; done
  if grep -q 'stop -t 30 relay-api-green' trace; then exit 1; fi
done
deploy cccccccccccc ok
grep -qx COMPOSE_PROFILES=blue .env
grep -qx cccccccccccc web/current/build.json
grep -q 'stop -t 30 relay-api-green' trace
echo 'Blue-Green 전환 및 내부·외부·화면 검사 실패 복구 통과'
