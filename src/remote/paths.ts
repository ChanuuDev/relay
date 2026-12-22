/** 원격 파일 경로 표기. 로컬 중계(relay.exe 원격 모드)와 브라우저 모드가 함께 쓴다. 브라우저에서도 돌므로 서버 전용 모듈을 가져오지 않는다. */
export const REMOTE_PREFIX = "remote:";
/** 이 화면이 붙은 PC가 아닌 다른 PC의 파일. `peer:<기기 ID>/<그 PC의 절대 경로>`로 적는다. */
export const PEER_PREFIX = "peer:";

/** 원격 서버의 경로(`/문서/a.txt`)를 화면에서 쓰는 표기(`remote:/문서/a.txt`)인지 본다. */
export const remotePath = (value: unknown): value is string => typeof value === "string" && value.startsWith(REMOTE_PREFIX + "/");

export type PeerPath = { device: string; path: string };
/** 다른 PC의 파일이면 그 PC와 그 PC에서의 경로. 아니면 null이다. */
export function peerPath(value: unknown): PeerPath | null {
  const match = typeof value === "string" ? /^peer:([A-Za-z0-9_-]{1,100})\/([^]+)$/.exec(value) : null;
  return match ? { device: match[1]!, path: match[2]! } : null;
}
export const peerRef = (device: string, path: string) => `${PEER_PREFIX}${device}/${path}`;
/** 사람에게 보이고 복사하는 경로. 다른 PC의 파일은 그 PC에서 쓰는 경로로 보인다. */
export const barePath = (value: string) => peerPath(value)?.path ?? value;

const PATH_KEYS = ["path", "parent", "from", "to", "home", "target", "destination", "sources", "paths", "done"];

function walk(value: unknown, change: (path: string) => string, key = ""): unknown {
  if (typeof value === "string" && PATH_KEYS.includes(key)) return change(value);
  if (Array.isArray(value)) return value.map(item => walk(item, change, key));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, change, k)]));
  return value;
}
/** 원격 경로를 로컬 경로와 구분해 뷰어·즐겨찾기·클립보드에도 출처가 남는다. encode는 서버 응답을 화면 표기로, 아니면 화면 표기를 서버 경로로 바꾼다. */
export const paths = (value: unknown, encode: boolean) => walk(value, encode
  ? (path) => path.startsWith("/") ? REMOTE_PREFIX + path : path
  : (path) => remotePath(path) ? path.slice(REMOTE_PREFIX.length) : path);
/** 다른 PC가 답한 경로에 그 PC를 붙인다. */
export const peerPaths = (value: unknown, device: string) => walk(value, (path) => peerRef(device, path));
/** 다른 PC로 보낼 본문. 그 PC에서 쓰는 경로만 남긴다. */
export const barePaths = (value: unknown) => walk(value, barePath);

/** 파일 요청 하나가 가리키는 경로 전부(주소의 path와 본문). */
export function requestPaths(query: string | null, body: unknown): string[] {
  const value = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const many = (item: unknown) => Array.isArray(item) ? item : [];
  return [query, value.path, value.parent, value.destination, ...many(value.paths), ...many(value.sources)].filter((item): item is string => typeof item === "string" && item !== "");
}
/** 요청이 다른 PC 한 대의 파일만 다루면 그 PC, 다른 PC와 무관하면 null, 다른 PC와 그 밖의 곳이 섞였으면 mixed. */
export function peerOf(query: string | null, body: unknown): { device: string } | "mixed" | null {
  const found = [...new Set(requestPaths(query, body).map((path) => peerPath(path)?.device ?? null))];
  return found.length > 1 && found.some((device) => device !== null) ? "mixed" : found[0] ? { device: found[0] } : null;
}
export const PEER_MIXED = "다른 PC의 파일은 그 PC 안에서만 복사하고 옮길 수 있습니다. 내려받은 뒤 옮겨 주세요.";
export const PEER_LINKED = "다른 PC의 파일에는 이 PC의 Windows 연동을 사용할 수 없습니다.";
