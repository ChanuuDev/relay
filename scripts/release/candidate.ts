import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { version } from "../../package.json";
import { breakingStatements, currentRelease, type Candidate, type Components } from "../../src/release/manifest";
import { checkHotfix, combine, fileRecord, fixesIn, git, notesFor, sourceHash, touchedSince } from "./components";
import { loadIndex } from "./index-file";

/* 한 커밋에서 만든 파일들의 목록을 적는다. CI의 candidate 작업이 부르고, 파일과 함께 보관한다. 여기 적힌 해시가 그대로 운영에 올라간다.
   bun scripts/release/candidate.ts --digest sha256:… --web web.tgz --windows <폴더> --run <실행 번호> [--index <운영 목록>] --out candidate.json */

const { values } = parseArgs({ options: { digest: { type: "string" }, web: { type: "string" }, windows: { type: "string" }, run: { type: "string", default: "0" }, index: { type: "string" }, out: { type: "string" }, kind: { type: "string" },
  // 파일을 만들며 함께 본 확인(이름:설명). 공개에 꼭 있어야 하는 확인은 아니고, 후보 화면에 근거로 보인다.
  checked: { type: "string", multiple: true } } });
const need = (name: "digest" | "web" | "windows" | "out") => values[name] ?? (() => { throw new Error(`--${name}이 필요합니다.`); })();

const commit = git(["rev-parse", "HEAD"]).trim();
if (git(["status", "--porcelain", "--untracked-files=no"]).trim()) throw new Error("커밋하지 않은 변경이 있는 채로는 후보를 만들지 않습니다.");
const index = await loadIndex(values.index);
const current = currentRelease(index);
const id = `c-${version}-${commit.slice(0, 12)}-${values.run}`;
const windows = need("windows");
const info = JSON.parse(readFileSync(path.join(windows, "build.json"), "utf8")) as { revision: string; version: string; build: string };
// 원격 이미지와 Windows 파일이 다른 커밋에서 나오면 짝이 맞지 않는 후보가 된다.
if (info.revision !== commit || info.version !== version) throw new Error("Windows 파일을 만든 커밋이나 버전이 후보와 다릅니다.");
const digest = need("digest");
if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw new Error("이미지 digest가 없습니다.");
const web = need("web");
const webBuild = (JSON.parse(Bun.spawnSync(["tar", "-xzOf", web, "./build.json"]).stdout.toString()) as { build: string }).build;
const common = { version, candidate: id };
const cli = sourceHash("cli"), app = sourceHash("app");
const components: Components = {
  api: { ...common, build: commit.slice(0, 12), source: sourceHash("api"), digest },
  web: { ...common, build: webBuild, source: webBuild, files: [fileRecord(web, "web.tgz")] },
  cli: { ...common, build: info.build, source: cli, files: [fileRecord(path.join(windows, "relay.exe"))] },
  app: { ...common, build: "", source: app, files: [fileRecord(path.join(windows, "Relay-App.exe")), fileRecord(path.join(windows, "WebView2Loader.dll"))] },
  setup: { ...common, build: "", source: combine(cli, app, sourceHash("installer")), files: [`Relay-Setup-${version}.exe`, "install-cli.ps1", "install.cmd", "release-gate.ps1", "release-keys.json"].map((name) => fileRecord(path.join(windows, name))) },
};
const migrations = readdirSync("server/drizzle").filter((file) => file.endsWith(".sql")).sort();
const known = new Set(current?.database.migrations ?? []);
const branch = values.kind ?? process.env.GITHUB_REF_NAME ?? git(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
if (branch === "hotfix" || branch.startsWith("hotfix/")) checkHotfix(current?.commit ?? "", commit);
const support = JSON.parse(readFileSync("deploy/compatibility.json", "utf8")) as Candidate["clients"];
const candidate: Candidate = {
  schemaVersion: 1, id, kind: branch === "hotfix" || branch.startsWith("hotfix/") ? "hotfix" : "regular", commit, version, createdAt: new Date().toISOString(), components,
  database: { migrations, breaking: breakingStatements(Object.fromEntries(migrations.filter((file) => !known.has(file)).map((file) => [file, readFileSync(`server/drizzle/${file}`, "utf8")]))) },
  clients: { minimum: support.minimum, upgradeFrom: support.upgradeFrom },
  fixes: fixesIn(), notes: notesFor(version, readFileSync("CHANGELOG.md", "utf8")),
  touched: current ? touchedSince(current.commit) : null,
  verification: (values.checked ?? []).map((item) => { const [name, ...note] = item.split(":"); return { name: name!, passed: true, against: index.current, at: new Date().toISOString(), ...(note.length ? { note: note.join(":") } : {}) }; }),
};
writeFileSync(need("out"), `${JSON.stringify(candidate, null, 2)}\n`);
console.log(`후보 ${id} · ${candidate.kind === "hotfix" ? "긴급 패치" : "일반"} · 운영 ${current?.version ?? "없음"} 기준 · 새 DB 변경 ${migrations.filter((file) => !known.has(file)).length}건`);
