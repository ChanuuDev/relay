import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import type { BotMemoryScope, NativeBot, NativeBotMemoryFile } from "@relay/core";
import { RelayError } from "../../errors";
import { historyRoot, versionOf, writeWhole } from "./history";
import { NATIVE_BOT_ID, type BotRunScope } from "./store";

/**
 * 기억이 놓이는 자리. 봇의 기억은 세 갈래다.
 *
 * - 봇 기억: 집 폴더의 `memory/`. 그 봇의 어느 채팅에서나 본다(주인이 기억을 끈 채팅 제외).
 * - 프로젝트 기억: `<저장소>/bot-memory/projects/<폴더 경로의 해시>/`. 그 폴더를 맡은 봇들이 함께 본다.
 * - 대화방 기억: `<저장소>/bot-memory/rooms/<봇 ID>/<방과 스페이스의 해시>/`. 그 봇이 그 방에서 쌓은 것이다. 방의 스페이스를 바꾸면 다른 자리가 된다.
 *
 * 프로젝트 기억과 대화방 기억은 집 폴더 밖에 두고 `relay self memory`와 Bots 화면으로만 오간다. 봇은 어느 방인지를 스스로 정하지 못하고,
 * Relay가 그 차례를 띄울 때 적어 둔 실행 기록에서 읽는다.
 */

export type MemoryPlace = {
  /** 화면과 API가 자리를 가리키는 값: `bot`, `project:<16자>`, `room:<16자>`. */
  id: string;
  kind: BotMemoryScope["kind"];
  /** 보일 이름. */
  title: string;
  detail: string;
  directory: string;
  /** 변경 이력의 뿌리. */
  root: string;
  /** 처음 적기 전에 자리를 갖춘다. */
  prepare: () => void;
};

type ProjectAbout = { path: string; bots: string[] };
type RoomAbout = { roomId: string; roomName: string; spaceId: string | null; spaceName: string | null };

const INDEX = "MEMORY.md";
const KEY = /^[a-f0-9]{16}$/;
/** 지침과 말머리에 싣는 색인의 길이. 더 긴 색인은 명령으로 읽는다. */
const INDEX_CHARS = 8_000;

const keyOf = (...parts: string[]) => createHash("sha256").update(parts.join("\n"), "utf8").digest("hex").slice(0, 16);
const memoriesOf = (botsDirectory: string) => path.join(path.dirname(botsDirectory), "bot-memory");
const projectsOf = (botsDirectory: string) => path.join(memoriesOf(botsDirectory), "projects");
const roomsOf = (botsDirectory: string, botId: string) => path.join(memoriesOf(botsDirectory), "rooms", botId);
const read = (file: string): string | null => { try { return readFileSync(file, "utf8"); } catch { return null; } };
const aboutOf = <T,>(folder: string): T | null => { try { return JSON.parse(readFileSync(path.join(folder, "about.json"), "utf8")) as T; } catch { return null; } };
const list = (directory: string): string[] => { try { return readdirSync(directory); } catch { return []; } };

/** 같은 폴더를 다르게 적은 경로(끝의 구분자, Windows의 대소문자)를 하나로 본다. */
const folderOf = (folder: string) => { const full = path.resolve(folder); return full === path.parse(full).root ? full : full.replace(/[\\/]+$/, ""); };
const sameForm = (folder: string) => (process.platform === "win32" ? folderOf(folder).toLowerCase() : folderOf(folder));
const within = (folder: string, root: string) => { const inner = sameForm(folder), outer = sameForm(root); return inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep); };

function keep(folder: string, about: ProjectAbout | RoomAbout) {
  const text = JSON.stringify(about, null, 2);
  mkdirSync(path.join(folder, "memory"), { recursive: true });
  if (read(path.join(folder, "about.json")) !== text) writeWhole(path.join(folder, "about.json"), text);
}

/** 프로젝트 폴더의 자리. botId를 주면 적을 때 그 봇이 쓰는 프로젝트로 적어 둔다(Bots 화면이 그 봇의 범위로 보인다). */
export function projectPlace(botsDirectory: string, folder: string, botId?: string): MemoryPlace {
  const full = folderOf(folder), key = keyOf("project", sameForm(full)), home = path.join(projectsOf(botsDirectory), key);
  return {
    id: `project:${key}`, kind: "project", title: path.basename(full) || full, detail: full, directory: path.join(home, "memory"), root: historyRoot(botsDirectory, `project-${key}`),
    prepare: () => { const known = aboutOf<ProjectAbout>(home); keep(home, { path: known?.path ?? full, bots: [...new Set([...(known?.bots ?? []), ...(botId ? [botId] : [])])] }); },
  };
}

