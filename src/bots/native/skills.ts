import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { MAX_NATIVE_BOT_SKILL, MAX_NATIVE_BOT_SKILLS, nativeBotSkillName, type NativeBot, type NativeBotEngine, type NativeBotSkill } from "@relay/core";
import { RelayError } from "../../errors";
import { skillHead } from "./commands";
import { versionOf, writeWhole } from "./history";

/**
 * Bots에서 관리하는 스킬과 봇별 배정.
 *
 * - 보관함: `<저장소>/bot-skills/<스킬 이름>/SKILL.md`(곁들인 파일도 함께). 주인이 Bots에서 만들고 고친다.
 * - 배정: `<저장소>/bot-skills/.assigned.json`(`{ "<봇 ID>": ["스킬", …] }`). 봇 원본의 폴더·권한과 따로 둔다.
 * - 차례를 띄우기 전에 배정한 스킬을 그 봇이 도는 폴더의 스킬 자리(Claude Code는 `.claude/skills`, 그 밖은 `.agents/skills`)에 실제 사본으로 둔다.
 *   심볼릭 링크나 정션은 쓰지 않는다. Relay가 둔 것만 `.relay-skills.json`에 적어 두고, 배정을 풀면 그것만 지운다.
 */

export const skillsRoot = (botsDirectory: string) => path.join(path.dirname(botsDirectory), "bot-skills");
const ASSIGNED = ".assigned.json";
const PLACED = ".relay-skills.json";
const MAX_FILES = 300;
const MAX_BYTES = 8 * 1024 * 1024;
const BOT_ID = /^bot_[a-f0-9]{12}$/;

/** 그 에이전트가 작업 폴더에서 스킬을 찾는 자리. */
export const skillFolderOf = (engine: NativeBotEngine) => (engine === "claude" ? path.join(".claude", "skills") : path.join(".agents", "skills"));

const read = (file: string): string | null => { try { return readFileSync(file, "utf8"); } catch { return null; } };

type Entry = { relative: string; size: number; mtime: number };
/** 스킬 폴더 안의 파일들. 링크와 숨은 폴더(.git 등)는 넘기지 않는다. */
export function filesIn(folder: string): Entry[] {
  const found: Entry[] = [];
  let bytes = 0;
  const walk = (relative: string) => {
    for (const name of readdirSync(path.join(folder, relative))) {
      if (name.startsWith(".") || name === "node_modules") continue;
      const next = relative ? path.join(relative, name) : name;
      const stat = lstatSync(path.join(folder, next));
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) { walk(next); continue; }
      if (!stat.isFile()) continue;
      bytes += stat.size;
      if (found.length >= MAX_FILES || bytes > MAX_BYTES) throw new RelayError("INVALID_ARGUMENT", `스킬 폴더가 너무 큽니다(파일 ${MAX_FILES}개, ${MAX_BYTES / 1024 / 1024}MB까지).`);
      found.push({ relative: next, size: stat.size, mtime: Math.round(stat.mtimeMs) });
    }
  };
  walk("");
  return found.sort((a, b) => a.relative.localeCompare(b.relative));
}

const stampOf = (entries: Entry[]) => createHash("sha256").update(entries.map((entry) => `${entry.relative.replaceAll("\\", "/")}\n${entry.size}\n${entry.mtime}`).join("\n")).digest("hex").slice(0, 16);

function copyTree(source: string, target: string, entries: Entry[]) {
  rmSync(target, { recursive: true, force: true });
  for (const entry of entries) {
    const to = path.join(target, entry.relative);
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(path.join(source, entry.relative), to);
  }
}

// ── 배정 ──

function readAssigned(botsDirectory: string): Record<string, string[]> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(skillsRoot(botsDirectory), ASSIGNED), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).flatMap(([id, names]) =>
      (BOT_ID.test(id) && Array.isArray(names) ? [[id, names.filter((name): name is string => typeof name === "string")]] : [])));
  } catch { return {}; }
}

