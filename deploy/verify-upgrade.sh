#!/usr/bin/env bash
# 후보를 공개하기 전에, 운영 서버의 최근 백업을 일회용 DB에 풀어 옛 API와 새 API가 같은 내용을 읽는지 견준다.
#   verify-upgrade.sh <옛 이미지|-> <새 이미지> [옛 API 빌드] < server-check.mjs
# 옛 이미지가 -이면 지금 운영이 쓰는 이미지(.env의 RELAY_API_IMAGE)다. 옛 API 빌드를 주면 그 빌드인지 확인한다.
# 부르는 작업의 로그는 누구나 볼 수 있다. 자료의 수도 출력하지 않고, 자세한 오류는 서버의 .verify.log(본인만 읽음)에만 남긴다.
# 운영 DB와 운영 API에는 연결하지 않는다. 백업 파일을 읽기만 하고, 만든 컨테이너·볼륨·네트워크는 성공하든 실패하든 지운다.
# 일회용 네트워크는 바깥으로 나가지 못하므로, 복원한 자료의 구독이나 Webhook으로 실제 사람에게 닿지 않는다.
set -euo pipefail
old="${1:?old image}" new="${2:?new image}" expect="${3:-}"
cd "${RELAY_SERVER_DIR:-/srv/relay}"
name=relay-verify
umask 077
: > .verify.log
if [ "$old" = - ]; then old=$(sed -n 's/^RELAY_API_IMAGE=//p' .env | tail -n 1); fi
[ -n "$old" ] || { echo "지금 운영의 이미지를 찾지 못했습니다." >&2; exit 1; }
say() { echo "· $*"; }

exec 8>.verify.lock
# 끊긴 작업이 서버에 남긴 확인이 있으면 끝나기를 기다린다.
! command -v flock >/dev/null || flock -w 900 8 || { echo "다른 확인이 돌고 있습니다." >&2; exit 75; }
# 공개가 먼저다. 서버를 바꾸는 중이면 시작하지 않고, 도중에 시작되면 다음 단계로 넘어가지 않는다.
give_way() {
  if command -v flock >/dev/null && [ -e .deploy.lock ] && ! flock -n .deploy.lock true; then echo "서버를 바꾸는 중이라 확인을 그만둡니다. 끝난 뒤 다시 부탁하세요." >&2; exit 75; fi
}
give_way
dump=$(ls -1 backups/relay-*.dump 2>/dev/null | sort | tail -n 1)
[ -n "$dump" ] || { echo "백업이 없습니다." >&2; exit 1; }
if grep -q '^MemAvailable' /proc/meminfo 2>/dev/null; then
  free=$(awk '/^MemAvailable/ {print int($2 / 1024)}' /proc/meminfo)
  [ "$free" -ge "${VERIFY_MIN_MB:-700}" ] || { echo "여유 메모리가 ${free}MB뿐이라 운영을 느리게 할 수 있습니다. 확인을 시작하지 않았습니다." >&2; exit 75; }
fi
need=$(( $(du -k "$dump" | cut -f1) * 12 / 1024 + 500 )) left=$(df -Pm . | awk 'NR==2 {print $4}')
[ "$left" -ge "$need" ] || { echo "디스크 여유가 ${left}MB뿐입니다(${need}MB 필요). 확인을 시작하지 않았습니다." >&2; exit 75; }

quiet() { "$@" </dev/null >/dev/null 2>&1; }
cleanup() {
  local status=$?
  trap - EXIT
  quiet docker rm -f -v "$name-api" "$name-pg" "$name-read" || true
  quiet docker volume rm "$name-work" || true
  quiet docker network rm "$name" || true
  say "일회용 DB와 컨테이너를 지웠습니다."
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
quiet docker rm -f -v "$name-api" "$name-pg" "$name-read" || true
quiet docker volume rm "$name-work" || true
quiet docker network rm "$name" || true

say "후보 이미지를 받습니다."
docker pull -q "$new" </dev/null >/dev/null 2>>.verify.log || { echo "후보 이미지를 받지 못했습니다." >&2; exit 1; }
docker network create --internal "$name" </dev/null >/dev/null
docker volume create "$name-work" </dev/null >/dev/null
docker run --rm -i --user 0 -v "$name-work:/work" --entrypoint sh "$old" -c 'cat > /work/check.mjs'
docker run -d --name "$name-pg" --network "$name" --memory 320m --cpus 0.6 -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_USER=relay -e POSTGRES_DB=relay \
  postgres:16-alpine postgres -c shared_buffers=64MB -c max_connections=20 -c fsync=off </dev/null >/dev/null
for _ in $(seq 60); do quiet docker exec "$name-pg" psql -h 127.0.0.1 -U relay -d relay -c 'select 1' && break; sleep 1; done
docker exec -i "$name-pg" pg_restore -U relay -d relay --no-owner --no-acl --exit-on-error < "$dump" 2>>.verify.log || { echo "백업을 일회용 DB에 풀지 못했습니다." >&2; exit 1; }
say "백업 $(basename "$dump" .dump)을 일회용 DB에 풀었습니다."

token=""
serve() {
  give_way
  quiet docker rm -f "$name-api" || true
  docker run -d --name "$name-api" --network "$name" --memory 420m --cpus 0.6 --tmpfs /data/files -e "DATABASE_URL=postgres://relay@$name-pg:5432/relay" -e PORT=3000 \
    -e RELAY_FILES_ROOT=/data/files -e RELAY_RETENTION_DAYS=0 -e LOG_LEVEL=error -e HOLIDAY_API_KEY= -e NODE_ENV=production "$1" </dev/null >/dev/null
  for _ in $(seq 90); do
    if health=$(docker exec "$name-api" wget -T 3 -qO- http://127.0.0.1:3000/api/v1/health </dev/null 2>/dev/null); then
      if [ -n "${2:-}" ] && ! printf '%s' "$health" | grep -Eq "\"build\"[[:space:]]*:[[:space:]]*\"$2\""; then echo "이 이미지는 $2 빌드가 아닙니다." >&2; exit 1; fi
      token=$(docker exec "$name-api" node dist/cli.js token create --name verify --json </dev/null 2>>.verify.log | tail -n 1 | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
      [ -n "$token" ] || { echo "확인용 토큰을 만들지 못했습니다." >&2; exit 1; }
      return 0
    fi
    sleep 1
  done
  docker logs --tail 50 "$name-api" </dev/null >>.verify.log 2>&1 || true
  echo "API가 뜨지 않았습니다." >&2; exit 1
}
check() { give_way; docker run --rm --name "$name-read" --network "$name" --memory 420m --cpus 0.6 --user 0 -v "$name-work:/work" -e "CHECK_URL=http://$name-api:3000" -e "CHECK_TOKEN=$token" --entrypoint node "$old" /work/check.mjs "$@" </dev/null; }

say "운영 버전으로 읽습니다."; serve "$old" "$expect"; check read /work/before.json
say "후보로 올려 다시 읽습니다."; serve "$new"; check read /work/after.json; check same /work/before.json /work/after.json
say "후보에서 새로 저장합니다."; check fill 2; check read /work/written.json
say "운영 버전으로 되돌려 읽습니다."; serve "$old"; check read /work/back.json; check back /work/written.json /work/back.json
check fill 3
say "통과했습니다. 자료 $(basename "$dump" .dump)"
