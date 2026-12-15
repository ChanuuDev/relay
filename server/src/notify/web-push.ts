import { createCipheriv, createECDH, createHash, createHmac, createPrivateKey, randomBytes, sign } from "node:crypto";

/*
 * 표준 Web Push로 한 건을 보낸다: 본문은 구독의 공개키로 암호화하고(RFC 8291, aes128gcm), 서버는 자기 키로 서명한 토큰으로 자신을 밝힌다(RFC 8292, VAPID).
 * 푸시 서비스는 내용을 읽지 못한다. 키는 base64url로 적은 P-256 원시값이다(공개키 65바이트, 비공개키 32바이트).
 */

export type VapidKeys = { publicKey: string; privateKey: string };
export type PushTarget = { endpoint: string; p256dh: string; auth: string };
export type PushOptions = {
  keys: VapidKeys;
  /** 푸시 서비스가 운영자에게 연락할 곳(`mailto:` 또는 `https:`). */
  subject: string;
  /** 기기가 꺼져 있을 때 푸시 서비스가 붙잡아 둘 시간(초). */
  ttl: number;
  /** 같은 값이면 아직 전하지 못한 앞의 푸시를 갈아 끼운다. */
  topic?: string;
  urgency?: "low" | "normal" | "high";
};
/** 푸시 서비스에 요청 하나를 보낸다. 시험은 이 자리에 가짜를 끼운다. */
export type PushTransport = (url: string, init: { method: "POST"; headers: Record<string, string>; body: Uint8Array }) => Promise<{ status: number }>;

const b64 = (value: Uint8Array | string) => Buffer.from(value).toString("base64url");
const bytes = (value: string) => Buffer.from(value, "base64url");
const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();
const CURVE = "prime256v1";

export function createVapidKeys(): VapidKeys {
  const pair = createECDH(CURVE);
  pair.generateKeys();
  const secret = pair.getPrivateKey();
  // 앞자리가 0인 비공개키는 짧게 나온다. 늘 32바이트로 맞춘다.
  return { publicKey: b64(pair.getPublicKey()), privateKey: b64(Buffer.concat([Buffer.alloc(32 - secret.length), secret])) };
}

/** `Authorization` 헤더 값. audience는 푸시 서비스의 출처다. */
export function vapidHeader(keys: VapidKeys, audience: string, subject: string, now = Date.now()): string {
  const point = bytes(keys.publicKey);
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64(point.subarray(1, 33)), y: b64(point.subarray(33, 65)) } });
  const body = `${b64(JSON.stringify({ typ: "JWT", alg: "ES256" }))}.${b64(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: subject }))}`;
  return `vapid t=${body}.${b64(sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }))}, k=${keys.publicKey}`;
}

/** 본문을 한 레코드로 암호화한다. fixed는 표준 문서의 예와 견줄 때만 준다. */
export function encryptPush(target: Pick<PushTarget, "p256dh" | "auth">, payload: Uint8Array, fixed?: { salt: Uint8Array; privateKey: Uint8Array }): Buffer {
  const receiver = bytes(target.p256dh), secret = bytes(target.auth);
  if (receiver.length !== 65 || receiver[0] !== 4 || secret.length < 16) throw new Error("푸시 구독의 키가 올바르지 않습니다.");
  if (payload.length > 3000) throw new Error("푸시 본문이 너무 깁니다.");
  const sender = createECDH(CURVE);
  if (fixed) sender.setPrivateKey(Buffer.from(fixed.privateKey)); else sender.generateKeys();
  const mine = sender.getPublicKey(), salt = fixed ? Buffer.from(fixed.salt) : randomBytes(16);
  const input = hmac(hmac(secret, sender.computeSecret(receiver)), Buffer.concat([Buffer.from("WebPush: info\0"), receiver, mine, Buffer.from([1])]));
  const root = hmac(salt, input);
  const key = hmac(root, Buffer.from("Content-Encoding: aes128gcm\0\x01", "latin1")).subarray(0, 16);
  const nonce = hmac(root, Buffer.from("Content-Encoding: nonce\0\x01", "latin1")).subarray(0, 12);
  const cipher = createCipheriv("aes-128-gcm", key, nonce);
  // 0x02는 마지막 레코드라는 표시다.
  const sealed = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head[20] = mine.length;
  return Buffer.concat([head, mine, sealed]);
}

/** 같은 회차의 두 단계가 함께 쓰는 Topic. 32자 이내의 base64url이어야 한다. */
export const pushTopic = (value: string) => createHash("sha256").update(value).digest("base64url").slice(0, 32);

/** 서버가 요청을 보낼 주소이므로 푸시 서비스처럼 보이는 것만 받는다: https이고, 이름으로 된 바깥 호스트여야 한다. */
export function pushHostAllowed(endpoint: string): boolean {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password) return false;
  if (host.includes(":") || /^[\d.]+$/.test(host) || !host.includes(".")) return false;
  return !/(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(host);
}

const send: PushTransport = async (url, init) => {
  const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(10_000) });
  await response.arrayBuffer().catch(() => {});
  return { status: response.status };
};

export async function sendPush(target: PushTarget, payload: string, options: PushOptions, transport: PushTransport = send): Promise<{ status: number }> {
  const headers: Record<string, string> = {
    "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(Math.max(0, Math.round(options.ttl))), Urgency: options.urgency ?? "normal",
    Authorization: vapidHeader(options.keys, new URL(target.endpoint).origin, options.subject),
    ...(options.topic ? { Topic: options.topic } : {}),
  };
  return transport(target.endpoint, { method: "POST", headers, body: encryptPush(target, Buffer.from(payload, "utf8")) });
}