function writeAssigned(botsDirectory: string, all: Record<string, string[]>) {
  mkdirSync(skillsRoot(botsDirectory), { recursive: true });
  writeWhole(path.join(skillsRoot(botsDirectory), ASSIGNED), `${JSON.stringify(all, null, 2)}\n`);
}

const exists = (botsDirectory: string, name: string) => existsSync(path.join(skillsRoot(botsDirectory), name, "SKILL.md"));

/** 이 봇에 배정한 스킬의 이름. 보관함에서 지워진 것은 빠진다. */
export function assignedSkills(botsDirectory: string, botId: string): string[] {
  return (readAssigned(botsDirectory)[botId] ?? []).filter((name) => exists(botsDirectory, name));
}

/** 봇에 배정할 스킬을 통째로 바꾼다. 보관함에 없는 이름은 받지 않는다. */
export function assignSkills(botsDirectory: string, botId: string, names: readonly string[]): string[] {
  if (!BOT_ID.test(botId)) throw new RelayError("INVALID_ARGUMENT", "봇 ID 형식이 아닙니다.");
  const wanted = [...new Set(names.map((name) => nativeBotSkillName(name)))];
  if (wanted.length > MAX_NATIVE_BOT_SKILLS) throw new RelayError("INVALID_ARGUMENT", `스킬은 봇마다 ${MAX_NATIVE_BOT_SKILLS}개까지 배정할 수 있습니다.`);
  const missing = wanted.find((name) => !exists(botsDirectory, name));
  if (missing) throw new RelayError("NOT_FOUND", `스킬을 찾을 수 없습니다: ${missing}`, 3, 404);
  const all = readAssigned(botsDirectory);
  if (wanted.length) all[botId] = wanted; else delete all[botId];
  writeAssigned(botsDirectory, all);
  return wanted;
}

/** 봇을 지울 때 배정도 지운다. */
export function forgetSkills(botsDirectory: string, botId: string): void {
  const all = readAssigned(botsDirectory);
  if (!(botId in all)) return;
  delete all[botId];
  try { writeAssigned(botsDirectory, all); } catch { /* 남아도 없는 봇의 배정은 읽히지 않는다 */ }
}

// ── 보관함 ──

function skillOf(botsDirectory: string, name: string, users: Record<string, string[]>): NativeBotSkill | null {
  const folder = path.join(skillsRoot(botsDirectory), name);
  try {
    const stat = statSync(path.join(folder, "SKILL.md"));
    const entries = filesIn(folder);
    const text = read(path.join(folder, "SKILL.md")) ?? "";
    return {
      name, description: (skillHead(text).description ?? "").replace(/\s+/g, " ").trim(), size: stat.size,
      updatedAt: Math.max(...entries.map((entry) => entry.mtime), Math.round(stat.mtimeMs)), files: entries.length,
      bots: Object.entries(users).filter(([, names]) => names.includes(name)).map(([id]) => id),
    };
  } catch { return null; }
}

/** 보관함의 스킬들(이름순). */
export function listSkills(botsDirectory: string): NativeBotSkill[] {
  let names: string[];
  try { names = readdirSync(skillsRoot(botsDirectory)); } catch { return []; }
  const users = readAssigned(botsDirectory);
  return names.filter((name) => /^[a-z0-9][a-z0-9-]{0,62}$/.test(name)).sort()
    .flatMap((name) => { const skill = skillOf(botsDirectory, name, users); return skill ? [skill] : []; });
}

export function readSkill(botsDirectory: string, name: string): { skill: NativeBotSkill; text: string; version: string } | null {
  const text = read(path.join(skillsRoot(botsDirectory), nativeBotSkillName(name), "SKILL.md"));
  const skill = text === null ? null : skillOf(botsDirectory, name, readAssigned(botsDirectory));
  return skill && text !== null ? { skill, text, version: versionOf(text) } : null;
}

