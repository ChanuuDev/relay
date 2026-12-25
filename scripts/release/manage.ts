import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { assetUrl, fetchIndex } from "../../src/release/source";
import { changedComponents, currentRelease, judge, type Candidate, type ReleaseIndex, type Verification } from "../../src/release/manifest";
import { pour, POUR } from "../../src/load/pour";
import { fileRecord } from "./components";
import { loadIndex } from "./index-file";
import { REQUIRED } from "./required";
import { movedBase } from "./tally";

/* 이 PC에서 후보와 운영을 다루는 명령. GitHub CLI(gh)의 로그인을 쓴다. 설치된 Relay는 건드리지 않는다.
   bun scripts/release/manage.ts list                                  지금 운영과 보관 중인 후보
   bun scripts/release/manage.ts show --candidate <ID>                 후보의 구성·확인 기록·공개할 수 있는지
   bun scripts/release/manage.ts pull --candidate <ID>                 후보의 파일을 dist/candidates/<ID>에 받는다(시험 설치용)
   bun scripts/release/manage.ts pull --production                     공개한 운영 파일을 installer/에 받는다
   bun scripts/release/manage.ts record --candidate <ID> --name staging --result pass [--snapshot <세대>] [--note <글>] [--index <파일>]   확인 기록을 남긴다. --index는 확인을 시작할 때 받은 운영 목록이며, 그 뒤 운영이 바뀌었으면 남기지 않는다
   bun scripts/release/manage.ts verify --candidate <ID>                  upgrade·clients 확인을 다시 부탁한다(후보를 만들 때 저절로 돌며, 통과하면 기록까지 남는다)
   bun scripts/release/manage.ts publish --candidate <ID> [--reason <글>]        공개를 부탁한다(GitHub에서 승인해야 바뀐다)
   bun scripts/release/manage.ts withdraw --release <ID> --reason <글>           철회를 부탁한다(GitHub에서 승인해야 바뀐다) */

const { values, positionals } = parseArgs({ allowPositionals: true, options: { candidate: { type: "string" }, production: { type: "boolean" }, release: { type: "string" }, name: { type: "string" }, result: { type: "string" }, snapshot: { type: "string" }, note: { type: "string" }, reason: { type: "string" }, index: { type: "string" }, scope: { type: "string", default: "auto" } } });
const root = path.resolve(import.meta.dir, "../..");
const gh = (args: string[]) => {
  const run = Bun.spawnSync(["gh", ...args], { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString().trim() || `gh ${args[0]} 실패`);
  return run.stdout.toString();
};
const slug = () => gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]).trim();
const candidateId = () => /^c-\d+\.\d+\.\d+-[0-9a-f]{12}-\d+$/.test(values.candidate ?? "") ? values.candidate! : (() => { throw new Error("--candidate에 후보 ID(c-…)를 주세요."); })();

