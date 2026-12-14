import { afterEach, beforeEach, expect, test } from "bun:test";
import { receipts, trackedWrite, verifyReceipts, dismissReceipt } from "../src/web/lib/write-receipts";

const original = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
const draft = (id: string, text: string) => ({ upserts: [{ id, text }], deletes: [] });
let status: number;
let items: unknown[];
function post(kind: string, body: unknown) {
  return trackedWrite("/api/v1/" + kind, { method: "POST", body: JSON.stringify(body), keepalive: true });
}
beforeEach(() => {
  const store = Object.create(null);
  Object.defineProperties(store, {
    getItem: { value: (k: string) => store[k] ?? null },
    setItem: {
      value: (k: string, v: string) => {
        store[k] = v;
      },
    },
    removeItem: {
      value: (k: string) => {
        delete store[k];
      },
    },
  });
  status = 200;
  items = [];
  Object.assign(globalThis, {
    localStorage: store,
    window: Object.assign(new EventTarget(), { relayPreview: {} }),
    fetch: async (_url: string, options: RequestInit) => {
      if (options.method !== "POST") return Response.json({ items });
      if (status === 0) throw Error("lost");
      return Response.json({ revision: 1 }, { status });
    },
  });
});
afterEach(() => {
  Object.assign(globalThis, original);
});

test("500 retries reuse one copy and stale reads cannot clear a newer generation", async () => {
  const note = draft("n", "current");
  status = 500;
  await post("notes", note);
  await post("notes", note);
  expect(receipts().map((item) => item.state)).toEqual(["retry"]);
  status = 200;
  items = note.upserts;
  const stale = verifyReceipts("notes", true);
  await post("notes", note);
  await stale;
  expect(receipts().map((item) => item.state)).toEqual(["accepted"]);
  await verifyReceipts("notes");
  expect(receipts()).toHaveLength(0);
});

test("same ID in tasks and events: an accepted task does not retire the refused event", async () => {
  await post("tasks", draft("a", "task"));
  status = 400;
  await post("events", draft("a", "event"));
  items = [{ id: "a", text: "task" }];
  await verifyReceipts("tasks");
  await verifyReceipts("events", true);
  expect(receipts().map((r) => [r.kind, r.state, r.status])).toEqual([["events", "rejected", 400]]);
  expect(JSON.parse(receipts()[0]!.body)).toEqual(draft("a", "event"));
});

test("lost response followed by an edit retains the original generation and rejects stale review", async () => {
  status = 0;
  await expect(post("blueprints", draft("b", "old"))).rejects.toThrow("lost");
  const lost = receipts()[0]!;
  status = 200;
  await post("blueprints", draft("b", "new"));
  items = [{ id: "b", text: "new" }];
  await verifyReceipts("blueprints", true);
  expect(receipts()).toEqual([lost]);
  status = 429;
  await post("notes", draft("n", "same"));
  const retry = receipts().find((r) => r.kind === "notes")!;
  status = 401;
  await post("notes", draft("n", "same"));
  dismissReceipt(retry);
  expect(receipts().find((r) => r.kind === "notes")?.state).toBe("rejected");
});

test("calculator clear is ordered, 408 and 429 remain separate rejections", async () => {
  const api = "calculator/history";
  await post(api, { action: "add", item: { id: "one" } });
  await post(api, { action: "clear" });
  await post(api, { action: "add", item: { id: "two" } });
  for (status of [408, 429]) await post(api, { action: "delete", id: "two" });
  items = [{ id: "one" }, { id: "two" }];
  await verifyReceipts("calculator");
  expect(receipts()).toHaveLength(5);
  items = [{ id: "two" }];
  await verifyReceipts("calculator");
  expect(receipts().map((r) => [r.status, r.state])).toEqual([
    [408, "rejected"],
    [429, "rejected"],
  ]);
});