/** SKILL.md의 머리말을 검사한다. 에이전트는 설명을 보고 스킬을 고르므로 설명이 있어야 한다. */
function checkHead(name: string, text: string) {
  const head = skillHead(text);
  if (!head.description?.trim()) throw new RelayError("INVALID_ARGUMENT", "SKILL.md 맨 위에 `---`로 감싼 머리말과 description(언제 쓰는 스킬인지)이 필요합니다.");
  if (head.name !== undefined && head.name !== name) throw new RelayError("INVALID_ARGUMENT", `머리말의 name(${head.name})이 스킬 이름(${name})과 다릅니다.`);
}

/** 스킬을 만들거나 SKILL.md를 고친다. base를 주면 그 사이 다른 쪽이 고친 글을 덮어쓰지 않는다. */
export function writeSkill(botsDirectory: string, name: string, text: string, base?: string): { skill: NativeBotSkill; text: string; version: string } {
  nativeBotSkillName(name);
  if (Array.from(text).length > MAX_NATIVE_BOT_SKILL) throw new RelayError("INVALID_ARGUMENT", `SKILL.md는 ${MAX_NATIVE_BOT_SKILL.toLocaleString("en-US")}자 이내여야 합니다.`);
  checkHead(name, text);
  const folder = path.join(skillsRoot(botsDirectory), name), file = path.join(folder, "SKILL.md");
  const current = read(file);
  if (base !== undefined && (current === null ? "new" : versionOf(current)) !== base) {
    throw new RelayError("CONFLICT", current === null ? "그 사이 스킬이 지워졌습니다." : "그 사이 다른 곳에서 이 스킬을 고쳤습니다. 다시 불러와 확인해 주세요.", 2, 409, { version: current === null ? "new" : versionOf(current) });
  }
  mkdirSync(folder, { recursive: true });
  writeWhole(file, text);
  return readSkill(botsDirectory, name)!;
}

/** 스킬을 보관함에서 지우고 모든 봇의 배정에서 뺀다. */
export function removeSkill(botsDirectory: string, name: string): boolean {
  const folder = path.join(skillsRoot(botsDirectory), nativeBotSkillName(name));
  if (!existsSync(folder)) return false;
  rmSync(folder, { recursive: true, force: true });
  const all = readAssigned(botsDirectory);
  let touched = false;
  for (const [id, names] of Object.entries(all)) if (names.includes(name)) { touched = true; const left = names.filter((item) => item !== name); if (left.length) all[id] = left; else delete all[id]; }
  if (touched) writeAssigned(botsDirectory, all);
  return true;
}

/**
 * 만들어 둔 스킬 폴더(SKILL.md가 든 폴더)를 보관함에 들인다. 이름은 머리말의 name, 없으면 폴더 이름이다.
 * 같은 이름이 있으면 replace를 줄 때만 바꾼다.
 */
export function importSkill(botsDirectory: string, folder: string, options: { name?: string; replace?: boolean } = {}): NativeBotSkill {
  const source = path.resolve(folder);
  const text = read(path.join(source, "SKILL.md"));
  if (text === null) throw new RelayError("NOT_FOUND", `SKILL.md가 없습니다: ${source}`, 3, 404);
  const name = nativeBotSkillName(options.name ?? skillHead(text).name ?? path.basename(source));
  if (Array.from(text).length > MAX_NATIVE_BOT_SKILL) throw new RelayError("INVALID_ARGUMENT", `SKILL.md는 ${MAX_NATIVE_BOT_SKILL.toLocaleString("en-US")}자 이내여야 합니다.`);
  checkHead(name, text);
  const target = path.join(skillsRoot(botsDirectory), name);
  const inside = (parent: string, child: string) => { const relative = path.relative(parent, child); return !relative || (!relative.startsWith("..") && !path.isAbsolute(relative)); };
  if (inside(skillsRoot(botsDirectory), source)) throw new RelayError("INVALID_ARGUMENT", "보관함 안의 폴더는 다시 들일 수 없습니다.");
  if (existsSync(target) && !options.replace) throw new RelayError("CONFLICT", `같은 이름의 스킬이 있습니다: ${name}. 바꾸려면 --replace를 줍니다.`, 2, 409);
  const entries = filesIn(source);
  mkdirSync(skillsRoot(botsDirectory), { recursive: true });
  copyTree(source, target, entries);
  return skillOf(botsDirectory, name, readAssigned(botsDirectory))!;
}