async function production(): Promise<ReleaseIndex> {
  process.env.RELAY_RELEASE_BASE ||= `https://github.com/${slug()}/releases/download/`;
  try { return (await fetchIndex()).index; } catch (error) {
    // 아직 한 번도 공개하지 않았으면 목록이 없다. 그 밖의 까닭(서명 불일치 등)은 그대로 알린다.
    if ((error as Error).message === "HTTP 404") return loadIndex();
    throw error;
  }
}
function candidate(id: string): Candidate {
  const folder = mkdtempSync(path.join(tmpdir(), "relay-candidate-"));
  try {
    gh(["release", "download", id, "--dir", folder, "--pattern", "candidate.json", "--pattern", "verification-*.json"]);
    const records = readdirSync(folder).filter((name) => name.startsWith("verification-")).map((name) => JSON.parse(readFileSync(path.join(folder, name), "utf8")) as Verification);
    const found = JSON.parse(readFileSync(path.join(folder, "candidate.json"), "utf8")) as Candidate;
    return { ...found, verification: [...found.verification, ...records].sort((a, b) => a.at.localeCompare(b.at)) };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
function report(item: Candidate, index: ReleaseIndex) {
  const current = currentRelease(index), scope = changedComponents(item, current);
  console.log(`후보 ${item.id} · ${item.version} · ${item.kind === "hotfix" ? "긴급 패치" : "일반"}\n바뀐 구성: ${scope.join(", ") || "없음"}`);
  for (const record of item.verification) console.log(`확인 ${record.name}: ${record.passed ? "통과" : "실패"} · 기준 ${record.against ?? "없음"}${record.snapshot ? ` · 자료 ${record.snapshot}` : ""}${record.note ? ` · ${record.note}` : ""}`);
  const problems = judge(item, index, { scope, expected: index.current, required: [...REQUIRED[item.kind]] });
  for (const problem of problems) console.log(`- ${problem.message}`);
  console.log(problems.length ? "아직 공개할 수 없습니다." : "공개할 수 있습니다.");
  return problems.length === 0;
}

const action = positionals[0];
if (action === "list") {
  const current = currentRelease(await production());
  console.log(`운영 ${current?.version ?? "없음"}${current ? ` (${current.id})` : ""}`);
  const rows = (JSON.parse(gh(["release", "list", "--limit", "100", "--json", "tagName,isDraft,createdAt"])) as { tagName: string; isDraft: boolean; createdAt: string }[]).filter((row) => row.isDraft && row.tagName.startsWith("c-"));
  console.log(rows.length ? rows.map((row) => `후보 ${row.tagName} · ${new Date(row.createdAt).toLocaleString("sv-SE").slice(0, 16)}`).join("\n") : "보관 중인 후보가 없습니다.");
} else if (action === "show") {
  report(candidate(candidateId()), await production());
} else if (action === "pull" && values.production) {
  const index = await production(), current = currentRelease(index);
  if (!current || !index.sequence) throw new Error("아직 공개한 운영 파일이 없습니다.");
  const out = path.join(root, "installer"), { setup, cli } = current.components;
  mkdirSync(out, { recursive: true });
  for (const [component, files] of [[cli, cli.files!], [setup, setup.files!]] as const) for (const file of files) {
    const response = await fetch(assetUrl(process.env.RELAY_RELEASE_BASE!, component.version, file.name));
    if (!response.ok) throw new Error(`${file.name}을 받지 못했습니다(HTTP ${response.status}).`);
    const target = path.join(out, file.name), part = `${target}.part`;
    if ((await pour(response.body!, part, { perSecond: POUR.download })).sha256 !== file.sha256) { rmSync(part); throw new Error(`운영 목록과 다른 파일입니다: ${file.name}`); }
    rmSync(target, { force: true });
    writeFileSync(target, readFileSync(part)); rmSync(part);
  }
  const keep = setup.files![0]!.name;
  for (const name of readdirSync(out)) if (/^Relay-Setup-.*\.exe$/.test(name) && name !== keep) rmSync(path.join(out, name));
  console.log(`운영 ${current.version}의 설치 파일을 installer/에 두었습니다.`);
} else if (action === "pull") {
  const id = candidateId(), out = path.join(root, "dist", "candidates", id);
  mkdirSync(out, { recursive: true });
  // 초안의 파일은 로그인이 있어야 받는다. gh의 출력을 조금씩 읽어, 쓰고 있는 Relay의 회선과 디스크를 차지하지 않게 한다.
  for (const asset of (JSON.parse(gh(["release", "view", id, "--json", "assets"])) as { assets: { name: string; apiUrl: string }[] }).assets) {
    if (path.basename(asset.name) !== asset.name) throw new Error(`받을 수 없는 파일 이름입니다: ${asset.name}`);
    const child = Bun.spawn(["gh", "api", "-H", "Accept: application/octet-stream", asset.apiUrl], { cwd: root, stdout: "pipe", stderr: "ignore", windowsHide: true });
    await pour(child.stdout, path.join(out, asset.name), { perSecond: POUR.download });
    if (await child.exited !== 0) throw new Error(`${asset.name}을 받지 못했습니다.`);
  }
  const item = JSON.parse(readFileSync(path.join(out, "candidate.json"), "utf8")) as Candidate;
  for (const component of Object.values(item.components)) for (const file of component.files ?? []) if (fileRecord(path.join(out, file.name)).sha256 !== file.sha256) throw new Error(`후보를 만들 때와 다른 파일입니다: ${file.name}`);
  console.log(`후보 파일을 받았습니다: ${path.relative(root, out)}`);
} else if (action === "record") {
  const id = candidateId(), index = await production();
  if (!["upgrade", "clients", "staging", "reproduce"].includes(values.name ?? "") || !["pass", "fail"].includes(values.result ?? "")) throw new Error("--name과 --result를 확인하세요.");
  const moved = values.index ? movedBase(await loadIndex(values.index), index) : null;
  if (moved) throw new Error(moved);
  const at = new Date().toISOString(), folder = mkdtempSync(path.join(tmpdir(), "relay-record-"));
  const record: Verification & { candidate: string } = { candidate: id, name: values.name!, passed: values.result === "pass", against: index.current, snapshot: values.snapshot ?? null, at, ...(values.note ? { note: values.note } : {}) };
  const file = path.join(folder, `verification-${values.name}-${at.replace(/\D/g, "").slice(0, 14)}.json`);
  try { writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`); gh(["release", "upload", id, file]); } finally { rmSync(folder, { recursive: true, force: true }); }
  console.log(`${record.name}: ${record.passed ? "통과" : "실패"} · 기준 ${record.against ?? "없음"}`);
} else if (action === "verify") {
  gh(["workflow", "run", "verify.yml", "--ref", "main", "-f", `candidate=${candidateId()}`]);
  console.log("공개 전 확인을 다시 부탁했습니다. GitHub의 verify 작업이 끝나면 기록이 남습니다. 운영은 바뀌지 않습니다.");
} else if (action === "publish") {
  const id = candidateId(), index = await production(), item = candidate(id);
  if (!report(item, index)) process.exit(1);
  if (item.kind === "hotfix" && !values.reason?.trim()) throw new Error("긴급 패치는 알림에 보일 까닭 한 줄(--reason)이 필요합니다.");
  gh(["workflow", "run", "release.yml", "--ref", "main", "-f", "action=publish", "-f", `candidate=${id}`, "-f", `expected=${index.current ?? ""}`, "-f", `scope=${values.scope}`, "-f", `reason=${values.reason ?? ""}`]);
  console.log("공개를 부탁했습니다. GitHub의 release 작업에서 승인하면 운영이 바뀝니다.");
} else if (action === "withdraw") {
  const index = await production();
  if (!index.releases.some((release) => release.id === values.release && !release.withdrawn)) throw new Error("--release에 공개 중인 릴리스 ID(r-…)를 주세요.");
  if (!values.reason?.trim()) throw new Error("--reason에 철회하는 까닭을 주세요.");
  gh(["workflow", "run", "release.yml", "--ref", "main", "-f", "action=withdraw", "-f", `release=${values.release}`, "-f", `reason=${values.reason}`]);
  console.log("철회를 부탁했습니다. GitHub의 release 작업에서 승인하면 새 설치가 막히고 서버가 직전 운영으로 돌아갑니다.");
} else {
  throw new Error("list, show, pull, record, verify, publish, withdraw 가운데 하나를 주세요.");
}
