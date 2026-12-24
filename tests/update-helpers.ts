import { expect, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import type { ReleaseIndex } from "../src/release/manifest";
import { candidate, first, released, seal, testKey } from "./release-fixture";
import { env, freePort, spawnEnv } from "./web-helpers";

/* 공개 목록을 내주는 시험 서버. 실제 공개 주소와 같은 꼴(<주소>/production/releases.json)로 답한다. */

export const key = testKey();
/** 지금 공개된 목록. null이면 서버가 답하지 않는 것처럼 503을 준다. raw가 있으면 그 글을 그대로 준다. */
export const site = { index: null as ReleaseIndex | null, raw: null as string | null, asked: 0 };
/** 이 PC에 깔려 있다고 볼 버전 */
export const INSTALLED = "2.11.1";
export const NOTES = ["채팅 입력창 아래에 권한·작업 폴더·사용 한도를 보입니다.", "봇은 자기 설정을 스스로 바꾸지 못합니다."];

const shared = spawnEnv as Record<string, string | undefined>;
/** 서버를 띄우기 전에 부른다(useRelayServer·useFakeAgents의 prepare). 처음에는 깔린 버전이 곧 최신이다. */
export async function releaseSite(): Promise<() => Promise<void>> {
  Object.assign(site, { index: first(INSTALLED), raw: null, asked: 0 });
  const server = http.createServer((request, response) => {
    if (request.url !== "/production/releases.json") { response.writeHead(404).end(); return; }
    site.asked++;
    if (site.raw === null && !site.index) { response.writeHead(503).end(); return; }
    response.writeHead(200, { "Content-Type": "application/json" }).end(site.raw ?? seal(site.index!, key));
  });
  const port = await freePort();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const keys = path.join(env.dir, "release-keys.json");
  writeFileSync(keys, JSON.stringify({ keys: key.keys }));
  Object.assign(shared, { RELAY_TEST_RELEASE_BASE: `http://127.0.0.1:${port}`, RELAY_TEST_RELEASE_KEYS: keys, RELAY_TEST_INSTALLED: JSON.stringify({ cli: INSTALLED, app: INSTALLED }) });
  return async () => {
    for (const name of ["RELAY_TEST_RELEASE_BASE", "RELAY_TEST_RELEASE_KEYS", "RELAY_TEST_INSTALLED"]) delete shared[name];
    await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  };
}

/** 새 운영 릴리스를 공개한다. reason이 있으면 긴급 패치다. */
export function release(version: string, reason: string | null = null) {
  const item = candidate(version, { cli: version, app: version, web: version }, { notes: NOTES, ...(reason ? { kind: "hotfix" as const, fixes: ["test-fix"] } : { fixes: site.index!.requiredFixes }) });
  site.index = released(site.index!, item, undefined, reason);
}
/** 서버가 목록을 지금 다시 보게 한다(정기 확인을 기다리지 않는다). */
export const lookAgain = (page: Page) => page.evaluate(async () => (await fetch("/api/v1/update", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "check" }) })).json());
export const notice = (page: Page) => page.locator("#update-notice");
export async function announced(page: Page, version: string) {
  await expect(notice(page)).toBeVisible({ timeout: 12_000 });
  await expect(notice(page)).toContainText(`${INSTALLED} → ${version}`);
}
