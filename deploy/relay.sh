#!/usr/bin/env sh
# Relay Ubuntu server CLI
set -eu

usage() {
  printf '%s\n' '사용법: relay create-token --name <기기명> [--staging] [--json]' \
    '기본 대상은 운영입니다. 공유 서버의 웹 스테이징 토큰을 만들려면 --staging을 붙이세요.' \
    '토큰 원문은 생성할 때 한 번만 표시됩니다.'
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  create-token) shift ;;
  *) usage >&2; exit 2 ;;
esac

name=''
json=0
staging=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --name)
      if [ "$#" -lt 2 ] || [ -n "$name" ]; then usage >&2; exit 2; fi
      case "$2" in --*) usage >&2; exit 2 ;; esac
      name=$2
      shift 2
      ;;
    --staging) staging=1; shift ;;
    --json) json=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done
case "$name" in
  *[![:space:]]*) ;;
  *) printf '%s\n' '토큰 이름을 --name으로 입력하세요.' >&2; exit 2 ;;
esac

if [ "$staging" -eq 1 ]; then
  server_dir=${RELAY_STAGING_DIR:-/srv/relay-stage}
  if [ ! -r "$server_dir/compose.yml" ] || [ ! -r "$server_dir/.env" ]; then
    printf '%s\n' '스테이징 설정을 읽을 수 없습니다. RELAY_STAGING_DIR와 접근 권한을 확인하세요.' >&2
    exit 1
  fi
else
  server_dir=${RELAY_SERVER_DIR:-/srv/relay}
  if [ ! -f "$server_dir/compose.yml" ]; then
    printf '%s\n' 'Relay 서버의 compose.yml을 찾지 못했습니다. 서버 설치 경로를 RELAY_SERVER_DIR로 지정하세요.' >&2
    exit 1
  fi
fi
if ! command -v docker >/dev/null 2>&1; then
  printf '%s\n' 'Docker와 Compose를 먼저 설치하세요.' >&2
  exit 1
fi

set -- docker compose --project-directory "$server_dir" -f "$server_dir/compose.yml"
if [ "$staging" -eq 1 ]; then
  # 같은 컨테이너 안에서 환경 확인과 발급을 이어서 실행한다. 기기명은 셸 코드에 넣지 않는다.
  set -- "$@" -p relay-stage --env-file "$server_dir/.env" exec -T stage-api sh -c '
    if [ "${RELAY_ENVIRONMENT:-}" != staging ]; then
      echo "스테이징 API가 아닙니다. 토큰을 만들지 않았습니다." >&2
      exit 1
    fi
    exec node dist/cli.js token create "$@"
  ' relay --name "$name"
else
  api=relay-api
  if grep -qs "^COMPOSE_PROFILES=green$" "$server_dir/.env"; then api=relay-api-green; fi
  set -- "$@" exec -T "$api" node dist/cli.js token create --name "$name"
fi
if [ "$json" -eq 1 ]; then set -- "$@" --json; fi
exec "$@"
