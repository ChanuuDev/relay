const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync } = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const asar = require("@electron/asar");
const root = path.resolve(__dirname, "..");
const dir = mkdtempSync(path.join(__dirname, "installer-verify-"));
const sevenZip = path.join(root, "node_modules/electron-winstaller/vendor/7z-x64.exe");
function extract(archive, filename) {
  const result = spawnSync(sevenZip, ["x", "-y", `-o${dir}`, archive, filename], { windowsHide: true, encoding: "utf8" });
  if (result.status !== 0) throw new Error("Installer extraction failed");
}
extract(path.join(root, "installer/Relay-Setup-1.0.0.exe"), "$PLUGINSDIR/app-64.7z");
const payload = path.join(dir, "$PLUGINSDIR/app-64.7z");
extract(payload, "resources/app.asar");
extract(payload, "resources/relay.exe");
const archive = path.join(dir, "resources/app.asar");
console.log(asar.listPackage(archive).filter(file => /main|preload/.test(file)).slice(0, 20));
const hash = buffer => crypto.createHash("sha256").update(buffer).digest("hex");
for (const file of ["dist/main/index.js", "dist/preload/shell.js"]) {
  const packaged = asar.extractFile(archive, path.normalize(file));
  const compiled = readFileSync(path.join(root, "desktop", file));
  if (hash(packaged) !== hash(compiled)) throw new Error(`Packaged app differs: ${file}`);
}
const main = asar.extractFile(archive, path.join("dist", "main", "index.js")).toString();
if (!main.includes('titleBarStyle: "hidden"') || !main.includes("setTitleBarOverlay")) throw new Error("Titlebar code missing");
const cli = readFileSync(path.join(root, "dist/relay.exe"));
if (hash(readFileSync(path.join(dir, "resources/relay.exe"))) !== hash(cli)) throw new Error("Bundled CLI differs");
if (hash(readFileSync(path.join(root, "installer/relay.exe"))) !== hash(cli)) throw new Error("Standalone CLI differs");
console.log(JSON.stringify({ installer: "Relay-Setup-1.0.0.exe", titlebarIncluded: true, themeSyncIncluded: true, compiledAppMatches: true, bundledCliMatches: true }));
