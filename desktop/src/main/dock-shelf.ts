import { shell } from "electron";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DockLeaf, DockPin } from "../shared/types";
import { dropPin, findPin, groupedApps, groupsOf, orderPins, placeApp, placePin, readPins, renamePin, samePath, ungroup } from "./dock-items";
import type { FileIcons } from "./icons";
import { log } from "./log";

/** 독바에 올려 둔 것: 바로 가기(파일·프로그램·웹 링크), PC 폴더, 그리고 앱과 바로 가기를 담는 폴더. */
export interface ShelfHost {
  /** 목록을 적는 파일 */
  file: string;
  /** 바로 가기 파일(.lnk·.url)의 사본을 두는 폴더. 바탕화면의 원본을 지워도 독바에 남는다. */
  links: string;
  icons: FileIcons;
  /** 목록이나 아이콘이 바뀌었을 때 */
  changed(): void;
  /** 사용자에게 한마디 알린다. */
  say(text: string): void;
}

/** 화면에 보내는 것. 파일의 경로는 보내지 않는다. */
export type ShownLeaf = { id: string; kind: "app"; app: string } | { id: string; kind: "file" | "folder"; name: string; icon?: string };
export type ShownPin = ShownLeaf | { id: string; kind: "group"; name: string; items: ShownLeaf[] };

const SHORTCUT = /\.(lnk|url)$/i;
/** 바로 가기와 프로그램은 확장자를 뺀 이름으로 부른다. */
const titleOf = (file: string) => (/\.(lnk|url|exe|appref-ms)$/i.test(file) ? path.basename(file, path.extname(file)) : path.basename(file)) || file;
const isFolder = (file: string) => { try { return statSync(file).isDirectory(); } catch { return false; } };

