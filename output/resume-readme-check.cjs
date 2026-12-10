const { readFileSync, existsSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const cli = path.join(root, "node_modules/@playwright/test/cli.js");
const env = { ...process.env, PATH: path.join(root, "node_modules/.bin") + path.delimiter + process.env.PATH };
const previous = readFileSync(path.join(__dirname, "check-readme-setup.log"), "utf8").replace(/\x1b\[[0-9;]*m/g, "");
const completed = new Set([...previous.matchAll(/^\s*ok\s+\d+\s+(tests[\\/].+?\.spec\.ts):(\d+):\d+\s+›/gm)]
  .map(match => path.basename(match[1].replaceAll("\\", "/")) + ":" + match[2]));
const listed = spawnSync(process.execPath, [cli, "test", "--list", "--reporter=json"], { cwd: root, env, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
if (listed.status !== 0) throw new Error("Test discovery failed");
const report = JSON.parse(listed.stdout);
const specs = [];
function visit(suite) {
  for (const spec of suite.specs || []) specs.push(spec);
  for (const child of suite.suites || []) visit(child);
}
for (const suite of report.suites) visit(suite);
const key = spec => path.basename(spec.file) + ":" + spec.line;
if (completed.size !== 31 || specs.length !== 90 || [...completed].some(done => !specs.some(spec => key(spec) === done))) throw new Error("Completed test inventory differs");
const remaining = specs.filter(spec => !completed.has(key(spec)));
if (remaining.length !== 59) throw new Error("Remaining test count differs");
const locations = remaining.map(spec => {
  let file = path.resolve(root, spec.file);
  if (!existsSync(file)) file = path.resolve(root, "tests", spec.file);
  if (!existsSync(file)) throw new Error("Discovered test file missing");
  return path.relative(root, file).replaceAll("\\", "/") + ":" + spec.line;
});
console.log("재시작 전 완료한 브라우저 31개 유지, 남은 59개 재개");
const result = spawnSync(process.execPath, [cli, "test", ...locations], { cwd: root, env, stdio: "inherit", windowsHide: true });
process.exit(result.status ?? 1);
