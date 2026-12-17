import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { COMPONENTS, emptyIndex, publish, sealIndex, type Candidate, type Component, type ComponentName, type ReleaseIndex, type ReleaseKey } from "../src/release/manifest";

/* 시험용 서명 키와 공개 목록. 단위 시험과 화면 시험이 함께 쓴다. */

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
export const at = "2026-12-17T00:00:00.000Z";

export function testKey(id = "test"): { id: string; secret: string; keys: ReleaseKey[] } {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = createPublicKey(pair.publicKey.export({ type: "spki", format: "pem" }) as string).export({ format: "jwk" }) as { n: string; e: string };
  // 배포하는 공개키와 같은 꼴(보통 base64)로 둔다. PowerShell 문지기와 앱이 같은 파일을 읽는다.
  const plain = (value: string) => Buffer.from(value, "base64url").toString("base64");
  return { id, secret: pair.privateKey.export({ type: "pkcs8", format: "pem" }) as string, keys: [{ id, n: plain(jwk.n), e: plain(jwk.e) }] };
}

const commit = (seed: string) => sha256(seed).slice(0, 40);
export function candidate(version: string, change: Partial<Record<ComponentName, string>> = {}, extra: Partial<Candidate> = {}): Candidate {
  const id = extra.id ?? `c-${version}-${commit(version).slice(0, 12)}-1`;
  const component = (name: ComponentName): Component => ({ version, build: `${name}-${change[name] ?? "base"}`, source: change[name] ?? "base", candidate: id,
    ...(name === "api" ? { digest: `sha256:${sha256(`${version}${name}`)}` } : { files: [{ name: `${name}-${version}.bin`, sha256: sha256(`${version}${name}`), size: 100 }] }) });
  return { schemaVersion: 1, id, kind: "regular", commit: commit(version), version, createdAt: at, components: Object.fromEntries(COMPONENTS.map((name) => [name, component(name)])) as Candidate["components"],
    database: { migrations: ["0001.sql"], breaking: [] }, clients: { minimum: "2.10.0", upgradeFrom: "2.10.0" }, fixes: [], notes: ["바뀐 점"], touched: { server: true, client: true }, verification: [], ...extra };
}
export const released = (index: ReleaseIndex, item: Candidate, scope: ComponentName[] = [...COMPONENTS], reason: string | null = null) => publish(index, item, { scope, at, reason });
export const first = (version = "2.12.0") => released(emptyIndex(), candidate(version));
export const seal = (index: ReleaseIndex, key: ReturnType<typeof testKey>) => sealIndex(index, key.id, key.secret);