const roomKey = (roomId: string, spaceId: string | null) => keyOf("room", roomId, spaceId ?? "");

function roomPlaceOf(botsDirectory: string, botId: string, about: RoomAbout): MemoryPlace {
  if (!NATIVE_BOT_ID.test(botId)) throw new RelayError("INVALID_ARGUMENT", "봇 ID 형식이 아닙니다.");
  const key = roomKey(about.roomId, about.spaceId), home = path.join(roomsOf(botsDirectory, botId), key);
  return {
    id: `room:${key}`, kind: "room", title: about.roomName, detail: about.spaceName ?? "스페이스 미지정", directory: path.join(home, "memory"), root: path.join(historyRoot(botsDirectory, botId), "rooms", key),
    prepare: () => keep(home, about),
  };
}

/** 이 차례가 도는 방의 자리. 방의 차례가 아니면 null이다. */
export function roomPlace(botsDirectory: string, botId: string, scope: Pick<BotRunScope, "room" | "space"> | undefined): MemoryPlace | null {
  if (!scope?.room) return null;
  return roomPlaceOf(botsDirectory, botId, { roomId: scope.room.id, roomName: scope.room.name, spaceId: scope.space?.id ?? null, spaceName: scope.space?.name ?? null });
}

/**
 * 이 차례에서 쓸 수 있는 프로젝트의 자리. 봇에 정해 둔 프로젝트 폴더와 이 차례의 작업 디렉토리만 된다. 그 아래 폴더를 주면 그 프로젝트로 본다.
 * 폴더를 주지 않으면 작업 디렉토리, 없으면 하나뿐인 프로젝트 폴더다. 전체 액세스 봇은 있는 폴더면 어느 것이든 된다.
 */
export function allowedProject(botsDirectory: string, bot: Pick<NativeBot, "id" | "level" | "projectPaths">, workDir: string | null, asked?: string): MemoryPlace {
  const roots = [...(workDir ? [workDir] : []), ...bot.projectPaths];
  const names = roots.length ? ` 이 차례에서 쓸 수 있는 프로젝트: ${[...new Set(roots)].join(", ")}` : "";
  if (asked === undefined) {
    const only = workDir ?? (bot.projectPaths.length === 1 ? bot.projectPaths[0]! : null);
    if (!only) throw new RelayError("INVALID_ARGUMENT", `어느 프로젝트의 기억인지 --project <폴더>로 정해 주세요.${names || " 이 봇에는 정해 둔 프로젝트 폴더가 없습니다."}`);
    return projectPlace(botsDirectory, only, bot.id);
  }
  const root = roots.filter((item) => within(asked, item)).sort((a, b) => folderOf(b).length - folderOf(a).length)[0];
  if (root) return projectPlace(botsDirectory, root, bot.id);
  if (bot.level === "full" && existsSync(asked) && statSync(asked).isDirectory()) return projectPlace(botsDirectory, asked, bot.id);
  throw new RelayError("FORBIDDEN", `이 봇에 허용된 프로젝트가 아닙니다: ${asked}.${names}`, 2, 403);
}

/** 이 봇의 기억이 놓인 자리들(봇 기억은 빼고). 정해 둔 프로젝트 폴더는 적은 것이 없어도 보인다. */
export function placesOf(botsDirectory: string, bot: Pick<NativeBot, "id" | "projectPaths">): MemoryPlace[] {
  const projects = new Map(bot.projectPaths.map((folder) => { const place = projectPlace(botsDirectory, folder, bot.id); return [place.id, place] as const; }));
  for (const key of list(projectsOf(botsDirectory))) {
    const about = KEY.test(key) ? aboutOf<ProjectAbout>(path.join(projectsOf(botsDirectory), key)) : null;
    if (about?.path && about.bots?.includes(bot.id) && !projects.has(`project:${key}`)) projects.set(`project:${key}`, projectPlace(botsDirectory, about.path, bot.id));
  }
  const rooms = list(roomsOf(botsDirectory, bot.id)).flatMap((key) => {
    const about = KEY.test(key) ? aboutOf<RoomAbout>(path.join(roomsOf(botsDirectory, bot.id), key)) : null;
    return about?.roomId && roomKey(about.roomId, about.spaceId ?? null) === key ? [roomPlaceOf(botsDirectory, bot.id, about)] : [];
  });
  return [...[...projects.values()].sort((a, b) => a.title.localeCompare(b.title, "ko")), ...rooms.sort((a, b) => a.title.localeCompare(b.title, "ko") || a.detail.localeCompare(b.detail, "ko"))];
}

