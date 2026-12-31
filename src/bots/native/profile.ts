import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RelayError } from "../../errors";

// 봇의 작업 폴더·기억과 분리한다. 저장소마다 봇 ID 하나에 파일도 하나만 둔다.
const folder = (root: string) => path.join(root, ".profiles");
const file = (root: string, id: string) => path.join(folder(root), id + ".webp");
const invalid = () => new RelayError("INVALID_ARGUMENT", "이미지를 읽을 수 없어요. 다른 파일을 선택해 주세요.");

/** 브라우저가 정사각형으로 자른 PNG 한 장만 받는다. 메타데이터와 원본은 보관하지 않는다. size를 주면 한 변을 그 크기까지 줄인다. */
export async function decodeProfile(data: unknown, size?: number) {
  if (data === null) return null;
  if (typeof data !== "string" || data.length > 2 * 1024 * 1024 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) throw invalid();
  try {
    const bytes = Buffer.from(data, "base64");
    if (bytes.toString("base64") !== data) throw invalid();
    const image = new Bun.Image(bytes, { maxPixels: 512 * 512 });
    const info = await image.metadata();
    if (info.format !== "png" || info.width !== info.height) throw invalid();
    for (let i = 8; i + 12 <= bytes.length; i += 12 + bytes.readUInt32BE(i)) {
      if (bytes.toString("ascii", i + 4, i + 8) === "acTL") throw invalid();
    }
    if (size && info.width > size) image.resize(size, size);
    return await image.webp({ quality: 92 }).bytes();
  } catch { throw invalid(); }
}

/** 매번 새 파일로 교체하므로 목록에는 파일 자체를 열지 않고 버전만 붙인다. */
export function profileVersion(root: string, id: string) {
  try {
    const stat = lstatSync(file(root, id), { bigint: true, throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 2 * 1024 * 1024) return null;
    return createHash("sha256").update([stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.size].join(":")).digest("hex");
  } catch { return null; }
}

export function readProfile(root: string, id: string) {
  const version = profileVersion(root, id);
  if (!version) throw new RelayError("NOT_FOUND", "프로필을 찾을 수 없습니다.", 3, 404);
  return { version, data: readFileSync(file(root, id)).toString("base64") };
}

export function removeProfile(root: string, id: string) {
  rmSync(file(root, id), { force: true });
}

/** 디코딩을 마친 뒤 버전 대조부터 교체까지 양보하지 않는다. */
export function saveProfile<T>(root: string, id: string, base: unknown, image: Uint8Array | null, update: () => T): T {
  if (base !== profileVersion(root, id)) throw new RelayError("CONFLICT", "다른 곳에서 프로필을 변경했어요. 최신 프로필을 확인해 주세요.", 2, 409);
  if (!image) {
    const result = update();
    removeProfile(root, id);
    return result;
  }
  mkdirSync(folder(root), { recursive: true, mode: 0o700 });
  const tmp = path.join(folder(root), randomUUID() + ".tmp");
  try {
    writeFileSync(tmp, image, { flag: "wx", mode: 0o600 });
    const result = update();
    renameSync(tmp, file(root, id));
    return result;
  } finally { rmSync(tmp, { force: true }); }
}
