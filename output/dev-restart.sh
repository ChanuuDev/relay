#!/usr/bin/env bash
# 수동 확인용 개발 서버(포트 7791)를 새 묶음으로 다시 띄운다(커밋하지 않음).
cd /c/workspace/agent-session-chain || exit 1
D="$(cygpath -w "$PWD/output/dev-data")"
node_modules/.bin/bun run src/index.ts web --close --port 7791 --data-dir "$D" >/dev/null 2>&1
npm run build:web >/dev/null 2>&1 || { echo "build:web failed"; exit 1; }
(RELAY_SKIP_HOOK_INSTALL=1 node_modules/.bin/bun run src/index.ts web --data-dir "$D" --port 7791 > output/dev-server.log 2>&1 &)
for i in $(seq 1 15); do
  sleep 1
  c=$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:7791/api/v1/health)
  [ "$c" = 200 ] && { echo "dev server up"; exit 0; }
done
echo "dev server failed"; tail -5 output/dev-server.log; exit 1
