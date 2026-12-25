import { lstatSync, type BigIntStats } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";
import { git, gitFail, unwritten } from "./git";
import type { Repo } from "./repo";

/* git이 작업 폴더를 바꾸기 전에 그래도 되는지 본다. git은 다른 프로그램이 잡은 파일을 건너뛰고도 끝났다고 하거나 반쯤 바꾼 채 멈추고, 무시하는 파일은 묻지 않고 덮는다.
   건너뛴 파일은 옛 내용 그대로 변경으로 보여, 모르고 커밋하면 받은 내용이 되돌려진다. 그래서 그런 파일이 있으면 시작하지 않는다. */

/** 바뀔 파일들. 새로 생기는 것은 A, 없어지는 것은 D다. */
export type Changes = ReadonlyMap<string, string>;

/** 하위 모듈은 뺀다. git은 그 폴더를 건드리지 않는다. 견줄 수 없으면 비어 있다. 까닭은 뒤이어 부르는 git이 알린다. */
async function compare({ root }: Repo, args: string[], input?: string): Promise<Changes> {
  const { code, out } = await git(root, ["diff-tree", "-r", "-z", "--name-status", "--no-renames", "--ignore-submodules", ...args], input === undefined ? {} : { input }), parts = code ? [] : out.toString("utf8").split("\0"), rows = new Map<string, string>();
  // 여러 커밋이 같은 파일을 바꾸면 맨 처음 것이 지금과의 차이다.
  for (let i = 0; i + 1 < parts.length; i += 2) if (!rows.has(parts[i + 1]!)) rows.set(parts[i + 1]!, parts[i]!);
  return rows;
}
/** from에서 to로 옮길 때 바뀌는 파일. 첫 커밋 전(null)이면 모두 새로 생긴다. */
export async function between(repo: Repo, from: string | null, to: string): Promise<Changes> {
  if (from !== null) return compare(repo, [from, to]);
  const { code, out } = await git(repo.root, ["ls-tree", "-r", "-z", "--full-tree", to]);
  return new Map(code ? [] : out.toString("utf8").split("\0").flatMap((row) => (row && !row.startsWith("160000 ") ? [[row.slice(row.indexOf("\t") + 1), "A"] as const] : [])));
}
/** to를 지금 브랜치에 합칠 때 바뀌는 파일: 갈라진 뒤에 그쪽이 바꾼 것 */
export async function incoming(repo: Repo, to: string): Promise<Changes> {
  const { code, out } = await git(repo.root, ["merge-base", "HEAD", to]);
  return code ? new Map() : between(repo, out.toString("utf8").trim(), to);
}
/** 커밋들이 바꾼 파일. back이면 그 커밋들을 되돌릴 때 바뀌는 것이다. 커밋은 온전한 해시로 준다. */
export const changedIn = async (repo: Repo, commits: readonly string[], back: boolean): Promise<Changes> => (!commits.length ? new Map() : compare(repo, ["--stdin", "--no-commit-id", "--root", ...(back ? ["-R"] : [])], `${commits.join("\n")}\n`));

/** 잃거나 막힐 파일이 있으면 던진다. */
export async function ensureClear(repo: Repo, changes: Changes): Promise<void> {
  const names = [...changes.keys()], found = await inTheWay(repo.root, names.filter((file) => changes.get(file) === "A"), { most: 200 });
  // 무시하지 않는 새 파일이 있으면 git이 스스로 멈춘다.
  const ignored = found.length ? await ignoredOf(repo, found) : [];
  if (ignored.length) throw gitFail("GIT_IGNORED", { files: ignored.slice(0, 20) });
  await ensureWritable(repo, names, names.filter((file) => changes.get(file) !== "D"));
}

