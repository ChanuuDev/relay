import { beforeEach, expect, test } from "bun:test";
import { intentBox, LETTER_TTL, mailboxKey, type LetterChannel, type LetterStorage } from "../src/web/lib/intent-box";

// 창들이 함께 쓰는 저장소와 방송. 방송은 보낸 창에는 들리지 않는다.
const stored = new Map<string, string>();
const storage: LetterStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) };
const ears = new Set<LetterChannel>();
let clock = 0, ids = 0;
const mail = (app: string) => (JSON.parse(stored.get(mailboxKey(app)) ?? "[]") as Array<{ what: unknown }>).map((letter) => letter.what);

/** 앱 창 하나(바탕화면이면 null). listen을 불러야 받기 시작한다. */
function open(me: string | null, { keeps = true, speaks = true } = {}) {
  const channel: LetterChannel = {
    onmessage: null,
    postMessage(message) { for (const ear of ears) if (ear !== channel) ear.onmessage?.({ data: structuredClone(message) }); },
  };
  ears.add(channel);
  const box = intentBox({ me, storage: keeps ? storage : null, channel: speaks ? channel : null, now: () => clock, newId: () => `letter-${++ids}` });
  const got: unknown[] = [], heard: unknown[] = [];
  return { ...box, channel, got, heard, listen: () => box.listen((what, everyone) => (everyone ? heard : got).push(what)) };
}

beforeEach(() => { stored.clear(); ears.clear(); clock = 1_000_000; ids = 0; });

test("a window that opens later takes the letters left for it, in order and only once", () => {
  const tasks = open("tasks");
  tasks.listen();
  tasks.send("notes", { id: "first" });
  tasks.send("notes", { id: "second" });
  expect(mail("notes")).toEqual([{ id: "first" }, { id: "second" }]);

  const notes = open("notes");
  notes.listen();
  expect(notes.got).toEqual([{ id: "first" }, { id: "second" }]);
  expect(mail("notes")).toEqual([]);
  const again = open("notes");
  again.listen();
  expect(again.got).toEqual([]);
});

test("an open window acts at once and nothing is left in its mailbox", () => {
  const tasks = open("tasks"), notes = open("notes"), files = open("files"), desktop = open(null);
  for (const window of [tasks, notes, files, desktop]) window.listen();
  tasks.send("notes", { id: "memo" });
  expect(notes.got).toEqual([{ id: "memo" }]);
  expect(stored.size).toBe(0);
  // 다른 앱과 바탕화면은 남의 쪽지를 보지 않는다.
  expect([tasks.got, files.got, desktop.got]).toEqual([[], [], []]);
});

test("a window that both reads its mailbox and hears the broadcast acts once", () => {
  const tasks = open("tasks");
  let letter: unknown;
  ears.add({ onmessage: (event) => { letter = event.data; }, postMessage() {} });
  tasks.send("notes", { id: "memo" });
  const notes = open("notes");
  notes.listen();
  notes.channel.onmessage!({ data: letter });
  expect(notes.got).toEqual([{ id: "memo" }]);
});

test("a letter older than thirty seconds is thrown away", () => {
  const tasks = open("tasks");
  tasks.send("notes", { id: "old" });
  clock += LETTER_TTL;
  tasks.send("notes", { id: "new" });
  clock += 1;
  const notes = open("notes");
  notes.listen();
  expect(notes.got).toEqual([{ id: "new" }]);
  notes.channel.onmessage!({ data: { id: "late", at: clock - LETTER_TTL - 1, to: "notes", what: { id: "late" } } });
  expect(notes.got).toEqual([{ id: "new" }]);
});

test("a window that could not be opened leaves no letter behind", () => {
  const tasks = open("tasks");
  const failed = tasks.send("notes", { id: "memo" });
  tasks.cancel("notes", failed);
  const notes = open("notes");
  notes.listen();
  expect(notes.got).toEqual([]);
});

test("a late failure cancels only its own letter", () => {
  const tasks = open("tasks");
  const failed = tasks.send("notes", "first");
  tasks.send("notes", "second");
  tasks.cancel("notes", failed);
  expect(mail("notes")).toEqual(["second"]);
});

test("a shout reaches every other open window and is not kept", () => {
  const files = open("files"), viewer = open("viewer"), desktop = open(null);
  for (const window of [files, viewer, desktop]) window.listen();
  files.shout({ kind: "forget" });
  expect([files.heard, viewer.heard, desktop.heard]).toEqual([[], [{ kind: "forget" }], [{ kind: "forget" }]]);
  expect(viewer.got).toEqual([]);
  expect(stored.size).toBe(0);
});

test("broken mailboxes and strange messages are ignored", () => {
  for (const value of ["{", "null", "{}", JSON.stringify([null, 1, { id: 1 }, { id: "a", at: clock, to: "notes" }, { id: "b", at: clock, to: "files", what: 1 }])]) {
    stored.set(mailboxKey("notes"), value);
    const notes = open("notes");
    notes.listen();
    for (const data of [null, "hello", { to: "notes" }, { id: "c", at: "now", to: "notes", what: 1 }]) notes.channel.onmessage!({ data });
    expect(notes.got).toEqual([]);
    expect(stored.has(mailboxKey("notes"))).toBe(false);
  }
});

test("a mailbox keeps the latest twenty letters", () => {
  const tasks = open("tasks");
  for (let index = 1; index <= 25; index++) tasks.send("notes", index);
  expect(mail("notes")).toEqual(Array.from({ length: 20 }, (_, index) => index + 6));
});

test("storage or broadcast alone is enough for what it can reach", () => {
  // 저장 공간이 막힌 브라우저에서는 떠 있는 창에만 닿는다.
  const notes = open("notes");
  notes.listen();
  open("tasks", { keeps: false }).send("notes", { id: "heard" });
  expect(notes.got).toEqual([{ id: "heard" }]);
  // 방송을 모르는 브라우저에서는 이제 뜨는 창에만 닿는다.
  open("tasks", { speaks: false }).send("files", { path: "C:\\" });
  const files = open("files", { speaks: false });
  files.listen();
  expect(files.got).toEqual([{ path: "C:\\" }]);
});