export class DockShelf {
  pins: DockPin[];
  /** 항목마다 받은 아이콘(base64) */
  private readonly icons = new Map<string, string>();
  private readonly asked = new Set<string>();
  private telling: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: ShelfHost) {
    let saved: unknown;
    try { saved = (JSON.parse(readFileSync(host.file, "utf8")) as { pins?: unknown }).pins; } catch { /* 처음이거나 깨졌으면 빈 채로 시작한다. */ }
    this.pins = readPins(saved);
  }

  groups() { return groupsOf(this.pins); }
  apps() { return groupedApps(this.pins); }
  find(id: unknown) { return typeof id === "string" ? findPin(this.pins, id) : null; }

  /** 화면에 보낼 목록. 아직 받지 않은 아이콘은 받아 온 뒤에 다시 알린다. */
  shown(): ShownPin[] {
    const show = (leaf: DockLeaf): ShownLeaf => {
      if (leaf.kind === "app") return { id: leaf.id, kind: "app", app: leaf.app };
      const icon = this.icons.get(leaf.id);
      if (!icon) void this.fetchIcon(leaf);
      return { id: leaf.id, kind: leaf.kind, name: leaf.name, ...(icon ? { icon } : {}) };
    };
    return this.pins.map((pin) => (pin.kind === "group" ? { id: pin.id, kind: "group", name: pin.name, items: pin.items.map(show) } : show(pin)));
  }

  /** 파일·폴더·웹 주소를 올린다. */
  add({ paths = [], links = [], into, index }: { paths?: readonly string[]; links?: readonly string[]; into?: string | null; index?: number | null }) {
    let pins = this.pins, at = index ?? null;
    const put = (leaf: DockLeaf) => { pins = placePin(pins, leaf, { into, index: at }); if (at !== null) at++; };
    for (const file of paths.slice(0, 30)) {
      try {
        const leaf = this.leafOf(file);
        put(samePath(pins, leaf.path, into) ?? leaf);
      } catch (error) { log("warn", `독바에 올리지 못했습니다: ${(error as Error).message}`); this.host.say(`「${path.basename(file)}」을(를) 독바에 올리지 못했습니다.`); }
    }
    for (const link of links.slice(0, 10)) {
      try {
        const url = new URL(link);
        if (url.protocol !== "https:" && url.protocol !== "http:") continue;
        const id = randomUUID(), file = path.join(this.host.links, `${id}.url`);
        mkdirSync(this.host.links, { recursive: true });
        writeFileSync(file, `[InternetShortcut]\r\nURL=${url.href}\r\n`);
        put({ id, kind: "file", name: url.hostname.replace(/^www\./, ""), path: file });
      } catch { /* 주소가 아니다. */ }
    }
    this.save(pins);
  }

  putApp(app: string, into: string) { this.save(placeApp(this.pins, app, randomUUID(), into)); }
  put(id: string, into: string | null, index?: number) { const pin = this.find(id); if (pin) this.save(placePin(this.pins, pin, { into, index })); }
  order(ids: unknown) { if (Array.isArray(ids)) this.save(orderPins(this.pins, ids)); }
  rename(id: string, name: unknown) { this.save(renamePin(this.pins, id, name)); }
  ungroup(id: string) { this.save(ungroup(this.pins, id)); }
  remove(id: string) { this.save(dropPin(this.pins, id)); }
  /** 빈 폴더를 만들고 그 ID를 돌려준다. */
  newGroup(): string {
    const id = randomUUID(), names = new Set(this.groups().map(({ name }) => name));
    let name = "새 폴더";
    for (let turn = 2; names.has(name); turn++) name = `새 폴더 ${turn}`;
    this.save(placePin(this.pins, { id, kind: "group", name, items: [] }));
    return id;
  }

  /** 파일이나 폴더를 Windows의 기본 방법으로 연다. */
  async open(file: string, name = titleOf(file)) {
    const error = await shell.openPath(file);
    if (error) { log("warn", `열지 못했습니다: ${error}`); this.host.say(`「${name}」을(를) 열지 못했습니다. 옮기거나 지웠는지 확인하세요.`); }
  }

  private leafOf(file: string): Exclude<DockLeaf, { kind: "app" }> {
    const id = randomUUID();
    if (/\.lnk$/i.test(file)) {
      // 폴더를 가리키는 바로 가기는 그 폴더로 여긴다. 독바에서 바로 펼쳐 볼 수 있다.
      try { const { target } = shell.readShortcutLink(file); if (target && isFolder(target)) return { id, kind: "folder", name: titleOf(file), path: target }; } catch { /* 앱 목록에서 끌어온 바로 가기 등 */ }
    }
    const kind = statSync(file).isDirectory() ? "folder" : "file";
    if (kind === "folder" || !SHORTCUT.test(file)) return { id, kind, name: titleOf(file), path: file };
    const copy = path.join(this.host.links, `${id}${path.extname(file).toLowerCase()}`);
    mkdirSync(this.host.links, { recursive: true });
    copyFileSync(file, copy);
    return { id, kind, name: titleOf(file), path: copy };
  }

  private save(pins: DockPin[]) {
    const paths = (list: readonly DockPin[]) => list.flatMap((pin) => (pin.kind === "group" ? pin.items : [pin])).flatMap((leaf) => (leaf.kind === "app" ? [] : [leaf.path]));
    const kept = new Set(paths(pins));
    // 여기서 만든 사본은 독바에서 뺄 때 함께 지운다.
    for (const file of paths(this.pins)) if (!kept.has(file) && path.dirname(file) === path.normalize(this.host.links)) rmSync(file, { force: true });
    this.pins = pins;
    const { file } = this.host;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, pins }, null, 2));
      renameSync(`${file}.tmp`, file);
    } catch (error) { log("warn", `독바 목록 저장 실패: ${(error as Error).message}`); }
    this.host.changed();
  }

  private async fetchIcon(leaf: Exclude<DockLeaf, { kind: "app" }>) {
    if (this.asked.has(leaf.id)) return;
    this.asked.add(leaf.id);
    const png = await this.host.icons.get(leaf.path, { keep: true }).catch(() => null);
    if (!png || !this.find(leaf.id)) return;
    this.icons.set(leaf.id, png.toString("base64"));
    this.telling ??= setTimeout(() => { this.telling = null; this.host.changed(); }, 60);
  }
}
