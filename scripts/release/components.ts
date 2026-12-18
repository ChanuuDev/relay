import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { FileRecord } from "../../src/release/manifest";

/* 한 커밋에서 구성마다 무엇이 들어가는지. 버전 값과 시험·문서는 빼고 견줘, 번호만 올린 구성을 바뀐 것으로 여기지 않는다. */

export const git = (args: string[], cwd?: string) => execFileSync("git", args, { encoding: "utf8", cwd, maxBuffer: 256 * 1024 * 1024 });

const CORE = ["packages/core/src", "packages/core/package.json", "package-lock.json"];
const SERVER = ["server/src", "server/drizzle", "server/package.json"];
const SOURCES = {
  api: [...SERVER, ...CORE, "server/Dockerfile"],
  cli: ["src", "skills", "scripts/build.ts", "scripts/build-web.ts", "package.json", ...SERVER, ...CORE],
  app: ["desktop-tauri", "src/web/public/icons"],
  installer: ["scripts/install-cli.ps1", "scripts/release-gate.ps1", "src/release/keys.json"],
} as const;
const SKIP = /^desktop-tauri\/(?:.*\.md|trial.*|.*\.ts|maintenance\.mjs|package-preview\.ps1|start-preview\..*)$/;

/** 워크스페이스의 버전 값만 지운 package.json·package-lock.json */
function withoutVersion(file: string, text: string): string {
  const value = JSON.parse(text) as Record<string, unknown> & { packages?: Record<string, Record<string, unknown>> };
  delete value.version;
  for (const [key, item] of Object.entries(value.packages ?? {})) if (!key.startsWith("node_modules/")) { delete item.version; clean(item); }
  clean(value);
  return `${file}\0${JSON.stringify(value)}`;
}
/** 워크스페이스끼리의 의존은 버전을 올릴 때마다 함께 바뀐다. */
function clean(item: Record<string, unknown>) {
  for (const key of ["dependencies", "devDependencies"]) {
    const list = item[key] as Record<string, string> | undefined;
    for (const name of Object.keys(list ?? {})) if (name.startsWith("@relay/")) list![name] = "*";
  }
}

export function sourceHash(name: keyof typeof SOURCES, commit = "HEAD", cwd?: string): string {
  const hash = createHash("sha256");
  for (const line of git(["-c", "core.quotepath=off", "ls-tree", "-r", commit, "--", ...SOURCES[name]], cwd).split("\n").filter(Boolean)) {
    const [meta, file] = line.split("\t") as [string, string];
    if (SKIP.test(file)) continue;
    hash.update(/(^|\/)package(?:-lock)?\.json$/.test(file) ? withoutVersion(file, git(["show", `${commit}:${file}`], cwd)) : `${file}\0${meta.split(" ")[2]}`);
    hash.update("\n");
  }
  return hash.digest("hex").slice(0, 32);
}

export const combine = (...parts: string[]) => createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 32);

export function fileRecord(file: string, name = path.basename(file)): FileRecord {
  return { name, sha256: createHash("sha256").update(readFileSync(file)).digest("hex"), size: statSync(file).size };
}

/** 이 커밋까지의 긴급 수정 이름. 커밋 글 끝의 `Relay-Fix: <이름>` 줄에서 읽는다. */
export function fixesIn(commit = "HEAD", cwd?: string): string[] {
  return [...new Set(git(["log", "--format=%(trailers:key=Relay-Fix,valueonly)", commit], cwd).split("\n").map((line) => line.trim()).filter((line) => /^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/.test(line)))].sort();
}

/** 운영 이후의 모든 수정 커밋에 긴급 수정 이름이 있어야 한다. */
export function checkHotfix(base: string, commit = "HEAD", cwd?: string) {
  if (!/^[0-9a-f]{40}$/.test(base) || git(["merge-base", base, commit], cwd).trim() !== base)
    throw new Error("긴급 패치는 현재 운영 출시 커밋에서 시작하세요.");
  const commits = git(["rev-list", "--reverse", base + ".." + commit], cwd).trim().split("\n");
  let named = false;
  for (const id of commits) {
    if (!id || git(["show", "-s", "--format=%P", id], cwd).trim().includes(" ")) throw new Error("긴급 패치에 병합 커밋을 넣을 수 없습니다.");
    const files = git(["diff", "--name-only", id + "^", id], cwd).trim().split("\n");
    if (files.every(file => /^(?:CHANGELOG\.md|package-lock\.json|(?:(?:desktop-tauri|server|packages\/core)\/)?package\.json)$/.test(file))) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/m.test(git(["show", "-s", "--format=%(trailers:key=Relay-Fix,valueonly)", id], cwd)))
      throw new Error("긴급 패치에 Relay-Fix 없는 개발 변경이 섞였습니다.");
    named = true;
  }
  if (!named) throw new Error("긴급 수정이 없습니다.");
}

/** 두 커밋 사이에 손댄 자리. 시험·문서·번호만 바뀐 파일은 세지 않는다. */
export function touchedSince(base: string, commit = "HEAD", cwd?: string): { server: boolean; client: boolean } {
  const files = git(["-c", "core.quotepath=off", "diff", "--name-only", base, commit], cwd).split("\n").filter(Boolean)
    .filter((file) => !/(^|\/)(package(?:-lock)?\.json|CHANGELOG\.md|README\.md)$|^(?!skills\/).*\.md$|^tests\/|^server\/test\/|^\.github\/|^scripts\/release\//.test(file));
  return { server: files.some((file) => /^(server|deploy)\//.test(file)), client: files.some((file) => /^(src|packages\/core|desktop-tauri|skills)\//.test(file)) };
}

/** 이 버전의 변경 이력에서 사람이 읽을 줄만 뽑는다. */
export function notesFor(version: string, changelog: string): string[] {
  const start = changelog.indexOf(`## ${version} `);
  if (start < 0) return [];
  const body = changelog.slice(start).split("\n").slice(1);
  const end = body.findIndex((line) => line.startsWith("## "));
  return body.slice(0, end < 0 ? undefined : end).map((line) => line.trim()).filter((line) => line.startsWith("- ")).map((line) => line.slice(2).replace(/\*\*|`/g, "").trim()).filter(Boolean).slice(0, 12);
}
