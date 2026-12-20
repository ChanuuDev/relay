import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { nativeBotSkillName } from "@relay/core";
import { localDirectory } from "../../storage/profile";
import { skillHead } from "./commands";
import { checkedFile, executable, filesOf, hash, refuse, type Definition, type Kind, type Environment } from "./inventory-scan";
import { catalog } from "./inventory";
import { RelayError } from "../../errors";

export type Listing = { name: string; source: string; version: string; kind: Kind; folder?: string; bin?: string; integrity?: string };
export type ExternalInput = { kind: Kind; query: string; choice?: Listing; baseRevision?: number };
const registry = "https://registry.npmjs.org/";
const github = "https://api.github.com/";
const segment = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,99}$/;
const pkgName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const semver = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
async function fetchBytes(url: string, limit = 8000000) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: { "User-Agent": "Relay-Inventory" },
  });
  if (!response.ok || !response.body)
    refuse(
      response.status === 403 || response.status === 429
        ? "검색 요청 한도를 초과했습니다. 잠시 뒤 다시 시도하세요."
        : "공개 저장소나 패키지를 확인하세요."
    );
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      refuse("다운로드 한도를 넘었습니다.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
async function json(url: string) {
  return JSON.parse((await fetchBytes(url)).toString());
}
type TreeFile = { path: string; mode: string; type: string; size: number };
async function tree(repo: string, sha: string): Promise<TreeFile[]> {
  const result = await json(github + "repos/" + repo + "/git/trees/" + sha + "?recursive=1");
  if (result.truncated || !Array.isArray(result.tree)) refuse("저장소 목록을 모두 읽을 수 없습니다.");
  return result.tree;
}
const repoName = (s: string) => s.split("/").length === 2 && s.split("/").every((x) => segment.test(x));
const safePath = (s: string) =>
  s.split("/").every((x) => segment.test(x) && !x.endsWith(".") && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(x));
async function skills(source: string, ref: string, folder: string) {
  if (!repoName(source) || !segment.test(ref) || (folder && !safePath(folder))) refuse("공개 GitHub 저장소와 폴더를 확인하세요.");
  const { sha } = await json(github + "repos/" + source + "/commits/" + ref);
  if (!/^[a-f0-9]{40}$/.test(sha)) refuse("커밋을 확인하지 못했습니다.");
  const files = await tree(source, sha);
  return files
    .filter((f) => /(^|\/)SKILL\.md$/.test(f.path) && safePath(f.path) && (!folder || f.path.startsWith(folder + "/")))
    .map((f) => {
      const dir = f.path.split("/").slice(0, -1).join("/");
      return { name: dir.split("/").at(-1) || source.split("/")[1]!, source, kind: "skill" as const, version: sha, folder: dir };
    });
}
async function find(kind: Kind, q: string): Promise<Listing[]> {
  if (!q || q.length > 220 || /[?#\\]|token=|secret=|password=|api[_-]?key=|gh[pousr]_|sk-[\w-]{12}/i.test(q))
    refuse("검색어나 공개 주소만 입력하세요.");
  if (kind === "skill") {
    const link = q
      .replace(/^https:\/\/github\.com\//i, "")
      .replace(/\/$/, "")
      .replace(/\/SKILL\.md$/, "");
    if (link.includes("/")) {
      const [owner, repo, mode, ref, ...parts] = link.split("/");
      if (mode && mode !== "tree" && mode !== "blob") refuse("GitHub 저장소 또는 폴더 주소를 입력하세요.");
      return skills(owner + "/" + repo, ref || "HEAD", parts.join("/"));
    }
    const { items } = await json(github + "search/repositories?per_page=5&q=" + encodeURIComponent(q + " skill in:name,description"));
    return items
      .filter((r: { full_name: string }) => repoName(r.full_name))
      .map((r: { full_name: string }) => ({ name: r.full_name, kind, source: r.full_name, version: "" }));
  }
  const packageId = q.replace(/^https:\/\/(?:www\.)?npmjs\.com\/package\//i, "").replace(/\/$/, "");
  if (q.startsWith("https:") || q.startsWith("@") || q.includes("/")) {
    if (!pkgName.test(packageId)) refuse("npm 패키지 이름이나 npmjs.com 패키지 주소를 입력하세요.");
    const pkg = await json(registry + encodeURIComponent(packageId) + "/latest");
    return [{ source: pkg.name, name: pkg.name, version: pkg.version, kind }];
  }
  const results = await json(registry + "-/v1/search?size=15&text=" + encodeURIComponent(q + (kind === "mcp" ? " mcp" : "")));
  return results.objects.map(({ package: p }: { package: { name: string; version: string } }) => ({
    source: p.name,
    name: p.name,
    kind,
    version: p.version,
  }));
}

async function skillDefinition(p: Listing): Promise<Definition> {
  if (!repoName(p.source) || !/^[a-f0-9]{40}$/.test(p.version) || (p.folder && !safePath(p.folder))) refuse("스킬 출처를 확인하세요.");
  const prefix = p.folder ? p.folder + "/" : "";
  const files = (await tree(p.source, p.version)).filter(
    (f) =>
      f.path.startsWith(prefix) &&
      f.type !== "tree" &&
      !f.path
        .slice(prefix.length)
        .split("/")
        .some((part) => part.startsWith(".") || part === "node_modules")
  );
  if (!files.some((f) => f.path === prefix + "SKILL.md") || files.length > 300 || files.reduce((s, f) => s + f.size, 0) > 8388608)
    refuse("SKILL.md와 파일 한도(300개·8MiB)를 확인하세요.");
  const content: Record<string, string> = Object.create(null);
  for (let i = 0; i < files.length; i += 6)
    await Promise.all(
      files.slice(i, i + 6).map(async (f) => {
        const relative = f.path.slice(prefix.length);
        if (!safePath(relative) || !["100644", "100755"].includes(f.mode) || !Number.isSafeInteger(f.size) || f.size < 0)
          refuse("안전하지 않은 파일 이름 또는 링크가 있습니다.");
        const bytes = await fetchBytes("https://raw.githubusercontent.com/" + p.source + "/" + p.version + "/" + f.path, f.size);
        if (bytes.length !== f.size) refuse("파일 길이가 달라졌습니다.");
        content[relative] = checkedFile(relative, bytes);
      })
    );
  const sorted = Object.fromEntries(
    Object.keys(content)
      .sort()
      .map((k) => [k, content[k]!])
  );
  const head = skillHead(Buffer.from(sorted["SKILL.md"]!, "base64").toString());
  const name = head.name || p.folder?.split("/").at(-1) || p.source.split("/")[1]!;
  nativeBotSkillName(name);
  return {
    tool: {
      id: hash("github", p.source, p.folder),
      name,
      engine: "pc",
      origin: "GitHub · " + p.source + " · " + p.version.slice(0, 9),
      kind: "skill",
      description: (head.description || "").slice(0, 240),
      digest: hash(sorted),
      ...filesOf(sorted),
    },
    content: sorted,
  };
}
function npmRun(node: string, cli: string, dir: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(
      node,
      [
        cli,
        ...args,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-bin-links",
        "--registry=" + registry,
        "--allow-git=none",
        "--allow-remote=none",
        "--allow-file=none",
        "--allow-directory=none",
        "--fetch-retries=0",
        "--loglevel=silent",
      ],
      {
        cwd: dir,
        windowsHide: true,
        timeout: 18000,
        stdio: "ignore",
        env: {
          PATH: path.dirname(node),
          SystemRoot: process.env.SystemRoot,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          HOME: dir,
          USERPROFILE: dir,
          NPM_CONFIG_USERCONFIG: path.join(dir, "empty.npmrc"),
          NPM_CONFIG_GLOBALCONFIG: path.join(dir, "global.npmrc"),
        },
      }
    );
    child.once("error", reject);
    child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error("npm"))));
  });
}
async function packageDefinition(env: Environment, p: Listing): Promise<Definition> {
  if (!pkgName.test(p.source) || p.source.length > 214 || !semver.test(p.version)) refuse("npm 이름과 버전을 확인하세요.");
  const pkg = await json(registry + encodeURIComponent(p.source) + "/" + p.version);
  if (pkg.name !== p.source || pkg.version !== p.version || !pkg.dist?.integrity?.startsWith("sha512-"))
    refuse("공개된 버전을 확인할 수 없습니다.");
  const names = typeof pkg.bin === "string" ? { [p.source.split("/").at(-1)!]: pkg.bin } : pkg.bin;
  const keys = Object.keys(names ?? {});
  const name = p.bin ?? keys.find(x => x === p.source.split("/").at(-1)) ?? keys[0];
  if (!name || !keys.includes(name) || !/^[\w-]{1,40}$/.test(name)) refuse("실행 명령이 있는 npm 패키지를 선택하세요.");
  const entry = String(names[name]).replace(/^\.\//, "");
  if (!safePath(entry)) refuse("실행 파일 경로를 확인하세요.");
  const node = executable("node");
  if (!node) refuse("실행 PC에 Node.js와 npm이 필요합니다.");
  const cli = path.join(path.dirname(node), "node_modules", "npm", "bin", "npm-cli.js");
  const npm = [
    cli,
    path.resolve(path.dirname(node), "../lib/node_modules/npm/bin/npm-cli.js"),
    "/usr/share/nodejs/npm/bin/npm-cli.js",
  ].find((f) => existsSync(f));
  if (!npm) refuse("실행 PC에서 npm을 찾지 못했습니다.");
  const id = p.bin ? hash("npm", p.kind, p.source, p.bin) : hash("npm", p.kind, p.source);
  const origin = "npm · " + p.source + "@" + p.version;
  const prior = catalog(env, (db) => {
    const item = db.current().state.items.find((i) => i.id === id);
    if (item?.archived) refuse("먼저 보관을 재개하세요.");
    return item?.versions
      .filter((v) => v.origin === origin)
      .map((v) => db.definition(v))
      .find((d) => d.entry && existsSync(d.entry));
  });
  if (prior) return prior;
  const root = path.join(localDirectory(path.dirname(env.root)), "inventory-packages");
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(path.join(root, "pkg-"));
  try {
    writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "relay-inventory-local", private: true, dependencies: { [p.source]: p.version } })
    );
    await npmRun(node, npm, dir, ["install", "--package-lock-only"]);
    const lock = JSON.parse(readFileSync(path.join(dir, "package-lock.json"), "utf8")).packages;
    if (lock["node_modules/" + p.source]?.integrity !== pkg.dist.integrity || Object.entries(lock).length > 800)
      refuse("패키지 무결성 또는 의존성 수를 확인하세요.");
    for (const [key, dep] of Object.entries(lock) as [string, { resolved?: string; integrity?: string }][]) {
      if (key && (!dep.resolved?.startsWith(registry) || !dep.integrity || !key.startsWith("node_modules/") || key.includes("..")))
        refuse("공개 npm 레지스트리 이외의 의존성은 설치할 수 없습니다.");
    }
    await npmRun(node, npm, dir, ["ci", "--omit=dev"]);
    const file = realpathSync(path.join(dir, "node_modules", p.source, entry));
    if (!file.startsWith(realpathSync(dir) + path.sep)) refuse("설치 범위를 벗어나는 파일입니다.");
    const tool = {
      kind: p.kind,
      id,
      engine: "pc" as const,
      name,
      origin,
      description: "Node.js · " + name,
      digest: hash(pkg.dist.integrity, dir),
    };
    return { tool, entry: file, location: node, ...(p.kind === "mcp" ? { server: { command: node, args: [file] } } : {}) };
  } catch (e) {
    if (path.dirname(dir) === root && path.basename(dir).startsWith("pkg-")) rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}
