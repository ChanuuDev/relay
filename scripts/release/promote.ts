import { createPrivateKey, createPublicKey } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import keyFile from "../../src/release/keys.json";
import { changedComponents, COMPONENTS, currentRelease, judge, openIndex, publish, sealIndex, withdraw, type Candidate, type ComponentName, type Release, type ReleaseIndex, type Verification } from "../../src/release/manifest";
import { fileRecord } from "./components";
import { loadIndex } from "./index-file";
import { REQUIRED } from "./required";

/* 공개 작업(release.yml)이 부른다. 무엇을 올릴지는 준 후보 ID로만 정하고, main의 최신 커밋이나 latest를 보지 않는다.
   bun scripts/release/promote.ts plan    --candidate <폴더> --index <파일> --expected <운영 릴리스> [--scope auto|api,web]   판정만 한다
   bun scripts/release/promote.ts files   --candidate <폴더> --index <파일> --scope …                                       받은 파일의 해시를 대조한다
   bun scripts/release/promote.ts publish --candidate <폴더> --index <파일> --expected … --scope … [--reason …] --out <파일>   서명한 새 목록을 만든다(RELEASE_SIGNING_KEY)
   bun scripts/release/promote.ts withdraw --release <ID> --reason <글> --index <파일> --out <파일>                          철회한 목록을 만든다
   bun scripts/release/promote.ts server  --index <파일>                                                                   서버를 지금 운영 목록에 맞출 때 쓸 값을 낸다 */

const { values, positionals } = parseArgs({ allowPositionals: true, options: { candidate: { type: "string" }, index: { type: "string" }, expected: { type: "string" }, scope: { type: "string", default: "auto" }, reason: { type: "string" }, release: { type: "string" }, out: { type: "string" } } });
const action = positionals[0];

function output(name: string, value: string) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
const loadCandidate = (folder: string): Candidate => {
  const candidate = JSON.parse(readFileSync(path.join(folder, "candidate.json"), "utf8")) as Candidate;
  // 확인 기록은 후보를 만든 뒤에 하나씩 더해진다. 파일마다 하나다.
  const records = [...new Bun.Glob("verification-*.json").scanSync(folder)].map((file) => JSON.parse(readFileSync(path.join(folder, file), "utf8")) as Verification & { candidate: string });
  for (const record of records) if (record.candidate !== candidate.id) throw new Error("다른 후보의 확인 기록이 섞여 있습니다.");
  return { ...candidate, verification: [...candidate.verification, ...records].sort((a, b) => a.at.localeCompare(b.at)) };
};
const scopeOf = (candidate: Candidate, current: Release | null): ComponentName[] => values.scope === "auto" ? changedComponents(candidate, current)
  : values.scope!.split(",").map((name) => { if (!(COMPONENTS as readonly string[]).includes(name)) throw new Error(`모르는 구성: ${name}`); return name as ComponentName; });

function seal(index: ReleaseIndex): string {
  const secret = process.env.RELEASE_SIGNING_KEY;
  if (!secret) throw new Error("서명 키가 없습니다. 보호된 production 환경에서만 공개합니다.");
  const { n, e } = createPublicKey(createPrivateKey(secret)).export({ format: "jwk" }) as { n: string; e: string };
  const plain = (value: string) => Buffer.from(value, "base64").toString("base64url");
  const key = keyFile.keys.find((item) => plain(item.n) === n && plain(item.e) === e);
  if (!key) throw new Error("저장소의 공개키와 짝이 맞지 않는 서명 키입니다.");
  const envelope = sealIndex(index, key.id, secret);
  openIndex(envelope, keyFile.keys);
  return envelope;
}

const index = await loadIndex(values.index);
const current = currentRelease(index);
if (action === "withdraw") {
  if (!values.release || !values.reason?.trim() || !values.out) throw new Error("--release, --reason, --out이 필요합니다.");
  const next = withdraw(index, values.release, values.reason.trim(), new Date().toISOString());
  writeFileSync(values.out, seal(next));
  output("current", next.current ?? "");
  console.log(`${values.release}을 철회했습니다. 지금 운영은 ${next.current ?? "없음"}입니다.`);
} else if (action === "server") {
  if (!current) throw new Error("운영 릴리스가 없습니다.");
  const { api, web } = current.components;
  if (/^sha256:0+$/.test(api.digest!)) throw new Error("운영 이미지의 digest를 모릅니다.");
  output("version", current.version); output("digest", api.digest!); output("api_build", api.build); output("web_build", web.build); output("web_version", web.version);
  console.log(`서버를 운영 ${current.version}에 맞춥니다: API ${api.version} · 화면 ${web.version}`);
} else if (action === "plan" || action === "files" || action === "publish") {
  const folder = values.candidate ?? (() => { throw new Error("--candidate가 필요합니다."); })();
  const candidate = loadCandidate(folder), scope = scopeOf(candidate, current);
  if (action === "files") {
    for (const name of scope) for (const file of candidate.components[name].files ?? []) {
      const target = path.join(folder, file.name);
      if (!existsSync(target)) throw new Error(`후보의 파일이 없습니다: ${file.name}`);
      const found = fileRecord(target);
      if (found.sha256 !== file.sha256 || found.size !== file.size) throw new Error(`후보를 만들 때와 다른 파일입니다: ${file.name}`);
    }
    console.log(`후보의 파일 해시가 모두 맞습니다(${scope.join(", ")}).`);
  } else {
    const problems = judge(candidate, index, { scope, expected: values.expected || null, required: [...REQUIRED[candidate.kind]] });
    if (candidate.kind === "hotfix" && scope.includes("setup") && !values.reason?.trim()) problems.push({ code: "REASON", message: "앱을 바꾸는 긴급 패치는 알림에 보일 까닭 한 줄(--reason)이 필요합니다." });
    console.log(`운영 ${current?.version ?? "없음"} → 후보 ${candidate.version} (${candidate.id})`);
    console.log(`바꿀 구성: ${scope.join(", ") || "없음"} · 새 DB 변경: ${candidate.database.migrations.filter((name) => !current?.database.migrations.includes(name)).join(", ") || "없음"}`);
    for (const problem of problems) console.log(`- [${problem.code}] ${problem.message}`);
    if (problems.length) { console.log("공개하지 않습니다."); process.exit(1); }
    output("scope", scope.join(",")); output("version", candidate.version); output("commit", candidate.commit); output("kind", candidate.kind);
    output("digest", candidate.components.api.digest!); output("api_build", candidate.components.api.build); output("web_build", candidate.components.web.build); output("current_api_build", current?.components.api.build ?? "-");
    output("migrates", String(candidate.database.migrations.some((name) => !current?.database.migrations.includes(name))));
    if (action === "publish") {
      const next = publish(index, candidate, { scope, reason: values.reason?.trim() || null, at: new Date().toISOString() });
      writeFileSync(values.out ?? (() => { throw new Error("--out이 필요합니다."); })(), seal(next));
      console.log(`${next.current}의 서명한 목록을 만들었습니다.`);
    } else console.log("공개할 수 있습니다.");
  }
} else throw new Error("plan, files, publish, withdraw, server 가운데 하나를 주세요.");
