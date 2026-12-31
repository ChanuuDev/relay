import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkHomeWrite } from "../environment";
import { RelayError, storageError } from "../errors";
import { codexHomes, grokHome, homeDirectory, type HookChange } from "../hooks/install";
import sessionSource from "../../skills/relay-session/SKILL.md" with { type: "text" };
import sessionOpenai from "../../skills/relay-session/agents/openai.yaml" with { type: "text" };
import memoSource from "../../skills/relay-memo/SKILL.md" with { type: "text" };
import memoOpenai from "../../skills/relay-memo/agents/openai.yaml" with { type: "text" };
import graphSource from "../../skills/relay-graph/SKILL.md" with { type: "text" };
import graphOpenai from "../../skills/relay-graph/agents/openai.yaml" with { type: "text" };
import embeddingSource from "../../skills/relay-embedding/SKILL.md" with { type: "text" };
import embeddingOpenai from "../../skills/relay-embedding/agents/openai.yaml" with { type: "text" };
import blueprintSource from "../../skills/relay-blueprint/SKILL.md" with { type: "text" };
import blueprintOpenai from "../../skills/relay-blueprint/agents/openai.yaml" with { type: "text" };
import inventorySource from "../../skills/relay-inventory/SKILL.md" with { type: "text" };
import inventoryOpenai from "../../skills/relay-inventory/agents/openai.yaml" with { type: "text" };
import taskSource from "../../skills/relay-task/SKILL.md" with { type: "text" };
import taskOpenai from "../../skills/relay-task/agents/openai.yaml" with { type: "text" };

export type SkillHost = "claude" | "grok" | "codex" | "gemini";
/** 세션 기록(relay-session), 메모 읽기·쓰기(relay-memo), 메모 그래프에서 맥락 고르기(relay-graph), 메모 의미 검색의 색인 만들기(relay-embedding), 노드로 조립한 블루프린트 읽기·전달(relay-blueprint), 설계 메모 → Task → 업무 보드 절차(relay-task), 채팅에서 도구 등록·배정(relay-inventory). 모두 같은 규칙으로 설치한다. */
export const SKILL_NAMES = ["relay-session", "relay-memo", "relay-graph", "relay-embedding", "relay-blueprint", "relay-task", "relay-inventory"] as const;
export type SkillName = typeof SKILL_NAMES[number];
export const SKILL_NAME: SkillName = "relay-session";

export interface SkillInstallEntry {
  skill: SkillName;
  host: SkillHost;
  path: string;
  status: HookChange;
  detail?: string;
}

/** A project copy of a skill (`<project>/.claude/skills/<skill>` and the like) whose content is not what this executable installs. */
export interface StaleProjectCopy { skill: SkillName; host: SkillHost; path: string }

export interface SkillInstallResult {
  schemaVersion: 1;
  skills: SkillName[];
  targets: SkillInstallEntry[];
  /** Project copies under the working directory that fell behind. A host reads the project copy before the user's, so these hide what was just installed. */
  stale: StaleProjectCopy[];
}

export interface SkillInstallOptions {
  homeDirectory?: string;
  /** Codex home directories to install in; by default `$CODEX_HOME` when set, and `~/.codex`. */
  codexHomes?: string[];
  grokHome?: string;
  geminiHome?: string;
  /** Replace an existing copy whose content differs; without it the host is reported as skipped. */
  force?: boolean;
  /** Where to look for project copies that fell behind; by default the working directory. */
  projectDirectory?: string;
}

/** The aliases a reader may pass to relay-session. Cursor reads the Claude and Codex copies, so it gets no copy of its own. */
export const ARGUMENT_HINT = "argument-hint: codex|claude|grok|cursor|gemini";
/** What a reader passes to relay-memo: the ID the notes app copied, or words to search for. ASCII so the PowerShell installer can write it as is. */
export const MEMO_ARGUMENT_HINT = "argument-hint: <memo-id|folder-id|query>";
/** What a reader passes to relay-graph: what the work is about, or the ID the graph copied. */
export const GRAPH_ARGUMENT_HINT = "argument-hint: <query|memo-id>";
/** What a reader passes to relay-embedding: which part of the index work to do. With nothing, it looks at the state and does what is needed. */
export const EMBEDDING_ARGUMENT_HINT = "argument-hint: [status|cards|run|setup|doctor|eval]";
/** What a reader passes to relay-blueprint: a blueprint ID or slug, or a subcommand like list/bots/send. */
export const BLUEPRINT_ARGUMENT_HINT = "argument-hint: <blueprint-id|slug|list|bots|send>";
/** What a reader passes to relay-task: a blueprint to run end to end with relay loop, a design memo ID to resume, the Task ID the Tasks app copied, or nothing to plan the work at hand. */
export const TASK_ARGUMENT_HINT = "argument-hint: [blueprint-id|design-memo-id|task-id]";

