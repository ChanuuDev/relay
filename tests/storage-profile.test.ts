import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assertModeChange, readConfig, writeConfig } from "../desktop/src/main/config";
import { loadConfig, modeOf } from "../src/config";
import { RemoteClient } from "../src/remote/client";
import { clearMarker, localDirectory, readMarker, writeJson, writeMarker, writeStorage, type StorageProfile } from "../src/storage/profile";

let directory: string;
const before = process.env.RELAY_DATA_DIR;
beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), "relay-storage-한글 ")); process.env.RELAY_DATA_DIR = directory; });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); if (before === undefined) delete process.env.RELAY_DATA_DIR; else process.env.RELAY_DATA_DIR = before; });
const save = (value: unknown) => writeFileSync(path.join(directory, "config.json"), JSON.stringify(value));
const saved = () => JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8"));
const service = () => writeJson(path.join(localDirectory(directory), "service.json"), { schemaVersion: 1, port: 43210, token: "local-token", deviceId: "dev_local", deviceName: "시험 PC", backendId: "backend_1", runtime: "existing" });
const remote = { url: "https://relay.example.com", token: "central-token", deviceId: "dev_central", deviceName: "시험 PC", shareFiles: false };
const pc: StorageProfile = { profileVersion: 1, general: "pc-postgres", chat: "pc-postgres", storeId: "store_test", epoch: 1, localRuntime: "existing" };
const central: StorageProfile = { profileVersion: 1, general: "central-postgres", chat: "central-postgres", storeId: "store_test", epoch: 2 };

describe("저장 프로필", () => {
  test("storage가 없으면 이관 전의 설정 그대로다", () => {
    save({ schemaVersion: 2, mode: "remote", remote });
    const config = loadConfig();
    expect(config.storage).toBeUndefined(); expect(config.chat).toBeUndefined();
    expect(config.remote).toMatchObject({ url: remote.url }); expect(modeOf(config)).toBe("remote");
    save({ schemaVersion: 2 });
    expect(loadConfig().mode).toBeUndefined(); expect(modeOf(loadConfig())).toBe("local");
  });

  test("이 PC에 저장하면 일반 자료와 채팅 모두 루프백 데이터 서비스를 쓴다", () => {
    save({ schemaVersion: 2, mode: "local", storage: pc });
    expect(() => loadConfig()).toThrow("relay storage setup");
    expect(loadConfig(undefined, undefined, { lenient: true }).storage).toEqual(pc);
    service();
    const config = loadConfig();
    expect(config.remote).toEqual({ url: "http://127.0.0.1:43210", token: "local-token", deviceId: "dev_local", deviceName: "시험 PC", local: true });
    expect(config.chat).toEqual(config.remote); expect(modeOf(config)).toBe("local");
  });

  test("원격 사용자는 채팅만 이 PC에 둘 수 있고, 두 대상의 대기열은 섞이지 않는다", async () => {
    service();
    save({ schemaVersion: 2, mode: "remote", remote, storage: { ...pc, general: "central-postgres" } });
    const config = loadConfig();
    expect(config.remote).toMatchObject({ url: remote.url, shareFiles: false }); expect(config.chat).toMatchObject({ local: true }); expect(modeOf(config)).toBe("remote");
    new RemoteClient(config).enqueue("/api/v1/notes", { a: 1 });
    const chat = new RemoteClient(config, 100, config.chat);
    expect(chat.list().pending).toHaveLength(0);
    chat.enqueue("/api/v1/chats", {});
    expect(chat.list().pending).toHaveLength(1); expect(new RemoteClient(config).list().pending).toHaveLength(1);
    save({ schemaVersion: 2, mode: "remote", remote, storage: central });
    expect(loadConfig().chat).toEqual(loadConfig().remote);
  });

  test("맞지 않는 조합과 모르는 키를 거절한다", () => {
    service();
    for (const [mode, storage] of [
      ["local", central], ["remote", pc], ["local", { ...pc, chat: "central-postgres" }], ["local", { ...pc, profileVersion: 2 }], ["local", { ...pc, epoch: 0 }], ["local", { ...pc, storeId: "../x" }],
      ["local", { ...pc, password: "x" }], ["local", { ...pc, localRuntime: undefined }], ["remote", { ...central, localRuntime: "managed" }], ["local", { ...pc, general: "sqlite" }], ["local", []],
    ] as const) { save({ schemaVersion: 2, mode, remote, storage }); expect(() => loadConfig()).toThrow(); }
  });

  test("옮긴 뒤 설정에서 storage가 사라지면 예전 저장소를 열지 않는다", () => {
    service(); save({ schemaVersion: 2, webPort: 7555, bots: { native: { maxRuns: 3 } } });
    writeStorage(directory, pc, "local"); writeMarker(directory, pc);
    expect(saved()).toMatchObject({ mode: "local", webPort: 7555, bots: { native: { maxRuns: 3 } }, storage: pc });
    expect(readMarker(directory)).toMatchObject({ storeId: "store_test", epoch: 1 });
    writeStorage(directory, null);
    expect(() => loadConfig()).toThrow("relay storage repair");
    expect(loadConfig(undefined, undefined, { lenient: true }).storage).toBeUndefined();
    clearMarker(directory);
    expect(loadConfig().storage).toBeUndefined();
  });

  test("데스크톱 앱이 설정을 다시 써도 저장 위치와 나누기 설정이 남는다", () => {
    service(); save({ schemaVersion: 2, mode: "remote", remote, storage: central, webPort: 7600 });
    const read = readConfig();
    expect(read.storage).toEqual(central);
    writeConfig({ ...read, webPort: 7601, storage: undefined });
    expect(saved()).toMatchObject({ webPort: 7601, storage: central, remote: { shareFiles: false } });
    expect(loadConfig().webPort).toBe(7601);
    expect(() => assertModeChange(readConfig(), "local")).toThrow("relay storage");
    assertModeChange(readConfig(), "remote");
  });
});
