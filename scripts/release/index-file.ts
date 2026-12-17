import { existsSync, readFileSync } from "node:fs";
import keyFile from "../../src/release/keys.json";
import { emptyIndex, openIndex, type Release, type ReleaseIndex } from "../../src/release/manifest";
import baseline from "./baseline.json";

/** 운영 목록 파일을 연다. 아직 공개한 적이 없으면 업데이트 기능이 생기기 전의 운영(baseline.json)에서 시작한다. */
export async function loadIndex(file?: string): Promise<ReleaseIndex> {
  if (file && existsSync(file) && readFileSync(file, "utf8").trim()) return openIndex(readFileSync(file, "utf8"), keyFile.keys);
  const first = structuredClone(baseline) as unknown as Release;
  // 기준 운영의 이미지 digest는 저장소에 적지 않았다. 공개 작업이 이미지 저장소에서 찾아 준다(철회하면 그 이미지로 돌아간다).
  if (/^sha256:[0-9a-f]{64}$/.test(process.env.RELAY_BASELINE_API_DIGEST ?? "")) first.components.api.digest = process.env.RELAY_BASELINE_API_DIGEST!;
  return { ...emptyIndex(), current: first.id, releases: [first] };
}
