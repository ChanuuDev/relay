import { lstat, readFile, readlink } from "node:fs/promises";
import path from "node:path";
import { GIT_MAX_TEXT, type GitContent, type GitEncoding, type GitEol, type GitSide, type GitWhole } from "@relay/core";
import { git, gitText, LITERAL } from "./git";
import { stateOf, type Repo } from "./repo";
import { stampOf } from "./status";

/* 비교할 두 판의 내용. 판은 커밋 해시, WORK(작업 파일), EMPTY(아무것도 없음) 가운데 하나다. */
export const WORK = "work", EMPTY = "empty";

const IMAGES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon" };
export const IMAGE_TYPES: ReadonlySet<string> = new Set(Object.values(IMAGES));
export const imageType = (file: string): string | null => IMAGES[file.split(".").pop()!.toLowerCase()] ?? null;
const read = (encoding: string, bytes: Uint8Array) => { try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { return null; } };
export function eolOf(text: string): GitEol {
  const all = text.split("\n").length - 1, crlf = text.split("\r\n").length - 1;
  return all === 0 ? "none" : crlf === 0 ? "lf" : crlf === all ? "crlf" : "mixed";
}
/** 글이면 줄바꿈을 LF로 맞춘 글과 원래 인코딩·줄바꿈. 이진이면 null. 옛 한글 파일(CP949)은 TextDecoder의 euc-kr이 읽는다. */
export function decodeText(bytes: Uint8Array): { text: string; eol: GitEol; encoding: GitEncoding } | null {
  const [a, b, c] = bytes, made = (text: string | null, encoding: GitEncoding) => (text === null ? null : { text: text.replaceAll("\r\n", "\n"), eol: eolOf(text), encoding });
  if (a === 0xff && b === 0xfe) return made(read("utf-16le", bytes), "utf-16le");
  if (a === 0xfe && b === 0xff) return made(read("utf-16be", bytes), "utf-16be");
  if (bytes.subarray(0, 8_000).includes(0)) return null;
  if (a === 0xef && b === 0xbb && c === 0xbf) return made(read("utf-8", bytes), "utf-8-bom");
  return made(read("utf-8", bytes), "utf-8") ?? made(read("euc-kr", bytes), "euc-kr");
}
function sideOf(file: string, bytes: Uint8Array, blob: string | null): GitSide {
  const type = imageType(file);
  if (type) return { kind: "image", size: bytes.length, type, blob };
  const found = decodeText(bytes);
  if (!found) return { kind: "binary", size: bytes.length };
  // Git LFS가 저장소에 두는 쪽지. 실제 파일은 다른 곳에 있다.
  const lfs = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\n[^]*?^size (\d+)$/m.exec(found.text);
  return lfs ? { kind: "lfs", size: Number(lfs[1]) } : { kind: "text", ...found };
}

type Loaded = { side: GitSide; mode: string | null };
async function committed(repo: Repo, revision: string, file: string, signal?: AbortSignal): Promise<Loaded> {
  const row = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t/.exec(await gitText(repo.root, ["ls-tree", "-z", "-l", "--full-tree", revision, "--", file], { env: LITERAL, signal }));
  if (!row) return { side: { kind: "none" }, mode: null };
  const [, mode, type, id, length] = row, size = Number(length);
  if (type === "commit") return { side: { kind: "submodule", commit: id! }, mode: mode! };
  if (imageType(file)) return { side: { kind: "image", size, type: imageType(file)!, blob: id! }, mode: mode! };
  if (size > GIT_MAX_TEXT) return { side: { kind: "large", size }, mode: mode! };
  const bytes = (await git(repo.root, ["cat-file", "blob", id!], { signal })).out;
  return { side: mode === "120000" ? { kind: "link", text: bytes.toString("utf8") } : sideOf(file, bytes, id!), mode: mode! };
}
async function working(repo: Repo, file: string, signal?: AbortSignal): Promise<Loaded> {
  const at = path.join(repo.root, file);
  try {
    const found = await lstat(at);
    if (found.isSymbolicLink()) return { side: { kind: "link", text: await readlink(at) }, mode: null };
    if (found.isDirectory()) { const head = await git(at, ["rev-parse", "-q", "--verify", "HEAD"], { signal }); return { side: { kind: "submodule", commit: head.code === 0 ? head.out.toString("utf8").trim() : null }, mode: null }; }
    if (imageType(file)) return { side: { kind: "image", size: found.size, type: imageType(file)!, blob: null }, mode: null };
    return { side: found.size > GIT_MAX_TEXT ? { kind: "large", size: found.size } : sideOf(file, await readFile(at), null), mode: null };
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { side: { kind: "none" }, mode: null }; throw error; }
}
const load = (repo: Repo, revision: string, file: string, signal?: AbortSignal) => (revision === EMPTY ? Promise.resolve<Loaded>({ side: { kind: "none" }, mode: null }) : revision === WORK ? working(repo, file, signal) : committed(repo, revision, file, signal));

/** 저장할 때 내용을 바꾸는 설정(필터·인코딩·$Id$)이 걸린 파일은 줄만 골라 커밋하면 다른 내용이 들어간다. */
async function filtered(repo: Repo, file: string, signal?: AbortSignal) {
  const parts = (await gitText(repo.root, ["check-attr", "-z", "filter", "working-tree-encoding", "ident", "--", file], { signal })).split("\0");
  for (let i = 2; i < parts.length; i += 3) if (parts[i] !== "unspecified" && parts[i] !== "unset") return true;
  return false;
}

export async function readContent(repo: Repo, { file, oldFile, before, after }: { file: string; oldFile?: string; before: string; after: string }, signal?: AbortSignal): Promise<GitContent & { mode: string | null }> {
  const stamp = after === WORK ? await stampOf(repo, file) : "";
  const [a, b] = await Promise.all([load(repo, before, oldFile ?? file, signal), load(repo, after, file, signal)]), left = a.side, right = b.side;
  const whole: GitWhole | null = left.kind === "none" ? "new" : right.kind === "none" ? "deleted" : left.kind !== "text" || right.kind !== "text" ? "binary"
    : left.encoding !== "utf-8" || right.encoding !== "utf-8" ? "encoding" : left.eol === "mixed" ? "eol" : after !== WORK || stateOf(repo) ? "state" : await filtered(repo, file, signal) ? "filter" : null;
  const digest = left.kind === "text" && right.kind === "text" ? Bun.hash(`${left.text}\0${right.text}`).toString(36) : "";
  return { file, ...(oldFile ? { oldFile } : {}), before: left, after: right, stamp, digest, whole, mode: a.mode };
}
