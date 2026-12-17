import { readFileSync } from "node:fs";
import path from "node:path";
import {
  hiddenNoteIds, MATERIAL_KIND_LABELS, MATERIAL_KINDS, mergeMaterials, openMaterials, patchMaterials,
  type ChatAttachment, type CompiledBlueprint, type MaterialKind, type MaterialRef, type MaterialRule, type MaterialRulePatch, type NoteItem,
} from "@relay/core";
import type { Config } from "../../config";
import { RelayError } from "../../errors";
import { readNotes } from "../../notes/source";
import { localDirectory, writeJson } from "../../storage/profile";
import { NATIVE_BOT_ID } from "./store";
import { turnBotId } from "./turn";

/**
 * 봇에게 보일 자료의 문지기. 주인이 제외한 폴더와 자료는 봇의 차례에서 부른 `relay`의 어느 명령에도 나오지 않고, 고치기·지우기를 끈 봇은 있는 자료를 바꾸지 못한다.
 *
 * - 정함은 이 PC의 `<저장소>/local/materials.json`에 있다(봇은 이 PC에서 돈다). 봇은 이 정함을 바꾸지 못한다(`relay bot`은 차례 안에서 거절된다).
 * - 명령마다 따로 판정하지 않는다. 자료를 읽고 쓰는 공용 함수(memoIndex·withNotes·withIndex·withTasks·withEvents·loadBlueprints …)가 여기를 거친다.
 * - 막는 것은 `relay`를 거친 길이다. 전체 액세스 봇이 저장소 파일이나 이 PC의 API를 직접 여는 것까지는 막지 못한다.
 */

type Policy = { version: 1; all: MaterialRule; bots: Record<string, MaterialRule> };
const fileOf = (dataDirectory: string) => path.join(localDirectory(dataDirectory), "materials.json");

const ruleOf = (value: unknown): MaterialRule => {
  const rule = value as Partial<MaterialRule> | undefined;
  if (!rule || !Array.isArray(rule.excluded) || typeof rule.edit !== "boolean" || typeof rule.remove !== "boolean") throw new Error("rule");
  return { excluded: rule.excluded.filter((item): item is MaterialRef => Boolean(item) && (MATERIAL_KINDS as readonly string[]).includes(item.kind) && typeof item.id === "string"), edit: rule.edit, remove: rule.remove };
};

/** 정함을 읽는다. 파일이 없으면 모두 열려 있다. 읽지 못하면 열어 두지 않고 거절한다(감춘 자료가 새지 않게). */
function readPolicy(dataDirectory: string): Policy {
  let text: string;
  try { text = readFileSync(fileOf(dataDirectory), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, all: openMaterials(), bots: {} };
    throw new RelayError("INVALID_CONFIG", "자료 접근 설정을 읽지 못했습니다.", 5, 500);
  }
  try {
    const raw = JSON.parse(text) as Partial<Policy>;
    return { version: 1, all: ruleOf(raw.all), bots: Object.fromEntries(Object.entries(raw.bots ?? {}).map(([id, rule]) => [id, ruleOf(rule)])) };
  } catch { throw new RelayError("INVALID_CONFIG", "자료 접근 설정(local/materials.json)이 잘못됐습니다. Bots의 자료 탭에서 다시 정해 주세요.", 5, 500); }
}

export const allMaterials = (dataDirectory: string): MaterialRule => readPolicy(dataDirectory).all;
export const botMaterials = (dataDirectory: string, botId: string): MaterialRule => readPolicy(dataDirectory).bots[botId] ?? openMaterials();

/** botId가 없으면 모든 봇의 정함을 바꾼다. */
export function setMaterials(dataDirectory: string, botId: string | null, patch: MaterialRulePatch): MaterialRule {
  const policy = readPolicy(dataDirectory), next = patchMaterials(botId ? policy.bots[botId] ?? openMaterials() : policy.all, patch);
  if (botId) policy.bots[botId] = next; else policy.all = next;
  writeJson(fileOf(dataDirectory), policy);
  return next;
}

