import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

// NestJS는 생성자 매개변수 타입(decorator metadata)으로 주입하므로 esbuild 대신 SWC로 변환한다.
export default defineConfig({
  test: {
    include: ["test/**/*.spec.ts"],
    // 시험 파일마다 데이터베이스가 따로라 함께 돌려도 섞이지 않는다. 개발하는 PC에서는 쓰던 Relay를 느리게 하지 않게 하나씩 돌린다.
    fileParallelism: Boolean(process.env.CI),
    maxWorkers: process.env.CI ? 2 : 1,
    minWorkers: 1,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: "es6" } })],
});