// The skills ship inside the executable, so an installation never depends on a checkout or on a link to one.
const SOURCES: Record<SkillName, { skill: string; openai: string; hint: string }> = {
  "relay-session": { skill: sessionSource as unknown as string, openai: sessionOpenai as unknown as string, hint: ARGUMENT_HINT },
  "relay-memo": { skill: memoSource as unknown as string, openai: memoOpenai as unknown as string, hint: MEMO_ARGUMENT_HINT },
  "relay-graph": { skill: graphSource as unknown as string, openai: graphOpenai as unknown as string, hint: GRAPH_ARGUMENT_HINT },
  "relay-embedding": { skill: embeddingSource as unknown as string, openai: embeddingOpenai as unknown as string, hint: EMBEDDING_ARGUMENT_HINT },
  "relay-blueprint": { skill: blueprintSource as unknown as string, openai: blueprintOpenai as unknown as string, hint: BLUEPRINT_ARGUMENT_HINT },
  "relay-inventory": { skill: inventorySource as unknown as string, openai: inventoryOpenai as unknown as string, hint: 'argument-hint: "[tool|source] [bot]"' },
  "relay-task": { skill: taskSource as unknown as string, openai: taskOpenai as unknown as string, hint: TASK_ARGUMENT_HINT },
};

/** Claude Code, Grok and Gemini read argument-hint from the frontmatter; Codex reads agents/openai.yaml instead. */
export function skillFiles(host: SkillHost, skill: SkillName = SKILL_NAME): Record<string, string> {
  const source = SOURCES[skill];
  if (host === "codex") return { "SKILL.md": source.skill, "agents/openai.yaml": source.openai };
  return { "SKILL.md": source.skill.replace(/^---(\r?\n)/, (_match, eol: string) => `---${eol}${source.hint}${eol}`) };
}

/** Where each host reads user-level skills from. */
export function skillRoots(options: SkillInstallOptions = {}): { host: SkillHost; root: string }[] {
  const home = homeDirectory(options);
  return [
    { host: "claude", root: path.join(home, ".claude") },
    { host: "grok", root: grokHome(options, home) },
    ...codexHomes(options, home).map(root => ({ host: "codex" as const, root })),
    { host: "gemini", root: options.geminiHome ?? path.join(home, ".gemini") },
  ];
}

type Entry = { kind: "missing" } | { kind: "link"; target: string | null } | { kind: "file" } | { kind: "directory" };

// lstat never follows the link, so a dangling junction or symlink is still seen as a link rather than as nothing.
function inspect(file: string): Entry {
  let stat;
  try { stat = lstatSync(file); } catch { return { kind: "missing" }; }
  if (stat.isSymbolicLink()) {
    let target: string | null = null;
    try { target = readlinkSync(file).replace(/^\\\\\?\\/, ""); } catch { /* 대상을 읽지 못해도 링크는 교체한다 */ }
    return { kind: "link", target };
  }
  return stat.isDirectory() ? { kind: "directory" } : { kind: "file" };
}

/** Removes the link entry only; whatever it pointed to is never touched. */
function removeLink(file: string) {
  try { unlinkSync(file); }
  catch { rmdirSync(file); }
  if (inspect(file).kind !== "missing") throw new Error(`link not removed: ${file}`);
}

