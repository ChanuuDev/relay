#!/bin/sh
cd /c/workspace/agent-session-chain
node_modules/.bin/bun run src/index.ts web --close --port 7493 --data-dir "C:/workspace/agent-session-chain/output/office/kit/devdata" >/dev/null 2>&1
npm run build:web 2>&1 | tail -1
(node_modules/.bin/bun run src/index.ts web --headless --port 7493 --data-dir "C:/workspace/agent-session-chain/output/office/kit/devdata" > output/office/kit/server.log 2>&1 &)
sleep 3
curl -s -o /dev/null -w "health %{http_code}\n" http://127.0.0.1:7493/api/v1/health
