// 설치 시험(trial-setup.ps1)이 쓰는 서명된 목록을 그 자리에서 만든다: node trial-release.mjs <목록> <공개키 파일> <버전> <relay.exe> <앱>
// 목록과 이름만 같고 해시가 다른 <목록>.other도 함께 둔다. 키는 이 실행에서만 쓰고 버린다.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";

const [list, keyFile, version, cli, app] = process.argv.slice(2);
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
const plain = (value) => Buffer.from(value, "base64url").toString("base64");
writeFileSync(keyFile, JSON.stringify({ keys: [{ id: "trial", n: plain(jwk.n), e: plain(jwk.e) }] }));
const record = (file) => ({ name: file.split(/[\\/]/).pop(), sha256: createHash("sha256").update(readFileSync(file)).digest("hex"), size: statSync(file).size });
const write = (file, change) => {
  const component = (path) => ({ version, build: "", source: "trial", candidate: "trial", files: [change(record(path))] });
  const components = { api: { ...component(cli), files: undefined, digest: `sha256:${"0".repeat(64)}` }, web: component(cli), cli: component(cli), app: component(app), setup: component(cli) };
  const release = { id: `r-${version}`, version, kind: "regular", candidate: "trial", commit: "0".repeat(40), publishedAt: new Date().toISOString(), notes: [], reason: null, withdrawn: null, changed: [], components,
    database: { migrations: [] }, clients: { minimum: "0.0.0", upgradeFrom: "0.0.0" }, fixes: [], previous: null };
  const payload = Buffer.from(JSON.stringify({ schemaVersion: 1, environment: "production", sequence: 1, issuedAt: new Date().toISOString(), current: release.id, releases: [release], requiredFixes: [] }));
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, payload: payload.toString("base64"), signatures: [{ key: "trial", signature: sign("sha256", payload, privateKey).toString("base64") }] }));
};
write(list, (item) => item);
write(`${list}.other`, (item) => ({ ...item, sha256: "0".repeat(64) }));
