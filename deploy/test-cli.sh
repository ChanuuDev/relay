#!/usr/bin/env sh
# Docker 대신 인자를 기록하는 실행 파일로 호스트 CLI·설치 동작을 검증한다.
set -eu
script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/relay-cli-test.XXXXXX")
cleanup() {
  case "$test_dir" in
    "${TMPDIR:-/tmp}"/relay-cli-test.*) rm -rf -- "$test_dir" ;;
    *) exit 1 ;;
  esac
}
trap cleanup EXIT
mkdir -p "$test_dir/tools" "$test_dir/server dir" "$test_dir/bin"
touch "$test_dir/server dir/compose.yml"
cat > "$test_dir/tools/docker" <<'EOF'
#!/usr/bin/env sh
printf '%s\n' "$@" > "$RELAY_CLI_TEST_CAPTURE"
if [ "${6:-}" = -p ]; then
  shift 12
  exec "$@"
fi
printf '%s\n' '{"token":"test-only"}'
exit "${RELAY_CLI_TEST_EXIT:-0}"
EOF
chmod +x "$test_dir/tools/docker"
export PATH="$test_dir/bin:$test_dir/tools:$PATH"
export RELAY_SERVER_DIR="$test_dir/server dir"
export RELAY_CLI_TEST_CAPTURE="$test_dir/args"
cd "$test_dir"

sh "$script_dir/install-cli.sh" "$test_dir/bin" >/dev/null
sh "$script_dir/install-cli.sh" "$test_dir/bin" >/dev/null
name='office pc;$(touch injected)'
relay create-token --name "$name" --json > result
cat > expected <<EOF
compose
--project-directory
$RELAY_SERVER_DIR
-f
$RELAY_SERVER_DIR/compose.yml
exec
-T
relay-api
node
dist/cli.js
token
create
--name
$name
--json
EOF
cmp expected "$RELAY_CLI_TEST_CAPTURE"
grep -Fq '"token":"test-only"' result
test ! -e injected
rm "$RELAY_CLI_TEST_CAPTURE"
relay --help >/dev/null
test ! -e "$RELAY_CLI_TEST_CAPTURE"
for invalid in 'missing' 'blank' 'unknown'; do
  code=0
  case "$invalid" in
    missing) relay create-token --name > result 2>&1 || code=$? ;;
    blank) relay create-token --name '   ' > result 2>&1 || code=$? ;;
    unknown) relay create-token --name office --extra > result 2>&1 || code=$? ;;
  esac
  test "$code" -eq 2
  test ! -e "$RELAY_CLI_TEST_CAPTURE"
