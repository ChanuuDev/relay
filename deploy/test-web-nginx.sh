#!/usr/bin/env sh
# 브라우저 모드 화면의 nginx 설정을 실제 nginx로 띄워 확인한다. nginx 컨테이너 안에서 돈다.
#   docker run --rm -v "$PWD/deploy:/deploy:ro" nginx:stable-alpine sh /deploy/test-web-nginx.sh
# 보는 것: 설정 문법, 빌드별 자리(/v/<빌드>/), 화면을 바꾼 뒤에도 앞 빌드가 열리는지, 서명 목록(/releases.json), 시험 서버 표시, 형식과 보관·보안 헤더.
set -eu
command -v openssl >/dev/null || apk add --no-cache openssl >/dev/null
domain=screen.example.test
web=/srv/relay-web
mkdir -p "$web/releases" "$web/builds/v" "/etc/letsencrypt/live/$domain" /srv/relay
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$domain" -keyout "/etc/letsencrypt/live/$domain/privkey.pem" -out "/etc/letsencrypt/live/$domain/fullchain.pem" 2>/dev/null

make() { # make <빌드>: 화면 폴더 하나와 빌드별 자리를 deploy-remote.sh와 같은 모양으로 둔다.
  dir="$web/releases/$1"
  mkdir -p "$dir/mobile/install" "$dir/icons"
  printf '<meta name="relay-environment" content=""><p>%s</p>' "$1" > "$dir/index.html"
  cp "$dir/index.html" "$dir/mobile/install/index.html"
  printf '<p>frame %s</p>' "$1" > "$dir/mermaid-frame.html"
  printf 'app("%s")' "$1" > "$dir/client.js"
  printf 'export {}' > "$dir/pdf.worker.mjs"
  printf '{}' > "$dir/manifest.webmanifest"
  printf '{"build":"%s"}' "$1" > "$dir/build.json"
  printf 'worker' > "$dir/sw-web.js"
  printf 'png' > "$dir/icons/app.png"
  ln -sfn "../../releases/$1" "$web/builds/v/$1"
}
use() { ln -sfn "releases/$1" "$web/current.next"; mv -Tf "$web/current.next" "$web/current"; }
render() { # render <환경>
  printf 'RELAY_WEB_DOMAIN=%s\nRELAY_ENVIRONMENT=%s\n' "$domain" "$1" > /srv/relay/.env
  sh /deploy/render-web-nginx.sh /deploy/nginx/relay-web.conf /etc/nginx/conf.d/relay-web.conf
  nginx -t -q
}
failed=0
url() { printf 'https://%s%s' "$domain" "$1"; }
ask() { curl -sk --resolve "$domain:443:127.0.0.1" "$@"; }
check() { # check <이름> <기대> <실제>
  case "$3" in *"$2"*) ;; *) printf '실패: %s\n  기대: %s\n  실제: %s\n' "$1" "$2" "$3" >&2; failed=1 ;; esac
}
status() { ask -o /dev/null -w '%{http_code}' "$(url "$1")"; }
head_of() { ask -D - -o /dev/null "$(url "$1")" | tr 'A-Z' 'a-z'; }

# 컨테이너의 기록은 표준 출력으로 이어져 있다. 확인 결과만 보이게 끊는다.
rm -f /var/log/nginx/access.log
cp /deploy/nginx/conf.d/*.conf /etc/nginx/conf.d/
make aaaa1111; make bbbb2222; use aaaa1111
render production
nginx
check '첫 화면' '<p>aaaa1111</p>' "$(ask "$(url /)")"
check '운영에는 표시가 없다' 'relay-environment" content=""' "$(ask "$(url /)")"
check '목록이 없으면 404' 404 "$(status /releases.json)"
printf '{"schemaVersion":1}' > "$web/releases.json"
check '서명 목록' '{"schemaVersion":1}' "$(ask "$(url /releases.json)")"
check '서명 목록은 늘 새로 확인' 'cache-control: no-cache' "$(head_of /releases.json)"
check '서명 목록의 형식' 'application/json' "$(head_of /releases.json)"

for build in aaaa1111 bbbb2222; do
  check "빌드 자리 $build" "app(\"$build\")" "$(ask "$(url "/v/$build/client.js")")"
  check "빌드 자리의 화면 $build" "<p>$build</p>" "$(ask "$(url "/v/$build/index.html")")"
  check "빌드 자리의 설치 안내 $build" "<p>$build</p>" "$(ask "$(url "/v/$build/mobile/install/index.html")")"
done
check '빌드 파일은 오래 보관' immutable "$(head_of /v/bbbb2222/client.js)"
check '스크립트 형식' 'text/javascript' "$(head_of /v/bbbb2222/client.js)"
check 'PDF 워커 형식' 'text/javascript' "$(head_of /v/bbbb2222/pdf.worker.mjs)"
check '매니페스트 형식' 'application/manifest+json' "$(head_of /v/bbbb2222/manifest.webmanifest)"
check '그림 형식' 'image/png' "$(head_of /v/bbbb2222/icons/app.png)"
check '그림도 빌드 자리의 규칙을 따른다' immutable "$(head_of /v/bbbb2222/icons/app.png)"
check '화면의 보안 정책' "frame-ancestors 'none'" "$(head_of /v/bbbb2222/index.html)"
check '다이어그램 틀은 이 화면 안에 들어간다' "frame-ancestors 'self'" "$(head_of /v/bbbb2222/mermaid-frame.html)"
check '없는 빌드' 404 "$(status /v/cccc3333/client.js)"
check '빌드 폴더 목록은 보이지 않는다' 40 "$(status /v/)"
check '폴더 밖으로 나가지 못한다' 40 "$(ask -o /dev/null -w '%{http_code}' --path-as-is "$(url /v/../../releases.json)")"

use bbbb2222
check '바꾼 화면' '<p>bbbb2222</p>' "$(ask "$(url /)")"
check '앞 빌드도 계속 열린다' 'app("aaaa1111")' "$(ask "$(url /v/aaaa1111/client.js)")"
check '서비스 워커는 늘 새로 확인' 'cache-control: no-cache' "$(head_of /sw-web.js)"

render staging
nginx -s reload; sleep 1
for route in / /v/aaaa1111/index.html /v/bbbb2222/mobile/install/index.html /mobile/install; do
  check "시험 표시 $route" 'relay-environment" content="staging"' "$(ask "$(url "$route")")"
done
nginx -s stop
[ "$failed" = 0 ] || exit 1
printf '%s\n' '화면 nginx 설정 확인을 마쳤습니다.'
