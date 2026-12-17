import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { version } from "../package.json";
import { buildWeb } from "./build-web";

await buildWeb();
mkdirSync("dist", { recursive: true });
const outfile = process.platform === "win32" ? "dist/relay.exe" : "dist/relay";
const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"], { stdout: "pipe", stderr: "ignore" });
const result = await Bun.build({ entrypoints: ["src/index.ts"], compile: { outfile }, minify: true, target: "bun",
  // 데이터 서비스(server)가 쓰는 Nest가 있으면 부르는 선택 패키지. 설치하지 않았고 부르는 길도 없으므로 묶지 않는다. PGlite는 서버 시험만 쓴다.
  external: ["@nestjs/microservices", "@nestjs/microservices/*", "@nestjs/websockets", "@nestjs/websockets/*", "class-transformer", "class-transformer/*", "class-validator", "@electric-sql/pglite", "pg-native"],
  // 빌드 시각은 설치형 앱이 동봉한 relay.exe와 설치된 것 중 어느 쪽이 새것인지 가릴 때 쓴다(relay version --json).
  define: { "process.env.RELAY_BUILD_REVISION": JSON.stringify(revision.exitCode === 0 ? revision.stdout.toString().trim() : ""),
    "process.env.RELAY_APP_VERSION": JSON.stringify(version),
    // 공개한 운영 목록의 주소. 저장소에는 적지 않고 CI가 준다. 없으면 업데이트를 확인하지 못하는 빌드다.
    "process.env.RELAY_RELEASE_BASE": JSON.stringify(process.env.RELAY_RELEASE_BASE ?? ""),
    "process.env.RELAY_BUILT_AT": JSON.stringify(new Date().toISOString()) } });
if (!result.success) { for (const log of result.logs) console.error(log); process.exit(1); }
// 개발 산출물이라는 표식(src/environment.ts). 이 폴더에서 바로 띄운 relay는 설치해 쓰는 운영 자료와 훅을 건드리지 못한다.
writeFileSync("dist/relay-environment.json", `${JSON.stringify({ schemaVersion: 1, environment: "build" })}\n`);
// 앞선 빌드로 봇을 시험하며 생긴 실행 파일 사본(src/bots/native/runner.ts). 도는 중이면 지워지지 않고, 다음 빌드 때 다시 본다.
for (const name of readdirSync("dist")) if (/^relay-worker-\d+(\.exe)?$/.test(name)) try { unlinkSync(`dist/${name}`); } catch { /* 아직 쓰는 중이다 */ }
console.log(`Built ${outfile}`);
