import { beforeEach, expect, test } from "bun:test";
import { pendingBox } from "../src/web/lib/pending-box";

type Value = { text: string } | null;
const KEY = "relay-test-pending";
const stored = new Map<string, string>();
const read = () => JSON.parse(stored.get(KEY) ?? "null") as Record<string, Value> | null;
const open = () => pendingBox<Value>(KEY, {
  parse: (value) => Object.entries((value ?? {}) as Record<string, Value>),
  format: (entries) => Object.fromEntries(entries),
});
const entries = (value: Record<string, Value>) => new Map(Object.entries(value));

beforeEach(() => {
  stored.clear();
  globalThis.localStorage = {
    getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key),
  } as unknown as Storage;
});

test("a window that has nothing to send leaves the changes of a closed window alone", () => {
  const first = open(), second = open();
  first.take(); second.take();
  first.write(entries({ a: { text: "first" } }));
  second.write(new Map());
  expect(read()).toEqual({ a: { text: "first" } });
  second.write(entries({ b: null }));
  second.write(new Map());
  expect(read()).toEqual({ a: { text: "first" } });
  expect([...open().take()]).toEqual([["a", { text: "first" }]]);
});

test("a window takes out what it sent and the key goes away when nothing is left", () => {
  const box = open();
  box.take();
  box.write(entries({ a: { text: "1" }, b: { text: "2" } }));
  box.write(entries({ b: { text: "2" } }));
  expect(read()).toEqual({ b: { text: "2" } });
  box.write(new Map());
  expect(stored.has(KEY)).toBe(false);
});

test("the last edit of an item wins and sending an older one does not remove it", () => {
  const first = open(), second = open();
  first.take(); second.take();
  first.write(entries({ a: { text: "first" } }));
  second.write(entries({ a: { text: "second" } }));
  // 먼저 고친 창은 다시 남겨도 나중 것을 덮지 않고, 제 것을 보낸 뒤에도 나중 것을 지우지 않는다.
  first.write(entries({ a: { text: "first" }, c: { text: "new" } }));
  expect(read()).toEqual({ a: { text: "second" }, c: { text: "new" } });
  first.write(new Map());
  expect(read()).toEqual({ a: { text: "second" } });
});

test("what a window took over at the start is its own to remove", () => {
  stored.set(KEY, JSON.stringify({ a: { text: "kept" } }));
  const box = open();
  expect([...box.take().keys()]).toEqual(["a"]);
  box.write(new Map());
  expect(stored.has(KEY)).toBe(false);
});

test("a broken value is treated as empty", () => {
  stored.set(KEY, "{");
  const box = open();
  expect(box.take().size).toBe(0);
  box.write(entries({ a: null }));
  expect(read()).toEqual({ a: null });
});

test("an open window receives what a closing window could not send", async () => {
  const first = open(), second = open();
  first.take(); second.take();
  const received: Array<[string, Value]> = [];
  const arrived = new Promise<void>((resolve) => second.onLeft((left) => { received.push(...left); resolve(); }));
  second.write(entries({ mine: { text: "second" } }));
  first.write(entries({ a: { text: "first" } }));
  first.leave();
  await arrived;
  expect(received).toEqual([["a", { text: "first" }]]);
});
