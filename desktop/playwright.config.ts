import { defineConfig } from "@playwright/test";

// Electron에는 헤드리스 모드가 없어, 그냥 띄우면 사용자 화면에 창이 뜬다. 보이지 않는 데스크톱(scripts/hidden-desktop.ts) 밖에서는 돌리지 않는다.
if (process.platform === "win32" && !process.env.RELAY_HIDDEN_DESKTOP) throw new Error("데스크톱 시험은 npm test -w @relay/desktop 으로 돌려 주세요.");

export default defineConfig({
  testDir: "./test",
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
});
