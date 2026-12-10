import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('desktop/src/main/setup.ts')
P.rep('''import { spawn } from "node:child_process";''', '''import { execFile, spawn } from "node:child_process";''')
P.rep('''import { log } from "./log";
import { installedExe } from "./relay";''', '''import { installDecision, parseBuild, type RelayBuild } from "./install-decision";
import { log } from "./log";
import { installedExe } from "./relay";''')
P.rep('''/**
 * 설치된 relay.exe가 없거나 동봉한 것과 다르면 install-cli.ps1로 설치한다.
 * 스크립트가 ~/.local/bin 복사, PATH, relay:// 등록, Agent 훅·스킬 설치, 실행 중 서버 재시작까지 맡는다.
 * 패키지 전(개발)에는 설치하지 않고 있는 것을 쓴다.
 */''', '''/** relay.exe의 빌드 정보. 읽는 동안 훅을 다시 등록하지 않게 하고(동봉본 경로로 훅이 바뀌지 않도록), 이 명령이 없는 옛 실행 파일이면 null. */
function buildOf(exe: string): Promise<RelayBuild | null> {
  return new Promise((resolve) => {
    execFile(exe, ["version", "--json"], { env: { ...process.env, RELAY_SKIP_HOOK_INSTALL: "1" }, timeout: 15000, windowsHide: true, encoding: "utf8" },
      (error, stdout) => resolve(error ? null : parseBuild(stdout)));
  });
}
const describe = (build: RelayBuild | null) => (build ? `${build.version}${build.builtAt ? ` · ${build.builtAt}` : ""}` : "빌드 정보 없음");

/**
 * 설치된 relay.exe가 없거나, 동봉한 것이 더 나중에 빌드됐으면 install-cli.ps1로 설치한다(installDecision).
 * 저장소에서 따로 다시 설치한 더 새 CLI는 그대로 둔다. 스크립트가 ~/.local/bin 복사, PATH, relay:// 등록,
 * Agent 훅·스킬 설치, 실행 중 서버 재시작까지 맡는다. 패키지 전(개발)에는 설치하지 않고 있는 것을 쓴다.
 */''')
P.rep('''  if (current && sha256(current) === sha256(bundled)) return { exe: current, installed: false, output: "" };
  const script = bundledInstaller();''', '''  const same = Boolean(current) && sha256(current!) === sha256(bundled);
  const [installedBuild, bundledBuild] = current && !same ? await Promise.all([buildOf(current), buildOf(bundled)]) : [null, null];
  const decision = installDecision({ installed: Boolean(current), same, installedBuild, bundledBuild });
  if (decision === "same") return { exe: current, installed: false, output: "" };
  if (decision === "keep") {
    log("info", `설치된 relay.exe(${describe(installedBuild)})가 동봉본(${describe(bundledBuild)})보다 새것이라 그대로 씁니다.`);
    return { exe: current, installed: false, output: "" };
  }
  const script = bundledInstaller();''')
P.save()

P = Patch('scripts/build.ts')
P.rep('''  define: { "process.env.RELAY_BUILD_REVISION": JSON.stringify(revision.exitCode === 0 ? revision.stdout.toString().trim() : "") } });''',
      '''  // 빌드 시각은 설치형 앱이 동봉한 relay.exe와 설치된 것 중 어느 쪽이 새것인지 가릴 때 쓴다(relay version --json).
  define: { "process.env.RELAY_BUILD_REVISION": JSON.stringify(revision.exitCode === 0 ? revision.stdout.toString().trim() : ""),
    "process.env.RELAY_BUILT_AT": JSON.stringify(new Date().toISOString()) } });''')
P.save()

P = Patch('src/index.ts')
P.rep('''program.command("install-hooks")''', '''program.command("version").description("실행 파일의 버전·커밋·빌드 시각. 설치형 앱은 이 값으로 동봉한 relay.exe가 더 새것일 때만 설치를 바꾼다")
  .action((_o, c: Command) => {
    const info = { schemaVersion: 1, version, revision: process.env.RELAY_BUILD_REVISION || null, builtAt: process.env.RELAY_BUILT_AT || null };
    process.stdout.write(c.optsWithGlobals().json ? `${JSON.stringify(info)}\\n`
      : `Relay ${version}${info.revision ? ` · 커밋 ${info.revision.slice(0, 7)}` : ""}${info.builtAt ? ` · 빌드 ${info.builtAt}` : " · 소스 실행"}\\n`);
  });

program.command("install-hooks")''')
P.save()
