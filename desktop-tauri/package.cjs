// 한 커밋의 Windows 배포물을 그 빌드만의 폴더에 모은다: node package.cjs [출력 폴더]
// 운영 배포 폴더(installer/)와 다른 후보의 파일은 건드리지 않는다. 운영 파일은 공개한 것만 scripts/release/manage.ts pull --production으로 내려받는다.
const { copyFileSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { version } = require("./package.json");

const root = path.resolve(__dirname, "..");
const cli = path.join(root, "dist", "relay.exe");
const info = JSON.parse(execFileSync(cli, ["version", "--json"], { env: { ...process.env, RELAY_SKIP_HOOK_INSTALL: "1" } }));
const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
if (info.version !== version || info.revision !== revision) throw new Error("Run npm run build in the repository root first.");
const out = path.resolve(process.argv[2] || process.env.RELAY_PACKAGE_DIR || path.join(root, "dist", "candidates", `${version}-${revision.slice(0, 12)}`));
if (out === path.join(root, "installer")) throw new Error("installer/에는 공개한 운영 파일만 둡니다.");
mkdirSync(out, { recursive: true });
copyFileSync(cli, path.join(out, "relay.exe"));
const canonical = readFileSync(path.join(root, "scripts", "install-cli.ps1"), "utf8");
const installer = canonical.replace(/^    \[string\]\$ExecutablePath = .*$/m, "    [string]$ExecutablePath = (Join-Path $PSScriptRoot 'relay.exe'),");
if (installer === canonical) throw new Error("설치 스크립트의 실행 파일 기본 경로를 찾지 못했습니다.");
writeFileSync(path.join(out, "install-cli.ps1"), installer);
copyFileSync(path.join(root, "scripts", "release-gate.ps1"), path.join(out, "release-gate.ps1"));
copyFileSync(path.join(root, "src", "release", "keys.json"), path.join(out, "release-keys.json"));
writeFileSync(path.join(out, "install.cmd"), '@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-cli.ps1" -Force %*\r\nexit /b %errorlevel%\r\n');
// Windows는 대소문자만 다른 이름을 구분하지 않으므로 앱 실행 파일은 relay.exe와 다른 이름으로 둔다.
copyFileSync(path.join(__dirname, "target", "release", "relay-preview.exe"), path.join(out, "Relay-App.exe"));
copyFileSync(path.join(__dirname, "target", "release", "WebView2Loader.dll"), path.join(out, "WebView2Loader.dll"));

execFileSync(process.env.MAKENSIS || "makensis", ["/V2", "/DVERSION=" + version, "/DSOURCE=" + out, "/DOUT=" + out, "setup.nsi"], {
  cwd: __dirname, stdio: "inherit", windowsHide: true,
});
console.log(`Created ${path.relative(root, out)}: Relay-Setup-${version}.exe, relay.exe, Relay-App.exe`);