/** 이 가운데 무시하는 파일. 색인에 든 파일은 무시하는 것으로 치지 않는다. check-ignore는 LITERAL을 받지 않아, `:`로 시작하는 이름을 `./`로 막는다. env로 다른 색인을 볼 수 있다. */
export const ignoredOf = async ({ root }: Repo, files: readonly string[], env: Record<string, string> = {}): Promise<string[]> => (await git(root, ["check-ignore", "-z", "--stdin"], { env, input: files.map((file) => `./${file}\0`).join("") })).out.toString("utf8").split("\0").flatMap((file) => (file ? [file.slice(2)] : []));

/** 파일이 든 폴더들. 가까운 것부터다. */
export const above = (file: string) => { const out: string[] = []; for (let at = path.posix.dirname(file); at !== "."; at = path.posix.dirname(at)) out.push(at); return out; };
/**
 * names에 쓰면 사라질 파일. git은 쓸 자리를 막는 폴더를 통째로 지우고, 윗폴더 자리에 있는 파일도 묻지 않고 지운다.
 * spare가 참이면 사라져도 되는 파일이다. 막는 폴더가 크면 앞의 몇 개만 찾는다.
 */
export async function inTheWay(root: string, names: readonly string[], { spare = () => false, most = 20 }: { spare?: (file: string, found: BigIntStats | null) => boolean | Promise<boolean>; most?: number } = {}): Promise<string[]> {
  const out = new Set<string>(), look = (file: string) => lstat(path.join(root, file), { bigint: true }).catch(() => null);
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(path.join(root, folder), { withFileTypes: true })) {
      if (out.size >= most) return;
      const file = `${folder}/${entry.name}`;
      if (entry.isDirectory()) await walk(file); else if (!await spare(file, null)) out.add(file);
    }
  };
  const spots = [...new Set(names.flatMap(above))].map((file) => ({ file, upper: true })).concat(names.map((file) => ({ file, upper: false })));
  for (let i = 0; i < spots.length && out.size < most; i += 256) await Promise.all(spots.slice(i, i + 256).map(async ({ file, upper }) => {
    const found = await look(file);
    if (found?.isDirectory()) { if (!upper) await walk(file); } else if (found && !await spare(file, found)) out.add(file);
  }));
  return [...out];
}

/** 링크인 폴더를 지나는 이름. Windows의 git은 정션을 보통 폴더로 여겨 안의 파일까지 보이는데, 거기서 지우거나 쓰면 정션이 가리키는 다른 곳이 바뀐다. */
export async function throughLink(root: string, names: readonly string[]): Promise<string[]> {
  const links = new Set((await Promise.all([...new Set(names.flatMap(above))].map(async (folder) => ((await lstat(path.join(root, folder)).catch(() => null))?.isSymbolicLink() ? [folder] : [])))).flat());
  return links.size ? names.filter((file) => above(file).some((folder) => links.has(folder))) : [];
}
/** Windows가 장치로 보는 이름(nul, con, aux…). 확장자가 붙어도 같다. git은 이런 파일을 넣지도 지우지도 못한다. */
export const devices = (files: readonly string[]): string[] => (process.platform === "win32" ? files.filter((file) => file.split("/").some((part) => /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9])(?: *\.|$)/i.test(part))) : []);

// ── 다른 프로그램이 잡은 파일과 너무 긴 경로 (Windows) ──

const DELETE = 0x1_0000, SHARE_ALL = 7, OPEN_EXISTING = 3, AS_IT_IS = 0x0220_0000;
/** 그 파일을 지울 수 있게 열어 본다. git은 고칠 파일을 지우고 새로 쓰는데, 엑셀처럼 함께 쓰기를 막고 연 프로그램이 있으면 지우지 못한다. 열어 보기만 하므로 파일은 그대로다. */
function load(): ((at: string) => boolean) | null {
  try {
    const { dlopen, FFIType: t } = require("bun:ffi") as typeof import("bun:ffi");
    const { CreateFileW, CloseHandle } = dlopen("kernel32.dll", { CreateFileW: { args: [t.ptr, t.u32, t.u32, t.ptr, t.u32, t.u32, t.u64], returns: t.i64 }, CloseHandle: { args: [t.i64], returns: t.i32 } }).symbols;
    return (at) => {
      const held = CreateFileW(Buffer.from(`${path.toNamespacedPath(at)}\0`, "utf16le"), DELETE, SHARE_ALL, null, OPEN_EXISTING, AS_IT_IS, 0n);
      if (held === -1n) return false;
      CloseHandle(held);
      return true;
    };
  } catch { return null; }
}
let kernel: ReturnType<typeof load> | undefined;
/** 한 번에 열어 볼 파일의 수. 이보다 많으면 나머지는 git이 하다가 알린다. */
const LOOKS = 5_000;