export async function external(env: Environment, input: ExternalInput, chat?: { bot: string; approval: "chat" | "delegated"; active: () => boolean }) {
  try {
    if (!input || !["skill", "mcp", "cli"].includes(input.kind)) refuse("종류를 확인하세요.");
    if (!input.choice) return { results: await find(input.kind, input.query.trim()) };
    const p = input.choice;
    if (
      p.kind !== input.kind ||
      typeof p.source !== "string" ||
      typeof p.version !== "string" ||
      (p.folder !== undefined && typeof p.folder !== "string")
    )
      refuse("설치 대상을 확인하세요.");
    if (catalog(env, (db) => db.current().revision) !== input.baseRevision) refuse("목록이 변경되었습니다. 다시 확인하세요.");
    const def = p.kind === "skill" ? await skillDefinition(p) : await packageDefinition(env, p);
    if (chat && !chat.active()) refuse("대화가 끝나 등록하지 않았습니다.");
    return catalog(env, (db) => db.apply(db.plan(input.baseRevision!, [{ op: "manual", kind: p.kind }], chat ? "bot:" + chat.bot : "owner", def).id, "owner", chat?.approval));
  } catch (e) {
    if (e instanceof RelayError) throw e;
    return refuse("검색 또는 설치에 실패했습니다. 공개 주소와 실행 PC의 네트워크, Node.js 및 npm을 확인하세요.");
  }
}