/** 자리의 `.md` 파일(한 층). 색인(`MEMORY.md`)을 맨 앞에 둔다. */
export function filesIn(directory: string): NativeBotMemoryFile[] {
  const files: NativeBotMemoryFile[] = [];
  for (const name of list(directory)) {
    if (!name.toLowerCase().endsWith(".md")) continue;
    try {
      const stat = statSync(path.join(directory, name));
      if (stat.isFile()) files.push({ name, size: stat.size, updatedAt: Math.round(stat.mtimeMs), version: versionOf(read(path.join(directory, name)) ?? "") });
    } catch { /* 읽는 사이 지워졌다 */ }
  }
  return files.sort((a, b) => (a.name === INDEX ? -1 : b.name === INDEX ? 1 : a.name.localeCompare(b.name, "ko")));
}

export function scopeOf(place: MemoryPlace): BotMemoryScope {
  const files = filesIn(place.directory);
  return { id: place.id, kind: place.kind, title: place.title, detail: place.detail, files: files.length, updatedAt: files.length ? Math.max(...files.map((file) => file.updatedAt)) : null };
}

/** 봇에게 보일 색인. `MEMORY.md`의 글과, 거기에 적히지 않은 파일의 이름이다. 적은 것이 없으면 빈 글이다. */
export function indexOf(place: MemoryPlace): string {
  const names = list(place.directory).filter((name) => name.toLowerCase().endsWith(".md"));
  const text = (read(path.join(place.directory, INDEX)) ?? "").trim();
  const missed = names.filter((name) => name !== INDEX && !text.includes(name)).sort((a, b) => a.localeCompare(b, "ko"));
  const full = [text, ...(missed.length ? [missed.map((name) => `- ${name}`).join("\n")] : [])].filter(Boolean).join("\n");
  return full.length > INDEX_CHARS ? `${full.slice(0, INDEX_CHARS)}\n…` : full;
}

/** 봇의 지침에 실을 프로젝트 기억의 색인. 적은 것이 있는 프로젝트만 싣는다. */
export function projectIndexes(botsDirectory: string, folders: readonly string[]): { path: string; index: string }[] {
  return folders.flatMap((folder) => { const index = indexOf(projectPlace(botsDirectory, folder)); return index ? [{ path: folder, index }] : []; });
}

/**
 * 새 세션의 말머리에 싣는, 이 차례에만 해당하는 기억. 대화방의 차례면 그 방의 기억을, 봇에 정해 둔 폴더가 아닌 작업 디렉토리에서 돌면 그 프로젝트의 기억을 싣는다.
 * writes는 이 봇이 기억을 적을 수 있는지다.
 */
export function memoryLead(botsDirectory: string, bot: Pick<NativeBot, "id" | "level" | "projectPaths">, scope: BotRunScope, writes: boolean): string {
  if (!scope.memory) return "";
  const parts: string[] = [], room = roomPlace(botsDirectory, bot.id, scope);
  if (room) {
    const index = indexOf(room);
    if (writes || index) parts.push([
      "(Relay가 붙인 안내입니다. 이 대화방에서 쌓은 당신의 기억입니다. 다른 방과 다른 봇에게는 보이지 않습니다.",
      ...(writes ? ["- 이 방에서만 맞는 사실은 `relay self memory write <이름.md> --file <파일> --room`으로 적습니다(있는 파일은 --base <버전>도 줍니다). 어느 채팅에서나 쓸 것은 봇 기억에, 방의 모두가 알아야 할 결정은 `relay room decide`로 남깁니다."] : []),
      `- 목록은 \`relay self memory --room\`, 읽기는 \`relay self memory show <이름.md> --room\`입니다.${index ? " 지금의 색인:" : " 아직 적은 것이 없습니다."})`,
      ...(index ? ["", index] : []),
    ].join("\n"));
  }
  if (scope.workDir && !bot.projectPaths.some((folder) => sameForm(folder) === sameForm(scope.workDir!))) {
    const index = indexOf(projectPlace(botsDirectory, scope.workDir));
    if (index) parts.push([
      "(Relay가 붙인 안내입니다. 이 작업 디렉토리의 프로젝트 기억입니다. 이 프로젝트를 맡은 봇들이 함께 봅니다.",
      "- 읽기는 `relay self memory show <이름.md> --project`입니다. 지금의 색인:)",
      "", index,
    ].join("\n"));
  }
  return parts.join("\n\n");
}

