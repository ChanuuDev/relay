import { lstat, readFile, readlink } from "node:fs/promises";
import path from "node:path";
import { GIT_MAX_TEXT, RelayError, type GitContent, type GitEncoding, type GitEol, type GitSide, type GitWhole } from "@relay/core";
import { git, gitFail, gitText, LITERAL } from "./git";
import { stateOf, type Repo } from "./repo";
import { stampOf } from "./status";

/* 비교할 두 판의 내용. 판은 커밋 해시, WORK(작업 파일), EMPTY(아무것도 없음) 가운데 하나다. */
export const WORK = "work", EMPTY = "empty";
/** 하위 모듈을 가리키는 항목의 모드 */
export const SUBMODULE = "160000";

const IMAGES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon" };
export const IMAGE_TYPES: ReadonlySet<string> = new Set(Object.values(IMAGES));
export const imageType = (file: string): string | null => IMAGES[file.split(".").pop()!.toLowerCase()] ?? null;
const read = (encoding: string, bytes: Uint8Array) => { try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { return null; } };
export function eolOf(text: string): GitEol {
  const all = text.split("\n").length - 1, crlf = text.split("\r\n").length - 1;
  return all === 0 ? "none" : crlf === 0 ? "lf" : crlf === all ? "crlf" : "mixed";
}
/** 글이면 줄바꿈까지 그대로 읽은 글과 인코딩. 이진이면 null. 옛 한글 파일(CP949)은 TextDecoder의 euc-kr이 읽는다. */
export function readText(bytes: Uint8Array): { text: string; encoding: GitEncoding } | null {
  const [a, b, c] = bytes, made = (text: string | null, encoding: GitEncoding) => (text === null ? null : { text, encoding });
  if (a === 0xff && b === 0xfe) return made(read("utf-16le", bytes), "utf-16le");
  if (a === 0xfe && b === 0xff) return made(read("utf-16be", bytes), "utf-16be");
  if (bytes.subarray(0, 8_000).includes(0)) return null;
  if (a === 0xef && b === 0xbb && c === 0xbf) return made(read("utf-8", bytes), "utf-8-bom");
  return made(read("utf-8", bytes), "utf-8") ?? made(read("euc-kr", bytes), "euc-kr");
}
/** 글이면 줄바꿈을 LF로 맞춘 글과 원래 인코딩·줄바꿈. 이진이면 null. */
export function decodeText(bytes: Uint8Array): { text: string; eol: GitEol; encoding: GitEncoding } | null {
  const found = readText(bytes);
  return found && { text: found.text.replaceAll("\r\n", "\n"), eol: eolOf(found.text), encoding: found.encoding };
}
let korean: Map<string, number> | undefined;
/** CP949로 쓰는 표. TextEncoder는 UTF-8만 쓰므로 TextDecoder가 읽는 두 바이트를 모두 읽어 거꾸로 적어 둔다. */
function koreanBytes(): Map<string, number> {
  if (korean) return korean;
  const codes: number[] = [];
  for (let lead = 0x81; lead <= 0xfe; lead++) for (let trail = 0x41; trail <= 0xfe; trail++) codes.push((lead << 8) | trail);
  const rows = new TextDecoder("euc-kr").decode(Uint8Array.from(codes.flatMap((code) => [code >> 8, code & 0xff, 0x0a]))).split("\n");
  return korean = new Map(codes.flatMap((code, at) => (rows[at]!.length === 1 && rows[at] !== "\ufffd" ? [[rows[at]!, code] as const] : [])));
}
/** 글을 그 인코딩으로 적는다. 줄바꿈은 글에 든 그대로다. 그 인코딩에 없는 글자가 있으면 그 글자를 돌려준다. */
export function encodeText(text: string, encoding: GitEncoding): { bytes: Uint8Array } | { lost: string } {
  if (encoding === "utf-8") return { bytes: Buffer.from(text) };
  if (encoding === "utf-8-bom") return { bytes: Buffer.from(`\ufeff${text}`) };
  if (encoding !== "euc-kr") { const bytes = Buffer.from(`\ufeff${text}`, "utf16le"); return { bytes: encoding === "utf-16be" ? bytes.swap16() : bytes }; }
  const out: number[] = [], table = koreanBytes();
  for (const letter of text) {
    if (letter < "\x80") { out.push(letter.charCodeAt(0)); continue; }
    const code = table.get(letter);
    if (code === undefined) return { lost: letter };
    out.push(code >> 8, code & 0xff);
  }
  return { bytes: Uint8Array.from(out) };
}
function sideOf(file: string, bytes: Uint8Array, blob: string | null): GitSide {
  const type = imageType(file);
  if (type) return { kind: "image", size: bytes.length, type, blob };
  const found = decodeText(bytes);
  if (!found) return { kind: "binary", size: bytes.length };
  // Git LFS가 저장소에 두는 쪽지. 실제 파일은 다른 곳에 있다. 규격이 1KB보다 작게 정했다.
  const lfs = bytes.length < 1024 && /^version https:\/\/git-lfs\.github\.com\/spec\/v1\n[^]*?^size (\d+)$/m.exec(found.text);
  return lfs ? { kind: "lfs", size: Number(lfs[1]) } : { kind: "text", ...found };
}

