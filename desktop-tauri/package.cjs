const { copyFileSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { version } = require("./package.json");

const root = path.resolve(__dirname, "..");
const release = path.join(root, "installer");
const cli = path.join(root, "dist", "relay.exe");
if (JSON.parse(execFileSync(cli, ["version", "--json"])).version !== version) {
  throw new Error("Run npm run build in the repository root first.");
}
mkdirSync(release, { recursive: true });
copyFileSync(cli, path.join(release, "relay.exe"));
const canonical = readFileSync(path.join(root, "scripts", "install-cli.ps1"), "utf8");
const installer = canonical.replace(/^    \[string\]\$ExecutablePath = .*$/m, "    [string]$ExecutablePath = (Join-Path $PSScriptRoot 'relay.exe'),");
if (installer === canonical) throw new Error("설치 스크립트의 실행 파일 기본 경로를 찾지 못했습니다.");
writeFileSync(path.join(release, "install-cli.ps1"), installer);
writeFileSync(path.join(release, "install.cmd"), '@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-cli.ps1" -Force %*\r\nexit /b %errorlevel%\r\n');

execFileSync(process.env.MAKENSIS || "makensis", ["/V2", "/DVERSION=" + version, "setup.nsi"], {
  cwd: __dirname, stdio: "inherit", windowsHide: true,
});
const setup = "Relay-Setup-" + version + ".exe";
for (const name of readdirSync(release)) {
  if (/^Relay-Setup-\d+\.\d+\.\d+\.exe(\.blockmap)?$/i.test(name) && name !== setup) {
    unlinkSync(path.join(release, name));
  }
}
console.log("Created installer/" + setup + ", relay.exe, install-cli.ps1, install.cmd");