/** 차례를 띄우기 전에, 이 차례에서 쓰는 자리를 Bots 화면에서 보이게 갖춘다. 방의 자리는 빈 채로도 만들어 주인이 앞 기억을 넘길 수 있게 한다. */
export function settlePlaces(botsDirectory: string, bot: Pick<NativeBot, "id">, scope: BotRunScope): void {
  if (!scope.memory) return;
  roomPlace(botsDirectory, bot.id, scope)?.prepare();
  if (!scope.workDir) return;
  const project = projectPlace(botsDirectory, scope.workDir, bot.id);
  if (filesIn(project.directory).length) project.prepare();
}

const changesOf = (place: MemoryPlace) => path.join(path.dirname(place.directory), "changed.json");
const changed = (place: MemoryPlace): string[] => { try { const names: unknown = JSON.parse(readFileSync(changesOf(place), "utf8")); return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : []; } catch { return []; } };

/** 주인이 대화방 기억을 고치거나 넘겼다. 이어 가는 세션은 색인을 다시 받지 않으므로, 다음 차례에 무엇이 바뀌었는지 알리도록 적어 둔다. */
export function noteRoomChange(place: MemoryPlace, name: string): void {
  if (place.kind !== "room") return;
  try { writeWhole(changesOf(place), JSON.stringify([...new Set([...changed(place), name])])); } catch { /* 알리지 못해도 글은 저장됐다 */ }
}

/** 이어 가는 세션에 알릴, 주인이 고친 대화방 기억. 한 번 알린 것은 지운다(새 세션은 말머리에서 색인을 통째로 받는다). */
export function memoryNews(botsDirectory: string, botId: string, scope: BotRunScope): string {
  const room = scope.memory ? roomPlace(botsDirectory, botId, scope) : null, names = room ? changed(room) : [];
  if (!room || !names.length) return "";
  rmSync(changesOf(room), { force: true });
  const here = new Set(filesIn(room.directory).map((file) => file.name)), gone = names.filter((name) => !here.has(name)), kept = names.filter((name) => here.has(name));
  return `(Relay가 붙인 안내입니다. 주인이 이 대화방에서 쌓은 당신의 기억을 고쳤습니다.${kept.length ? ` 바뀐 것: ${kept.join(", ")} (읽기: \`relay self memory show <이름.md> --room\`).` : ""}${gone.length ? ` 지운 것: ${gone.join(", ")}.` : ""})`;
}

/**
 * 방의 이름이나 스페이스가 바뀌었다. 이 방에 기억이 있던 봇은 새 스페이스의 빈 자리를 바로 갖춰, 주인이 다음 차례 전에 앞 기억을 골라 넘길 수 있게 한다.
 */
export function moveRoomPlaces(botsDirectory: string, room: { id: string; name: string; space: { id: string; name: string } | null; bots: readonly { botId: string }[] }): void {
  for (const { botId } of room.bots) {
    if (!NATIVE_BOT_ID.test(botId)) continue;
    const known = list(roomsOf(botsDirectory, botId)).some((key) => KEY.test(key) && aboutOf<RoomAbout>(path.join(roomsOf(botsDirectory, botId), key))?.roomId === room.id);
    if (known) roomPlaceOf(botsDirectory, botId, { roomId: room.id, roomName: room.name, spaceId: room.space?.id ?? null, spaceName: room.space?.name ?? null }).prepare();
  }
}

/** 봇을 집 폴더까지 지울 때 그 봇의 대화방 기억도 지운다. 이력은 봇의 이력과 함께 지워진다. 프로젝트 기억은 다른 봇도 보므로 남긴다. */
export function removeBotPlaces(botsDirectory: string, botId: string): void {
  if (!NATIVE_BOT_ID.test(botId)) return;
  try { rmSync(roomsOf(botsDirectory, botId), { recursive: true, force: true }); } catch { /* 잠긴 파일은 남는다. 해롭지 않다 */ }
}

/** 대화방을 지울 때 봇들이 그 방에서 쌓은 기억과 이력도 지운다. */
export function removeRoomPlaces(botsDirectory: string, roomId: string): void {
  const rooms = path.join(memoriesOf(botsDirectory), "rooms");
  for (const botId of list(rooms)) {
    if (!NATIVE_BOT_ID.test(botId)) continue;
    for (const key of list(path.join(rooms, botId))) {
      if (!KEY.test(key) || aboutOf<RoomAbout>(path.join(rooms, botId, key))?.roomId !== roomId) continue;
      for (const folder of [path.join(rooms, botId, key), path.join(historyRoot(botsDirectory, botId), "rooms", key)]) try { rmSync(folder, { recursive: true, force: true }); } catch { /* 위와 같다 */ }
    }
  }
}