export function forgetMaterials(dataDirectory: string, botId: string): void {
  const policy = readPolicy(dataDirectory);
  if (!policy.bots[botId]) return;
  delete policy.bots[botId];
  writeJson(fileOf(dataDirectory), policy);
}

const refuse = (message: string): never => { throw new RelayError("FORBIDDEN", message, 2, 403); };
type Named = { id: string };

export class MaterialGuard {
  private readonly ids = new Map<MaterialKind, Set<string>>();
  private readonly notes: () => Promise<readonly NoteItem[]>;
  private hiddenNotes: Promise<Set<string>> | null = null;

  constructor(readonly rule: MaterialRule, notes: () => Promise<readonly NoteItem[]>) {
    this.notes = notes;
    for (const kind of MATERIAL_KINDS) this.ids.set(kind, new Set(rule.excluded.filter((item) => item.kind === kind).map((item) => item.id)));
  }

  /** 제외한 자료가 있는지. 없으면 거를 것도 없다. */
  get hides() { return this.rule.excluded.length > 0; }
  /** 제외한 메모와 폴더(그 아래 포함). items를 이미 읽었으면 준다. */
  noteIds(items?: readonly NoteItem[]): Promise<Set<string>> {
    const plain = !this.ids.get("folder")!.size;
    if (items) return Promise.resolve(hiddenNoteIds(items, this.rule.excluded));
    return this.hiddenNotes ??= plain ? Promise.resolve(hiddenNoteIds([], this.rule.excluded)) : this.notes().then((list) => hiddenNoteIds(list, this.rule.excluded));
  }
  hidden(kind: "task" | "event" | "blueprint", id: string) { return this.ids.get(kind)!.has(id); }
  async sees(ref: { kind: string; id: string }): Promise<boolean> {
    if (ref.kind === "note" || ref.kind === "folder") return !(await this.noteIds()).has(ref.id);
    return ref.kind === "task" || ref.kind === "event" || ref.kind === "blueprint" ? !this.hidden(ref.kind, ref.id) : true;
  }
  async noteItems(items: readonly NoteItem[]): Promise<NoteItem[]> {
    if (!this.hides) return [...items];
    const hidden = await this.noteIds(items);
    return items.filter((item) => !hidden.has(item.id));
  }
  only<T extends Named>(kind: "task" | "event" | "blueprint", items: readonly T[]): T[] { const hidden = this.ids.get(kind)!; return hidden.size ? items.filter((item) => !hidden.has(item.id)) : [...items]; }

  mayEdit(what: string) { if (!this.rule.edit) refuse(`주인이 이 봇의 자료 고치기를 꺼 두었습니다: ${what}. 바꿀 것을 답에 적어 사용자에게 알려 주세요.`); }
  mayRemove(what: string) { if (!this.rule.remove) refuse(`주인이 이 봇의 자료 지우기를 꺼 두었습니다: ${what}. 지울 것을 답에 적어 사용자에게 알려 주세요.`); }

  /** 저장 묶음을 본다: 제외한 자료는 건드리지 못하고, 있는 자료를 바꾸거나 지우려면 그 권한이 있어야 한다. before는 저장소에 있는 전부다. */
  batch<T extends Named>(kind: MaterialKind, before: readonly T[], batch: { upserts: readonly T[]; deletes: readonly string[] }, hidden: ReadonlySet<string> = this.ids.get(kind) ?? new Set()) {
    const known = new Set(before.map((item) => item.id)), label = MATERIAL_KIND_LABELS[kind];
    for (const item of batch.upserts) {
      if (hidden.has(item.id)) refuse(`이 봇이 다룰 수 없는 ${label}입니다.`);
      if (known.has(item.id)) this.mayEdit(label);
    }
    for (const id of batch.deletes) {
      if (hidden.has(id)) refuse(`이 봇이 다룰 수 없는 ${label}입니다.`);
      if (known.has(id)) this.mayRemove(label);
    }
  }

