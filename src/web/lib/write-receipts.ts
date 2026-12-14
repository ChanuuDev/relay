/** 미전송함이 비어도 거절·응답 유실을 놓치지 않도록 데스크톱 인계용 원본을 별도로 남긴다. */
const routes = {
  notes: "/api/v1/notes",
  tasks: "/api/v1/tasks",
  events: "/api/v1/events",
  blueprints: "/api/v1/blueprints",
  calculator: "/api/v1/calculator/history",
};
type Kind = keyof typeof routes;
type State = "sending" | "accepted" | "rejected" | "retry" | "unknown";
type Row = { id: string; [key: string]: unknown };
type Batch = { upserts: Row[]; deletes: string[] };
type Calculation = { action: "clear" } | { action: "add"; item: Row } | { action: "delete"; id: string };
export type Receipt = {
  key: string;
  kind: Kind;
  at: number;
  state: State;
  status?: number;
  body: string;
  writer: string;
  sequence: number;
};
const prefix = "relay-write-pending-v1:";
export const receiptChanged = "relay:write-receipts";
const timers = new Map<Kind, ReturnType<typeof setTimeout>>();
const failed = new Map<Kind, Receipt>();
let writer = "",
  sequence = 0;
const announce = () => window.dispatchEvent(new Event(receiptChanged));

export function receipts(): Receipt[] {
  return Object.keys(localStorage)
    .filter((key) => key.startsWith(prefix))
    .map((key) => {
      const item = JSON.parse(localStorage.getItem(key) ?? "null") as Receipt;
      if (!item || item.key !== key || !Object.hasOwn(routes, item.kind) || typeof item.body !== "string")
        throw Error("receipt");
      return item;
    })
    .sort((a, b) => a.at - b.at || a.sequence - b.sequence);
}

function persist(record: Receipt) {
  localStorage.setItem(record.key, JSON.stringify(record));
  announce();
}

// 기존 대기열이 처리할 요청을 재전송하지 않는다. 서버에 실제로 남은 값만 읽는다.
function same(expected: unknown, actual: unknown): boolean {
  if (expected === actual) return true;
  if (!expected || !actual || typeof expected !== "object" || typeof actual !== "object") return false;
  if (Array.isArray(expected))
    return Array.isArray(actual) && expected.length === actual.length && expected.every((v, i) => same(v, actual[i]));
  return (
    !Array.isArray(actual) &&
    Object.entries(expected).every(
      ([k, v]) => Object.hasOwn(actual, k) && same(v, (actual as Record<string, unknown>)[k]),
    )
  );
}

function matches(changes: Receipt[], rows: Row[]) {
  const expected = new Map<string, Row | null>();
  let cleared = false;
  for (const entry of changes) {
    if (entry.kind === "calculator") {
      const action = JSON.parse(entry.body) as Calculation;
      if (action.action === "clear") {
        expected.clear();
        cleared = true;
      } else if (action.action === "delete") expected.set(action.id, null);
      else if (action.action === "add") expected.set(action.item.id, action.item);
      else return false;
    } else {
      const batch = JSON.parse(entry.body) as Batch;
      for (const row of batch.upserts) expected.set(row.id, row);
      for (const id of batch.deletes) expected.set(id, null);
    }
  }
  const actual = new Map(rows.map((row) => [row.id, row]));
  if (cleared && rows.some((row) => !expected.has(row.id))) return false;
  return (
    (cleared || expected.size > 0) &&
    [...expected].every(([id, row]) => (row === null ? !actual.has(id) : same(row, actual.get(id))))
  );
}

export async function verifyReceipts(kind: Kind, manual = false) {
  const records = receipts().filter(
    (r) =>
      r.kind === kind && (r.state === "accepted" || (manual && (r.state !== "sending" || Date.now() - r.at >= 60_000))),
  );
  if (!records.length) return;
  const response = await fetch(routes[kind], { cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw Error("read");
  const { items } = (await response.json()) as { items: Row[] };
  if (!Array.isArray(items) || items.some((row) => typeof row?.id !== "string")) throw Error("invalid");
  // 같은 창의 연속 성공만 순서대로 합친다. 실패는 뒤의 쓰기로 확인 처리하지 않는다.
  const groups = new Map<string, Receipt[]>();
  for (const record of records) {
    const id = record.state === "accepted" ? record.writer : record.key;
    const group = groups.get(id) ?? [];
    group.push(record);
    groups.set(id, group);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => a.sequence - b.sequence);
    if (!matches(group, items)) continue;
    for (const record of group) {
      if (localStorage.getItem(record.key) === JSON.stringify(record)) localStorage.removeItem(record.key);
    }
  }
  announce();
}

export function dismissReceipt(record: Receipt) {
  // 확인 화면을 연 뒤 다른 창이 갱신한 요청은 삭제하지 않는다.
  if (localStorage.getItem(record.key) !== JSON.stringify(record)) return;
  if (record.state === "sending" && Date.now() - record.at < 60_000) return;
  localStorage.removeItem(record.key);
  announce();
}

export async function trackedWrite(url: string, options: RequestInit): Promise<Response> {
  const kind = (Object.keys(routes) as Kind[]).find((k) => routes[k] === url);
  if (
    !kind ||
    typeof options.body !== "string" ||
    typeof window === "undefined" ||
    !("relayPreview" in window || /\bElectron\//.test(navigator.userAgent))
  )
    return fetch(url, options);
  writer ||= crypto.randomUUID();
  const last = failed.get(kind);
  failed.delete(kind);
  const key =
    last && last.body === options.body && localStorage.getItem(last.key) === JSON.stringify(last)
      ? last.key
      : prefix + crypto.randomUUID();
  const record: Receipt = {
    key,
    kind,
    at: Date.now(),
    writer,
    sequence: ++sequence,
    body: options.body,
    state: "sending",
  };
  // 안전 사본을 만들지 못했으면 일반 대기열에서 제거되기 전에 실패로 돌려보낸다.
  persist(record);
  let response: Response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    const lost: Receipt = { ...record, state: "unknown" };
    persist(lost);
    failed.set(kind, lost);
    throw error;
  }
  const status = response.status;
  const permanent = status >= 400 && status < 500 && (kind === "calculator" || (status !== 408 && status !== 429));
  const state: State = response.ok ? "accepted" : permanent ? "rejected" : "retry";
  const result = { ...record, state, status };
  // 응답 후 저장 공간이 부족해도 이미 성공한 요청을 다시 보내지 않는다.
  try {
    persist(result);
  } catch {
    return response;
  }
  if (state === "retry") failed.set(kind, result);
  if (response.ok && !options.keepalive) {
    clearTimeout(timers.get(kind));
    timers.set(
      kind,
      setTimeout(() => void verifyReceipts(kind).catch(() => {}), 1200),
    );
  }
  return response;
}
