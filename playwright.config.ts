import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: /.*\.spec\.ts$/,
  // 파일끼리는 함께 돌고, 한 파일 안의 테스트는 차례로 돈다. 테스트마다 저장소·포트·서버가 따로라 서로 닿지 않는다
  // (하나뿐인 클립보드는 tests/web-helpers.ts의 grantClipboard가 차례를 세운다). 개발용 실행기(scripts/full-speed.ts)는 쓰던 Relay를 느리게 하지 않게 RELAY_TEST_WORKERS=1로 시작한다.
  fullyParallel: false,
  workers: Number(process.env.RELAY_TEST_WORKERS) || 4,
  // 실제 봇·Git 작업을 여러 번 기다리는 시험은 개발용 실행기의 CPU 상한에서 60초를 넘기기도 한다. 맞지 않는 판정은 아래 15초에서 먼저 끝난다.
  timeout: 120000,
  // 개발용 실행기의 CPU 상한에서는 다시 그리거나 읽는 데 7초를 넘기기도 한다. 맞으면 바로 지나가므로 길게 두어도 통과하는 시험은 느려지지 않는다.
  expect: { timeout: 15000 },
  use: { browserName: "chromium", headless: true, viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure", screenshot: "only-on-failure" },
  reporter: [["list"]],
});
