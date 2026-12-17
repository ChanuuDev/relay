import { readFileSync } from "node:fs";
import { isBuild } from "../environment";
import keyFile from "./keys.json";
import { openIndex, ReleaseError, type ReleaseIndex, type ReleaseKey } from "./manifest";

/*
 * 운영 릴리스 목록과 공개한 파일을 받는 자리. 주소는 저장소에 적지 않고 CI가 빌드할 때 넣는다(RELAY_RELEASE_BASE).
 * 목록은 서명으로, 파일은 목록에 적힌 해시로 확인하므로 주소를 믿지 않는다.
 */

/** 공개한 파일이 모인 주소. 소스로 돌리거나 주소 없이 빌드했으면 없다. 시험용 주소는 개발 산출물만 듣는다. */
export function releaseBase(): string | null {
  const value = (isBuild() ? process.env.RELAY_TEST_RELEASE_BASE?.trim() : "") || process.env.RELAY_RELEASE_BASE || "";
  return value ? `${value.replace(/\/+$/, "")}/` : null;
}

export function releaseKeys(): ReleaseKey[] {
  const test = isBuild() ? process.env.RELAY_TEST_RELEASE_KEYS?.trim() : undefined;
  return (test ? JSON.parse(readFileSync(test, "utf8")) as { keys: ReleaseKey[] } : keyFile).keys;
}

export const INDEX_PATH = "production/releases.json";
/** 공개한 파일의 주소. 릴리스마다 자리가 따로 있어 나중 공개가 앞선 파일을 덮지 않는다. */
export const assetUrl = (base: string, version: string, name: string) => `${base}v${version}/${encodeURIComponent(name)}`;

const MAX_INDEX = 2 * 1024 * 1024;
async function read(url: string, signal?: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: { Accept: "application/json, application/octet-stream" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_INDEX) throw new ReleaseError("FORMAT", "운영 목록이 너무 큽니다.");
  return text;
}

export interface Fetched { index: ReleaseIndex; envelope: string }
/**
 * 운영 목록을 받는다. mirror(중앙 서버가 내려주는 사본)가 있으면 첫 자리에 닿지 않을 때 쓴다.
 * 인증 정보는 보내지 않는다. 서명이 틀리거나 오래된 목록은 다음 자리로 넘어가고, 모두 안 되면 마지막 까닭을 던진다.
 */
export async function fetchIndex(options: { mirror?: string | null; atLeast?: number; signal?: AbortSignal } = {}): Promise<Fetched> {
  const base = releaseBase();
  const places = [...(base ? [`${base}${INDEX_PATH}`] : []), ...(options.mirror ? [`${options.mirror.replace(/\/+$/, "")}/releases.json`] : [])];
  if (!places.length) throw new ReleaseError("FORMAT", "이 빌드에는 운영 목록의 주소가 없습니다.");
  let last: unknown;
  for (const place of places) {
    try {
      const envelope = await read(place, options.signal);
      return { envelope, index: openIndex(envelope, releaseKeys(), { atLeast: options.atLeast }) };
    } catch (error) { if (options.signal?.aborted) throw error; last = error; }
  }
  throw last;
}