// ── 봇이 도는 폴더에 두기 ──

type Placed = { folder: string; stamps: Record<string, string> };
const readPlaced = (home: string): Placed => {
  try {
    const parsed = JSON.parse(readFileSync(path.join(home, PLACED), "utf8")) as Partial<Placed>;
    return { folder: typeof parsed.folder === "string" ? parsed.folder : "", stamps: parsed.stamps && typeof parsed.stamps === "object" ? parsed.stamps as Record<string, string> : {} };
  } catch { return { folder: "", stamps: {} }; }
};

/** 배정한 스킬을 봇이 도는 폴더에 둔다(바뀐 것만 다시 옮긴다). 배정이 풀린 것은 Relay가 둔 것만 지운다. 둔 스킬을 돌려준다. */
export function placeSkills(botsDirectory: string, home: string, bot: Pick<NativeBot, "id" | "engine">): NativeBotSkill[] {
  const names = assignedSkills(botsDirectory, bot.id);
  const before = readPlaced(home);
  const folder = skillFolderOf(bot.engine);
  if (!names.length && !Object.keys(before.stamps).length) return [];
  const users = readAssigned(botsDirectory);
  const stamps: Record<string, string> = {};
  const placed: NativeBotSkill[] = [];
  for (const name of names) {
    const source = path.join(skillsRoot(botsDirectory), name);
    try {
      const entries = filesIn(source);
      const stamp = stampOf(entries);
      const target = path.join(home, folder, name);
      if (before.folder !== folder || before.stamps[name] !== stamp || !existsSync(path.join(target, "SKILL.md"))) copyTree(source, target, entries);
      stamps[name] = stamp;
      const skill = skillOf(botsDirectory, name, users);
      if (skill) placed.push(skill);
    } catch { /* 읽지 못한 스킬은 이번 차례에 두지 않는다 */ }
  }
  for (const name of Object.keys(before.stamps)) {
    if (before.folder === folder && name in stamps) continue;
    if (/^[a-z0-9][a-z0-9-]{0,62}$/.test(name) && before.folder) try { rmSync(path.join(home, before.folder, name), { recursive: true, force: true }); } catch { /* 다음 차례에 지운다 */ }
  }
  const next = JSON.stringify({ folder, stamps });
  if (JSON.stringify(before) !== next) try { writeWhole(path.join(home, PLACED), next); } catch { /* 다음 차례에 다시 옮긴다 */ }
  return placed;
}

const oneLine = (value: string) => value.replace(/[\r\n`<>]/g, " ").replace(/\s+/g, " ").trim();

/** 지침의 「스킬」 절. 배정한 스킬이 없어도 새 스킬을 만드는 법은 적는다. */
export function skillGuide(engine: NativeBotEngine, placed: readonly NativeBotSkill[]): string {
  const folder = skillFolderOf(engine).replaceAll("\\", "/");
  return [
    "## 스킬",
    "",
    ...(placed.length ? [
      `- 주인이 이 봇에 배정한 스킬입니다. 맡은 일이 설명과 맞으면 그 스킬의 지침(집 폴더의 \`${folder}/<이름>/SKILL.md\`)을 먼저 읽고 따릅니다.`,
      ...placed.map((skill) => `  - \`${skill.name}\`${skill.description ? ` — ${oneLine(skill.description).slice(0, 300)}` : ""}`),
    ] : ["- 주인이 이 봇에 배정한 스킬은 아직 없습니다."]),
    "- 새 스킬은 사용자가 직접 만들라고 했을 때만 만듭니다. Skill Creator 스킬(skill-creator)을 쓸 수 있으면 그것으로 만들고, 다 만든 폴더를 `relay self skill add <폴더>`로 등록합니다(Bots의 스킬 목록에 올라가고 이 봇에 배정됩니다).",
  ].join("\n");
}