done
code=0
RELAY_CLI_TEST_EXIT=7 relay create-token --name office > result 2>&1 || code=$?
test "$code" -eq 7
mkdir other
printf '%s\n' 'another CLI' > other/relay
if sh "$script_dir/install-cli.sh" "$test_dir/other" > result 2>&1; then exit 1; fi
test "$(cat other/relay)" = 'another CLI'
code=0
RELAY_SERVER_DIR="$test_dir/missing" relay create-token --name office > result 2>&1 || code=$?
test "$code" -eq 1
mkdir -p "$RELAY_SERVER_DIR/nginx/conf.d"
printf '%s\n' 'KEEP_FIELD=1' > "$RELAY_SERVER_DIR/.env"
printf '%s\n' 'server_name service.example.invalid;' > "$RELAY_SERVER_DIR/nginx/conf.d/relay.conf"
sh "$script_dir/render-nginx.sh" "$script_dir/nginx/relay.conf" rendered.conf > result
test ! -s result
grep -Fq 'server_name service.example.invalid;' rendered.conf
grep -Fq 'RELAY_DOMAIN=service.example.invalid' "$RELAY_SERVER_DIR/.env"
grep -Fxq 'KEEP_FIELD=1' "$RELAY_SERVER_DIR/.env"
grep -Fq '$host' rendered.conf
if grep -Fq '__RELAY_DOMAIN__' rendered.conf; then exit 1; fi
RELAY_DOMAIN=other.example.invalid sh "$script_dir/render-nginx.sh" "$script_dir/nginx/relay.http.conf" rendered.conf > result
test ! -s result
grep -Fq 'server_name other.example.invalid;' rendered.conf
code=0
RELAY_DOMAIN='invalid; domain' sh "$script_dir/render-nginx.sh" "$script_dir/nginx/relay.conf" rendered.conf > result 2>&1 || code=$?
test "$code" -eq 2
# 브라우저 모드 화면: 도메인이 없으면 3으로 건너뛰고, 있으면 .env에 도메인과 CORS 출처를 한 줄씩 남기고 템플릿을 채운다.
code=0
sh "$script_dir/render-web-nginx.sh" "$script_dir/nginx/relay-web.conf" web.conf > result 2>&1 || code=$?
test "$code" -eq 3
test ! -e web.conf
RELAY_WEB_DOMAIN=web.example.invalid sh "$script_dir/render-web-nginx.sh" "$script_dir/nginx/relay-web.conf" web.conf > result
test ! -s result
grep -Fq 'server_name web.example.invalid;' web.conf
grep -Fq '/etc/letsencrypt/live/web.example.invalid/fullchain.pem' web.conf
if grep -Fq '__RELAY_WEB_DOMAIN__' web.conf; then exit 1; fi
grep -Fxq 'RELAY_WEB_DOMAIN=web.example.invalid' "$RELAY_SERVER_DIR/.env"
grep -Fxq 'RELAY_CORS_ORIGINS=https://web.example.invalid' "$RELAY_SERVER_DIR/.env"
grep -Fxq 'KEEP_FIELD=1' "$RELAY_SERVER_DIR/.env"
sh "$script_dir/render-web-nginx.sh" "$script_dir/nginx/relay-web.http.conf" web.conf > result
grep -Fq 'server_name web.example.invalid;' web.conf
test "$(grep -c '^RELAY_WEB_DOMAIN=' "$RELAY_SERVER_DIR/.env")" -eq 1
test "$(grep -c '^RELAY_CORS_ORIGINS=' "$RELAY_SERVER_DIR/.env")" -eq 1
code=0
RELAY_WEB_DOMAIN='bad domain' sh "$script_dir/render-web-nginx.sh" "$script_dir/nginx/relay-web.conf" web.conf > result 2>&1 || code=$?
test "$code" -eq 2
# 시험 서버의 화면에만 시험 표시가 들어간다. 모르는 환경이면 화면 설정을 만들지 않는다.
sh "$script_dir/render-web-nginx.sh" "$script_dir/nginx/relay-web.conf" web.conf > result
grep -Fq "sub_filter 'name=\"relay-environment\" content=\"\"' 'name=\"relay-environment\" content=\"\"';" web.conf
echo RELAY_ENVIRONMENT=staging >> "$RELAY_SERVER_DIR/.env"
sh "$script_dir/render-web-nginx.sh" "$script_dir/nginx/relay-web.conf" web.conf > result
grep -Fq "'name=\"relay-environment\" content=\"staging\"';" web.conf
echo RELAY_ENVIRONMENT=stagin >> "$RELAY_SERVER_DIR/.env"
code=0
sh "$script_dir/render-web-nginx.sh" "$script_dir/nginx/relay-web.conf" web.conf > result 2>&1 || code=$?
test "$code" -eq 2
sed -i '/^RELAY_ENVIRONMENT=/d' "$RELAY_SERVER_DIR/.env"
echo COMPOSE_PROFILES=green >> "$RELAY_SERVER_DIR/.env"
relay create-token --name test > result
grep -Fxq relay-api-green "$RELAY_CLI_TEST_CAPTURE"
# 공유 서버의 시험 토큰은 운영의 활성 색상과 무관하다. 컨테이너에서 실행할 셸도 그대로 시험한다.
export RELAY_STAGING_DIR="$test_dir/stage dir"
mkdir "$RELAY_STAGING_DIR"
touch "$RELAY_STAGING_DIR/compose.yml"
rm "$RELAY_CLI_TEST_CAPTURE"
if relay create-token --staging --name mobile > result 2>&1; then exit 1; fi
test ! -e "$RELAY_CLI_TEST_CAPTURE"
if relay create-token --name --staging > result 2>&1; then exit 1; fi
test ! -e "$RELAY_CLI_TEST_CAPTURE"
touch "$RELAY_STAGING_DIR/.env"
cat > "$test_dir/tools/node" <<'EOF'
#!/usr/bin/env sh
printf '%s\n' "$@" > "$RELAY_CLI_TEST_CAPTURE.node"
printf '%s\n' '{"token":"stage-test-only"}'
exit "${RELAY_CLI_TEST_EXIT:-0}"
EOF
chmod +x "$test_dir/tools/node"
if RELAY_ENVIRONMENT=production relay create-token --name mobile --staging > result 2>&1; then exit 1; fi
test ! -e "$RELAY_CLI_TEST_CAPTURE.node"
RELAY_ENVIRONMENT=staging relay create-token --staging --name "$name" --json > result
printf '%s\n' compose --project-directory "$RELAY_STAGING_DIR" -f "$RELAY_STAGING_DIR/compose.yml" \
  -p relay-stage --env-file "$RELAY_STAGING_DIR/.env" exec -T stage-api sh -c > expected
head -n 14 "$RELAY_CLI_TEST_CAPTURE" | cmp expected -
printf '%s\n' dist/cli.js token create --name "$name" --json > expected
cmp expected "$RELAY_CLI_TEST_CAPTURE.node"
test "$(cat result)" = '{"token":"stage-test-only"}'
test ! -e injected
code=0
RELAY_CLI_TEST_EXIT=7 RELAY_ENVIRONMENT=staging relay create-token --name mobile --staging > result 2>&1 || code=$?
test "$code" -eq 7
printf '%s\n' dist/cli.js token create --name mobile > expected
cmp expected "$RELAY_CLI_TEST_CAPTURE.node"
sh -n "$script_dir/relay.sh" "$script_dir/install-cli.sh" "$script_dir/deploy-remote.sh" "$script_dir/render-web-nginx.sh"
printf '%s\n' 'Ubuntu CLI: 설치·재설치·인자 보존·입력 검사·실패 전파·기존 명령 보존 통과'
