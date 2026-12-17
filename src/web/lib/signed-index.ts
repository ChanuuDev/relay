import keyFile from "../../release/keys.json";
import { readIndex, ReleaseError, type ReleaseIndex } from "../../release/offer";

/* 브라우저에서 운영 목록의 서명을 확인한다. Node의 암호 모듈 대신 WebCrypto를 쓰는 것만 다르고 규칙은 src/release/manifest.ts의 openIndex와 같다. */

const bytes = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
const url64 = (value: string) => value.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** 서명이 맞는 운영 목록만 연다(src/release/manifest.ts의 openIndex와 같은 규칙). */
export async function openSigned(envelopeText: string, atLeast: number, keys = keyFile.keys): Promise<ReleaseIndex> {
  let envelope: { schemaVersion?: number; payload?: string; signatures?: { key: string; signature: string }[] };
  try { envelope = JSON.parse(envelopeText) as typeof envelope; } catch { throw new ReleaseError("FORMAT", "운영 목록을 읽을 수 없습니다."); }
  if (envelope?.schemaVersion !== 1 || typeof envelope.payload !== "string" || !Array.isArray(envelope.signatures)) throw new ReleaseError("FORMAT", "운영 목록의 형식을 모릅니다.");
  const payload = bytes(envelope.payload), rule = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  for (const item of envelope.signatures) {
    const key = keys.find((one) => one.id === item?.key);
    if (!key) continue;
    try {
      const imported = await crypto.subtle.importKey("jwk", { kty: "RSA", n: url64(key.n), e: url64(key.e), alg: "RS256", ext: true }, rule, false, ["verify"]);
      if (await crypto.subtle.verify(rule, imported, bytes(String(item.signature)), payload)) return readIndex(new TextDecoder().decode(payload), { atLeast });
    } catch (error) { if (error instanceof ReleaseError) throw error; }
  }
  throw new ReleaseError("SIGNATURE", "운영 목록의 서명이 맞지 않습니다.");
}