  /** 메모 저장 묶음. 제외한 폴더 안에 넣거나, 제외한 폴더와 같은 자리에 같은 이름의 폴더를 만드는 것도 막는다. */
  async noteBatch(before: readonly NoteItem[], batch: { upserts: readonly NoteItem[]; deletes: readonly string[] }) {
    const hidden = this.hides ? await this.noteIds(before) : new Set<string>();
    this.batch("note", before, batch, hidden);
    const gone = new Set(batch.deletes), name = (value: string) => value.trim().toLocaleLowerCase("ko");
    for (const item of batch.upserts) {
      if (item.parentId && hidden.has(item.parentId)) refuse("이 봇이 쓸 수 없는 폴더입니다.");
      if (item.kind !== "folder") continue;
      const taken = before.some((other) => other.kind === "folder" && hidden.has(other.id) && !gone.has(other.id) && (other.parentId ?? null) === (item.parentId ?? null) && name(other.name) === name(item.name));
      if (taken) refuse(`이 자리에는 「${item.name}」 폴더를 만들 수 없습니다. 다른 이름을 쓰거나 사용자에게 알려 주세요.`);
    }
    // 폴더를 지우면 안의 항목이 함께 사라진다. 제외한 자료가 든 폴더는 지우지 못한다.
    if (hidden.size) for (const id of gone) if (before.some((item) => item.parentId === id && hidden.has(item.id) && !gone.has(item.id))) refuse("이 봇이 볼 수 없는 자료가 든 폴더라 지울 수 없습니다. 사용자에게 알려 주세요.");
  }
}

export const guardOf = (config: Config, botId: string): MaterialGuard => {
  const policy = readPolicy(config.dataDirectory);
  return new MaterialGuard(mergeMaterials(policy.all, policy.bots[botId] ?? openMaterials()), async () => (await readNotes(config)).items);
};

/** 봇의 차례 안에서 부른 `relay`면 그 봇의 문지기, 사람이 부른 명령이면 null. 봇 ID가 낯설면 모든 봇의 정함을 쓴다. */
export function turnGuard(config: Config, env: Record<string, string | undefined> = process.env): MaterialGuard | null {
  const botId = turnBotId(env);
  return botId ? guardOf(config, NATIVE_BOT_ID.test(botId) ? botId : "") : null;
}

/** 사용자가 말에 붙인 자료에서, 이 봇에게서 제외한 것을 뺀다. note는 봇에게 보일 한 줄이다(무엇이 빠졌는지는 이름 없이 수만 알린다). */
export async function visibleAttachments(guard: MaterialGuard, attachments: readonly ChatAttachment[]): Promise<{ attachments: ChatAttachment[]; note: string }> {
  if (!guard.hides) return { attachments: [...attachments], note: "" };
  const kept: ChatAttachment[] = [];
  for (const item of attachments) if (!item.id || await guard.sees({ kind: item.kind, id: item.id })) kept.push(item);
  const gone = attachments.length - kept.length;
  return { attachments: kept, note: gone ? `\n\n(주인이 당신에게서 제외한 자료 ${gone}개는 붙이지 않았습니다. 필요하면 사용자에게 알려 주세요.)` : "" };
}

/** 전달하려는 블루프린트에 이 봇에게서 제외한 자료가 들어 있으면 까닭을, 아니면 null을 돌려준다. */
export async function deliveryIssue(guard: MaterialGuard, request: { blueprintId: string; compiled: Pick<CompiledBlueprint, "manifest"> }): Promise<string | null> {
  if (!guard.hides) return null;
  if (guard.hidden("blueprint", request.blueprintId)) return "이 봇에게서 제외한 블루프린트라 전달하지 않았습니다. Bots의 자료 탭에서 풀거나 다른 봇에게 전달해 주세요.";
  // 전달 기록은 다른 봇도 읽으므로 제외한 메모의 제목은 적지 않는다.
  const hidden = await guard.noteIds(), count = request.compiled.manifest.notes.filter((note) => hidden.has(note.id)).length;
  return count ? `이 봇에게서 제외한 메모 ${count}개가 들어 있어 전달하지 않았습니다. Bots의 자료 탭에서 풀거나 설계도에서 빼 주세요.` : null;
}
