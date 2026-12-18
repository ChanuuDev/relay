import { createHash } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { compareVersions, currentRelease, offerFor, type Installed, type ReleaseIndex } from "./offer";
import { assetUrl } from "./source";

/** 화면이 고른 릴리스만 허용한다. 파일명·버전·해시는 서명된 목록에서만 가져온다. */
export function setupFor(index: ReleaseIndex, release: string, installed: Installed) {
  const offer = offerFor(index, installed), current = currentRelease(index);
  if (!current || !offer || offer.release !== release || offer.blocked || !installed.app || !installed.cli || installed.web) return null;
  const { setup, app, cli } = current.components;
  if (compareVersions(app.version, installed.app) < 0 || compareVersions(cli.version, installed.cli) < 0) return null;
  const file = setup.files?.find((item) => item.name === `Relay-Setup-${setup.version}.exe`);
  const appHash = app.files?.find((item) => item.name === "Relay-App.exe")?.sha256;
  const cliHash = cli.files?.find((item) => item.name === "relay.exe")?.sha256;
  return file && appHash && cliHash ? { file, version: setup.version, appHash, cliHash } : null;
}

export async function downloadSetup(base: string, target: string, setup: NonNullable<ReturnType<typeof setupFor>>, progress?: (percent: number) => void) {
  const { file, version } = setup;
  const response = await fetch(assetUrl(base, version, file.name), { signal: AbortSignal.timeout(180_000) });
  if (!response.ok || !response.body) throw new Error("download");
  const hash = createHash("sha256");
  const output = await open(target, "wx");
  const reader = response.body.getReader();
  let size = 0, reported = -1;
  try {
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      size += chunk.byteLength;
      if (size > file.size) throw new Error("size");
      hash.update(chunk);
      await output.writeFile(chunk);
      const percent = Math.floor(size * 100 / file.size);
      if (percent !== reported) { progress?.(percent); reported = percent; }
    }
    if (size !== file.size || hash.digest("hex") !== file.sha256) throw new Error("digest");
  } catch (error) {
    await reader.cancel().catch(() => {});
    await output.close();
    await unlink(target);
    throw error;
  }
  await output.close();
}
