// Tauri·브라우저 검증 전용 NestJS/PGlite 서버. 토큰은 임시 파일로만 넘긴다.
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { openPglite } from "../../server/dist/db/database.js";
import { createApp } from "../../server/dist/app.js";
import { AuthService } from "../../server/dist/auth/auth.service.js";
const directory = process.argv[2];
// 넷째 인자: local이면 그 PC만 쓰는 데이터 서비스로, device면 등록한 기기까지 마련해 둔다(채팅을 PostgreSQL에 두는 시험).
const place = process.argv[4] ?? "";
// 다섯째 인자: local의 빌드 이름. 화면 서버는 자기와 다른 빌드로 뜬 데이터 서비스를 바꿔 켜므로, 빌드한 relay.exe로 시험할 때 그 이름을 넘긴다.
const build = process.argv[5] || "dev";
const files = path.join(directory, "remote-files");
mkdirSync(files, { recursive: true });
writeFileSync(path.join(files, "remote-note.txt"), "원격 파일 내용");
const { db, close } = await openPglite();
const app = await createApp(db, { databaseUrl: null, port: 0, retentionDays: 30, filesRoot: files, build: place === "local" ? build : "fixture", bootstrapUser: "tester", logLevel: "error", ...(place === "local" ? { local: true, filesRoot: null } : {}) }, { schedule: false, log: false, ...(place === "local" ? { setup: (server) => server.use((request, response, next) => { response.setHeader("Relay-Pid", String(process.pid)); response.setHeader("Relay-Environment", process.env.RELAY_FIXTURE_ENVIRONMENT || "build"); next(); }) } : {}) });
const auth = app.get(AuthService);
const user = await auth.bootstrap("tester");
const { token } = await auth.createToken(user.id, "fixture");
// 포트는 부른 쪽이 정해 준다(fetch와 브라우저가 막는 포트를 피한 것, tests/web-helpers.ts의 freePort).
await app.listen(Number(process.argv[3]) || 0, "127.0.0.1");
const { port } = app.getHttpServer().address();
const url = `http://127.0.0.1:${port}`;
if (!place) await fetch(url + "/api/v1/sessions", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ provider: "openai", agent: "codex", sessionId: "fixture-session", summary: "다른 PC에서 남긴 기록", cwd: "C:/fixture" }) });
const ask = async (route, body) => (await fetch(url + route, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
const device = place ? { deviceId: (await ask("/api/v1/devices/register", { name: "시험 PC", platform: "win32" })).device.id, backendId: (await ask("/api/v1/storage")).backendId } : {};
writeFileSync(path.join(directory, "fixture.json"), JSON.stringify({ url, token, port, ...device }), { mode: 0o600 });
process.stdout.write("ready\n");
const stop = async () => { app.getHttpServer().closeAllConnections(); await app.close(); await close(); process.exit(0); };
process.on("SIGTERM", stop); process.on("SIGINT", stop);
process.stdin.resume(); process.stdin.on("end", stop);