type Loaded = { side: GitSide; mode: string | null };
async function committed(repo: Repo, revision: string, file: string, signal?: AbortSignal): Promise<Loaded> {
  const row = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t/.exec(await gitText(repo.root, ["ls-tree", "-z", "-l", "--full-tree", revision, "--", file], { env: LITERAL, signal }));
  if (!row) return { side: { kind: "none" }, mode: null };
  return { side: await storedSide(repo, file, { mode: row[1]!, id: row[3]!, size: Number(row[4]) }, signal), mode: row[1]! };
}
/** 저장소에 든 내용 하나. env는 저장소 밖에 따로 둔 객체를 함께 읽을 때 준다(turns.ts). */
export async function storedSide(repo: Repo, file: string, { mode, id, size }: { mode: string; id: string; size: number }, signal?: AbortSignal, env?: Record<string, string>): Promise<GitSide> {
  if (mode === SUBMODULE) return { kind: "submodule", commit: id };
  if (imageType(file)) return { kind: "image", size, type: imageType(file)!, blob: id };
  if (size > GIT_MAX_TEXT) return { kind: "large", size };
  const bytes = (await git(repo.root, ["cat-file", "blob", id], { signal, ...(env ? { env } : {}) })).out;
  return mode === "120000" ? { kind: "link", text: bytes.toString("utf8") } : sideOf(file, bytes, id);
}
/** 작업 폴더에 있는 파일 */
export async function workingSide(repo: Repo, file: string, signal?: AbortSignal): Promise<GitSide> {
  const at = path.join(repo.root, file);
  try {
    const found = await lstat(at);
    if (found.isSymbolicLink()) return { kind: "link", text: await readlink(at) };
    if (found.isDirectory()) { const head = await git(at, ["rev-parse", "-q", "--verify", "HEAD"], { signal }); return { kind: "submodule", commit: head.code === 0 ? head.out.toString("utf8").trim() : null }; }
    if (imageType(file)) return { kind: "image", size: found.size, type: imageType(file)!, blob: null };
    return found.size > GIT_MAX_TEXT ? { kind: "large", size: found.size } : sideOf(file, await readFile(at), null);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return { kind: "none" };
    throw code === "EBUSY" ? gitFail("GIT_LOCKED", { files: [file] }) : code === "EACCES" || code === "EPERM" ? new RelayError("ACCESS_DENIED", "이 파일을 읽을 권한이 없습니다.", 2, 403) : error;
  }
}
async function load(repo: Repo, revision: string, file: string, signal?: AbortSignal): Promise<Loaded> {
  return revision === EMPTY ? { side: { kind: "none" }, mode: null } : revision === WORK ? { side: await workingSide(repo, file, signal), mode: null } : committed(repo, revision, file, signal);
}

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
