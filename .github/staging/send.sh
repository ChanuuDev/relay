#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${STAGE_SITE:?}" "${DEPLOY_HOST:?}" "${DEPLOY_USER:?}" "${DEPLOY_KEY:?}"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
files=(.github/staging/{compose.yml,install.sh} deploy/nginx/relay-web{,.http}.conf web.tgz)
if [ "${DEVICE:-}" = true ]; then
  printf '%s\n' "${RECIPIENT:?}" | openssl pkey -pubin -out "$temp/recipient.pub"
  files+=("$temp/recipient.pub")
fi
printf '%s\n' "$DEPLOY_KEY" > "$temp/key"
ssh-keyscan -H "$DEPLOY_HOST" > "$temp/hosts" 2>/dev/null
args=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$temp/hosts" -i "$temp/key")
to="$DEPLOY_USER@$DEPLOY_HOST"
# 원격 작업 폴더를 작업 번호에 묶고, 구성에 따라 바뀌는 값은 표준 입력으로만 보낸다.
dir=".relay-stage-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
ssh "${args[@]}" "$to" "umask 077; mkdir '$dir'" >/dev/null 2>&1
trap 'ssh "${args[@]}" "$to" "rm -rf -- $dir" >/dev/null 2>&1 || true; rm -rf "$temp"' EXIT
scp -q "${args[@]}" "${files[@]}" "$to:$dir/" >/dev/null 2>&1
image="ghcr.io/${GITHUB_REPOSITORY_OWNER,,}/relay-api@$(jq -r .components.api.digest candidate.json)"
printf '%s\n' "$STAGE_SITE" "$image" "$(jq -r .components.api.build candidate.json)" \
  "$(jq -r .components.web.build candidate.json)" "$(jq -r .id candidate.json)" "$GITHUB_ACTOR" "$REGISTRY_TOKEN" |
  ssh "${args[@]}" "$to" "cd '$dir' && bash install.sh" >review.enc 2>"$temp/status" || rc=$?
grep -E '^(Available memory [0-9]+MB, disk [0-9]+MB|staging failed at [a-z]+|Staging API, database, HTTPS and web environment verified)$' "$temp/status" || true
exit "${rc:-0}"