/** 다른 프로그램이 잡고 있거나 경로가 너무 길어 git이 바꾸지 못할 파일이 있으면 던진다. made는 그 가운데 새로 쓸 파일이다. */
export async function ensureWritable({ root }: Repo, names: readonly string[], made: readonly string[] = []): Promise<void> {
  if (process.platform !== "win32") return;
  // Git은 core.longpaths를 켜지 않으면 파일은 259자, 폴더는 247자까지만 만든다.
  const long = made.filter((file) => { const at = path.join(root, file); return at.length >= 260 || path.dirname(at).length >= 248; });
  if (long.length && (await git(root, ["config", "--type=bool", "core.longpaths"])).out.toString("utf8").trim() !== "true") throw gitFail("GIT_LONG_PATH", { files: long.slice(0, 20) });
  const free = kernel === undefined ? kernel = load() : kernel;
  let held = free ? names.slice(0, LOOKS) : [];
  // 백신이나 색인 프로그램은 잠깐 잡았다가 놓는다.
  for (let tried = 0; held.length && tried < 4; tried++) {
    if (tried) await new Promise((go) => setTimeout(go, 80 * tried));
    const still: string[] = [];
    for (let i = 0; i < held.length; i++) {
      const at = path.join(root, held[i]!), found = lstatSync(at, { throwIfNoEntry: false });
      if (found && !found.isDirectory() && !free!(at)) still.push(held[i]!);
      // 파일이 많으면 다른 요청이 멈추지 않게 조금씩 한다.
      if (i % 200 === 199) await new Promise((go) => setTimeout(go, 0));
    }
    held = still;
  }
  if (held.length) throw gitFail("GIT_LOCKED", { files: held.slice(0, 20) });
}
/** 열어 읽을 수 있는지. 혼자 쓰겠다고 연 프로그램이 있으면 읽지도 못한다. 엑셀이 문서 옆에 만드는 `~$이름`이 그렇다. */
export const readable = (at: string): Promise<boolean> => open(at, "r").then((held) => held.close().then(() => true), () => false);
/** git이 하면서 적은 말 가운데 사람이 알아야 할 것 */
export function warned(text: string): string[] {
  const files = unwritten(text);
  return [
    ...(files.length ? [`다른 프로그램이 쓰고 있어 바꾸지 못한 파일이 있습니다: ${files.slice(0, 5).join(", ")}${files.length > 5 ? ` 외 ${files.length - 5}개` : ""}. 옛 내용이 변경으로 보이니, 커밋하지 말고 그 프로그램에서 닫은 뒤 되돌려 주세요.`] : []),
    ...(/^warning: .*Not rewinding/m.test(text) ? ["하던 일은 그만뒀지만, 멈춘 뒤에 따로 만든 커밋이 있어 시작하기 전으로 돌아가지는 않았습니다. 이력을 확인해 주세요."] : []),
    ...(/^Applying autostash resulted in conflicts/m.test(text) ? ["하던 변경을 잠깐 치웠다가 도로 꺼내면서 충돌했습니다. 충돌한 파일을 풀어 주세요. 그 변경은 스태시에도 남아 있습니다."] : []),
  ];
}
/** 실행에 적을 말. 없으면 적지 않는다. */
export const noted = (notes: readonly string[]): { note?: string } => (notes.length ? { note: notes.join(" ") } : {});