function writeFile(file: string, content: string) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.relay-tmp`;
  writeFileSync(temp, content, "utf8");
  renameSync(temp, file);
}

// 3.42.0에서 배포한 원본만 자동 갱신한다. 줄바꿈을 제외한 사용자 편집은 그대로 둔다.
const previousCopies: Record<string, string[]> = {
  "relay-session/agents/openai.yaml": ["808631bcd98d12012c54a3dcdcf7435cf9a3895d0099c4b9e8c81f49887759d4"],
  "relay-inventory/SKILL.md": [
    "db59db0a9731a2cb61209dafdcff787ae258bbbb3428ace0cad53d4477ab1a82",
    "07906d1797329a66fd60afacaeec57c416eacfee2c30a083e03d4349c9cd8110",
  ],
};

function installTarget(skill: SkillName, host: SkillHost, root: string, force: boolean): SkillInstallEntry {
  const dir = path.join(root, "skills", skill);
  try {
    const files = skillFiles(host, skill);
    const notes: string[] = [];
    const top = inspect(dir);
    if (top.kind === "file") return { skill, host, path: dir, status: "skipped", detail: "스킬 폴더 자리에 파일이 있습니다." };
    // A skill folder that is itself a link breaks as soon as its target moves, so the link gives way to a real copy.
    if (top.kind === "link") {
      removeLink(dir);
      notes.push(`링크를 실제 사본으로 교체 (이전 대상: ${top.target ?? "알 수 없음"})`);
    }
    const states = Object.entries(files).map(([relative, content]) => {
      const file = path.join(dir, relative);
      const entry = inspect(file);
      if (entry.kind === "link") return { file, content, state: "link" as const };
      if (entry.kind === "missing") return { file, content, state: "missing" as const };
      if (entry.kind === "directory") throw new Error(`directory in place of file: ${file}`);
      const current = readFileSync(file, "utf8");
      if (current === content) return { file, content, state: "same" as const };
      const known = previousCopies[skill + "/" + relative]?.includes(createHash("sha256").update(current.replaceAll("\r\n", "\n")).digest("hex"));
      return { file, content, state: known ? "previous" as const : "differs" as const };
    });
    // Compare everything before writing anything, so a user-edited copy is kept unless replacement is explicit.
    if (!force && states.some(s => s.state === "differs")) {
      return { skill, host, path: dir, status: "skipped", detail: "기존 스킬 내용이 다릅니다. 확인 후 --force로 교체하세요." };
    }
    for (const s of states) {
      if (s.state === "same") continue;
      if (s.state === "link") { removeLink(s.file); notes.push(`${path.basename(s.file)} 링크를 실제 파일로 교체`); }
      writeFile(s.file, s.content);
    }
    const status: HookChange = states.every(s => s.state === "same") ? "unchanged" : top.kind === "directory" ? "updated" : "added";
    return { skill, host, path: dir, status, ...(notes.length ? { detail: notes.join("; ") } : {}) };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    return { skill, host, path: dir, status: "skipped", detail: `파일을 쓸 수 없습니다${code ? ` (${code})` : ""}.` };
  }
}

/** Where each host reads a project's own skills from, relative to the project folder. */
const PROJECT_FOLDERS: { host: SkillHost; folder: string }[] = [
  { host: "claude", folder: ".claude" }, { host: "codex", folder: ".agents" }, { host: "grok", folder: ".grok" }, { host: "gemini", folder: ".gemini" }];

/** Project copies whose content differs from what this executable installs. They are only reported: the project owns those files,
 *  and an agent that sees the skill twice cannot tell which one is current. Line endings are ignored, since Git may have rewritten them. */
export function staleProjectCopies(directory: string, userRoots: string[]): StaleProjectCopy[] {
  const key = (file: string) => (process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file));
  const lf = (text: string) => text.replace(/\r\n/g, "\n");
  return PROJECT_FOLDERS.flatMap(({ host, folder }) => {
    const root = path.join(directory, folder);
    // Run from the home folder, these are the user copies that were just installed.
    if (userRoots.some(user => key(user) === key(root))) return [];
    return SKILL_NAMES.flatMap((skill): StaleProjectCopy[] => {
      const dir = path.join(root, "skills", skill);
      try {
        const differs = Object.entries(skillFiles(host, skill)).some(([relative, content]) => {
          const file = path.join(dir, relative);
          return inspect(file).kind === "file" && lf(readFileSync(file, "utf8")) !== lf(content);
        });
        return differs ? [{ skill, host, path: dir }] : [];
      } catch { return []; }
    });
  });
}

/** Every skill on every host, skill by skill, so the relay-session rows come first as they always have. */
export function installSkills(options: SkillInstallOptions = {}): SkillInstallResult {
  try {
    const force = options.force === true;
    const roots = skillRoots(options);
    checkHomeWrite(...roots.map(({ root }) => root));
    return { schemaVersion: 1, skills: [...SKILL_NAMES],
      targets: SKILL_NAMES.flatMap(skill => roots.map(({ host, root }) => installTarget(skill, host, root, force))),
      stale: staleProjectCopies(options.projectDirectory ?? process.cwd(), roots.map(({ root }) => root)) };
  } catch (error) {
    throw error instanceof RelayError ? error : storageError(error);
  }
}
