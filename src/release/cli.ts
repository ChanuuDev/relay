import { createHash } from "node:crypto";
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { RelayError } from "../errors";
import { approvedFile, COMPONENTS, currentRelease, openIndex, type ComponentName } from "./manifest";
import { fetchIndex, releaseKeys } from "./source";

/* 운영 목록을 받아 확인하는 명령. 설치 파일(Setup)과 설치 스크립트가 이 파일이 공개된 것인지 물을 때 쓴다. 저장소를 열지 않는다. */

export async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
const failed = (error: unknown): never => { throw new RelayError("RELEASE_UNVERIFIED", (error as Error).message || "운영 목록을 확인하지 못했습니다.", 6, 503); };

export function registerRelease(program: Command) {
  const release = program.command("release").description("공개된 운영 버전 확인 (설치 파일이 쓴다)");
  release.command("fetch").description("서명이 맞는 운영 목록을 받아 파일로 둔다").requiredOption("--out <file>", "저장할 파일")
    .action(async (o: { out: string }) => {
      const { envelope } = await fetchIndex().catch(failed);
      writeFileSync(path.resolve(o.out), envelope);
    });
  release.command("show").description("지금 운영 버전과 구성").option("--file <file>", "받아 둔 목록").action(async (o: { file?: string }, c: Command) => {
    const index = o.file ? openIndexFile(o.file) : (await fetchIndex().catch(failed)).index;
    const current = currentRelease(index);
    if (c.optsWithGlobals().json) return void process.stdout.write(`${JSON.stringify({ schemaVersion: 1, sequence: index.sequence, current, releases: index.releases.length })}\n`);
    process.stdout.write(current ? `운영 ${current.version} · ${current.publishedAt.slice(0, 10)} 공개${current.kind === "hotfix" ? " · 긴급 패치" : ""}\n${COMPONENTS.map((name) => `  ${name.padEnd(6)} ${current.components[name].version}`).join("\n")}\n` : "공개한 운영 버전이 없습니다.\n");
  });
  release.command("check").description("이 파일이 공개된 운영 구성인지 확인").requiredOption("--file <file>", "운영 목록").requiredOption("--component <name>", COMPONENTS.join("|")).requiredOption("--target <file>", "확인할 파일")
    .action(async (o: { file: string; component: string; target: string }) => {
      if (!(COMPONENTS as readonly string[]).includes(o.component)) throw new RelayError("INVALID_ARGUMENT", "구성 이름을 확인하세요.");
      const found = approvedFile(openIndexFile(o.file), o.component as ComponentName, await hashFile(path.resolve(o.target)));
      if (!found) throw new RelayError("RELEASE_UNVERIFIED", "공개된 운영 파일이 아닙니다.", 6, 409);
      process.stdout.write(`${found.version}\n`);
    });
}

export function openIndexFile(file: string) {
  try { return openIndex(readFileSync(path.resolve(file), "utf8"), releaseKeys()); } catch (error) { return failed(error); }
}
