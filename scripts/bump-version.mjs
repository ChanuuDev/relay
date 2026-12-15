// Relay 모노레포(루트·@relay/core·@relay/server·@relay/desktop·package-lock.json)의 버전을 단일 값으로 검증·상향한다.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const MANIFESTS = [
  { rel: "package.json", coreDep: false },
  { rel: "packages/core/package.json", coreDep: false },
  { rel: "desktop-tauri/package.json", coreDep: false },
  { rel: "server/package.json", coreDep: true },
];

const LOCK_WORKSPACES = [
  { key: "", coreDep: false },
  { key: "packages/core", coreDep: false },
  { key: "desktop-tauri", coreDep: false },
  { key: "server", coreDep: true },
];

export function parseSemver(value) {
  if (typeof value !== "string") return null;
  const match = SEMVER_RE.exec(value.trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) throw new Error(`유효한 SemVer가 아닙니다: ${a}, ${b}`);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  return pa.patch - pb.patch;
}

export function nextVersion(current, spec, options = {}) {
  const parsed = parseSemver(current);
  if (!parsed) throw new Error(`현재 버전이 유효한 SemVer(MAJOR.MINOR.PATCH)가 아닙니다: ${current}`);
  let target;
  if (spec === "patch") target = `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  else if (spec === "minor") target = `${parsed.major}.${parsed.minor + 1}.0`;
  else if (spec === "major") target = `${parsed.major + 1}.0.0`;
  else if (parseSemver(spec)) target = spec.trim();
  else throw new Error(`지원하지 않는 버전 인자입니다: ${spec} (patch | minor | major | X.Y.Z)`);

  const diff = compareSemver(target, current);
  if (diff < 0) throw new Error(`버전을 낮출 수 없습니다: ${current} -> ${target}`);
  if (diff === 0 && !options.allowSame) throw new Error(`현재 버전과 같습니다: ${current}`);
  return target;
}

function readJsonWithStyle(filePath) {
  const raw = readFileSync(filePath, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const trailingNewline = raw.endsWith("\n");
  return { data: JSON.parse(raw), eol, trailingNewline };
}

function writeJsonWithStyle(filePath, data, eol, trailingNewline) {
  const text = JSON.stringify(data, null, 2).replace(/\n/g, eol) + (trailingNewline ? eol : "");
  writeFileSync(filePath, text, "utf8");
}

export function checkVersions(rootDir) {
  const rootPath = path.join(rootDir, "package.json");
  const rootPkg = JSON.parse(readFileSync(rootPath, "utf8"));
  const expected = rootPkg.version;
  const issues = [];

  if (!parseSemver(expected)) {
    issues.push(`package.json: version(${String(expected)})이 SemVer(X.Y.Z) 형식이 아닙니다.`);
  }

  for (const item of MANIFESTS) {
    const filePath = path.join(rootDir, item.rel);
    const pkg = JSON.parse(readFileSync(filePath, "utf8"));
    if (pkg.version !== expected) {
      issues.push(`${item.rel}: version=${String(pkg.version)} (기대: ${expected})`);
    }
    if (item.coreDep) {
      const dep = pkg.dependencies?.["@relay/core"];
      if (dep !== expected) {
        issues.push(`${item.rel}: dependencies["@relay/core"]=${String(dep)} (기대: ${expected})`);
      }
    }
  }

  const lockPath = path.join(rootDir, "package-lock.json");
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    if (lock.version !== expected) {
      issues.push(`package-lock.json: version=${String(lock.version)} (기대: ${expected})`);
    }
    const pkgs = lock.packages ?? {};
    for (const ws of LOCK_WORKSPACES) {
      const entry = pkgs[ws.key];
      const label = ws.key === "" ? 'packages[""]' : `packages["${ws.key}"]`;
      if (!entry) {
        issues.push(`package-lock.json: ${label} 항목이 없습니다.`);
        continue;
      }
      if (entry.version !== expected) {
        issues.push(`package-lock.json: ${label}.version=${String(entry.version)} (기대: ${expected})`);
      }
      if (ws.coreDep) {
        const dep = entry.dependencies?.["@relay/core"];
        if (dep !== expected) {
          issues.push(`package-lock.json: ${label}.dependencies["@relay/core"]=${String(dep)} (기대: ${expected})`);
        }
      }
    }
  }

  return { ok: issues.length === 0, version: expected, issues };
}

export function bumpVersions(rootDir, spec, options = {}) {
  const rootPkg = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const previous = rootPkg.version;
  const next = nextVersion(previous, spec, options);
  const updated = [];

  for (const item of MANIFESTS) {
    const filePath = path.join(rootDir, item.rel);
    const { data, eol, trailingNewline } = readJsonWithStyle(filePath);
    data.version = next;
    if (item.coreDep) {
      data.dependencies = data.dependencies ?? {};
      data.dependencies["@relay/core"] = next;
    }
    writeJsonWithStyle(filePath, data, eol, trailingNewline);
    updated.push(item.rel);
  }

  const lockPath = path.join(rootDir, "package-lock.json");
  if (existsSync(lockPath)) {
    const { data: lock, eol, trailingNewline } = readJsonWithStyle(lockPath);
    lock.version = next;
    if (lock.packages && typeof lock.packages === "object") {
      for (const ws of LOCK_WORKSPACES) {
        const entry = lock.packages[ws.key];
        if (!entry) continue;
        entry.version = next;
        if (ws.coreDep && entry.dependencies && "@relay/core" in entry.dependencies) {
          entry.dependencies["@relay/core"] = next;
        }
      }
    }
    writeJsonWithStyle(lockPath, lock, eol, trailingNewline);
    updated.push("package-lock.json");
  }

  return { previous, next, updated };
}

function usage() {
  return [
    "사용법:",
    "  npm run version:check                 전 패키지·락파일 버전 일치 확인",
    "  npm run version:bump -- patch         패치 버전 올리기 (X.Y.Z+1)",
    "  npm run version:bump -- minor         마이너 버전 올리기 (X.Y+1.0)",
    "  npm run version:bump -- major         메이저 버전 올리기 (X+1.0.0)",
    "  npm run version:bump -- 1.7.0         지정 버전으로 동기화",
    "  node scripts/bump-version.mjs --current  현재 버전 출력",
  ].join("\n");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const rawArgs = process.argv.slice(2);
  let rootDir = defaultRoot;
  const args = [];
  for (let i = 0; i < rawArgs.length; i++) {
    if (rawArgs[i] === "--root" && i + 1 < rawArgs.length) {
      rootDir = path.resolve(rawArgs[++i]);
    } else {
      args.push(rawArgs[i]);
    }
  }
  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    console.log(usage());
    process.exit(args.length === 0 ? 1 : 0);
  }
  if (args.includes("--current")) {
    const pkg = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
    console.log(pkg.version);
    process.exit(0);
  }
  if (args.includes("--check")) {
    const result = checkVersions(rootDir);
    if (!result.ok) {
      console.error("버전 불일치가 발견되었습니다:");
      for (const issue of result.issues) console.error(`  - ${issue}`);
      console.error("`npm run version:bump -- <버전>`으로 전 패키지를 동기화하세요.");
      process.exit(1);
    }
    console.log(`Relay version OK: ${result.version}`);
    process.exit(0);
  }
  const allowSame = args.includes("--allow-same");
  const spec = args.find((a) => !a.startsWith("-"));
  if (!spec) {
    console.error(usage());
    process.exit(1);
  }
  try {
    const result = bumpVersions(rootDir, spec, { allowSame });
    const check = checkVersions(rootDir);
    if (!check.ok) {
      for (const issue of check.issues) console.error(`  - ${issue}`);
      process.exit(1);
    }
    console.log(`Relay version bumped: ${result.previous} -> ${result.next}`);
    console.log(`Updated: ${result.updated.join(", ")}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
