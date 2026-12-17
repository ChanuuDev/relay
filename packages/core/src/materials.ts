import { invalid } from "./errors.js";
import type { NoteItem } from "./notes.js";

/**
 * 봇이 볼 수 있는 Relay 자료(메모·Task·일정·블루프린트)와, 있는 자료를 고치고 지울 권한.
 *
 * - 기본은 전체 접근이다. 주인이 폴더나 자료 하나를 제외하면 봇에게는 없는 것과 같다. 폴더를 제외하면 그 아래도 모두 제외된다.
 * - 볼 수 있는 범위와 바꾸는 권한은 따로다. 고치기를 꺼도 새 자료는 만들 수 있고, 지우기는 고치기와 따로 끈다.
 * - 「모든 봇」의 정함은 봇마다의 정함과 겹쳐 적용된다. 어느 한쪽에서 제외하거나 끈 것은 그 봇에게 제외되고 꺼진다.
 */

export const MATERIAL_KINDS = ["folder", "note", "task", "event", "blueprint"] as const;
export type MaterialKind = (typeof MATERIAL_KINDS)[number];
export const MATERIAL_KIND_LABELS: Record<MaterialKind, string> = { folder: "메모 폴더", note: "메모", task: "Task", event: "일정", blueprint: "블루프린트" };
export type MaterialRef = { kind: MaterialKind; id: string };
/** edit: 있는 자료를 고친다(Task의 상태와 기록 포함). remove: 있는 자료를 지운다. */
export type MaterialRule = { excluded: MaterialRef[]; edit: boolean; remove: boolean };
/** 준 것만 바꾼다. 목록은 더하고 빼는 것만 보내, 다른 창에서 고친 것을 덮어쓰지 않는다. */
export type MaterialRulePatch = { add?: MaterialRef[]; drop?: MaterialRef[]; edit?: boolean; remove?: boolean };
/** 모든 봇에 함께 적용하는 정함. bot은 봇 하나를 물었을 때 그 봇의 것이다. */
export type MaterialAccessResponse = { schemaVersion: 1; all: MaterialRule; bot?: MaterialRule };

export const MAX_MATERIAL_EXCLUDED = 500;
export const openMaterials = (): MaterialRule => ({ excluded: [], edit: true, remove: true });
export const isOpenMaterials = (rule: MaterialRule) => rule.edit && rule.remove && !rule.excluded.length;

const same = (a: MaterialRef, b: MaterialRef) => a.kind === b.kind && a.id === b.id;
export const hasMaterial = (list: readonly MaterialRef[], ref: MaterialRef) => list.some((item) => same(item, ref));

export function parseMaterialRef(value: unknown, field: string): MaterialRef {
  const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : invalid(`${field}: 객체여야 합니다.`);
  for (const key of Object.keys(body)) if (key !== "kind" && key !== "id") invalid(`${field}: 허용하지 않는 항목입니다: ${key}`);
  if (!(MATERIAL_KINDS as readonly unknown[]).includes(body.kind)) invalid(`${field}.kind: ${MATERIAL_KINDS.join(", ")} 가운데 하나여야 합니다.`);
  if (typeof body.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(body.id)) invalid(`${field}.id: 자료 ID 형식이 아닙니다.`);
  return { kind: body.kind as MaterialKind, id: body.id as string };
}

function refs(value: unknown, field: string): MaterialRef[] {
  if (!Array.isArray(value)) return invalid(`${field}: 배열이어야 합니다.`);
  if (value.length > MAX_MATERIAL_EXCLUDED) invalid(`${field}: ${MAX_MATERIAL_EXCLUDED}개까지 보낼 수 있습니다.`);
  return value.map((item, index) => parseMaterialRef(item, `${field}[${index}]`));
}

export function parseMaterialRulePatch(value: unknown): MaterialRulePatch {
  const body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : invalid("요청 본문이 객체여야 합니다.");
  for (const key of Object.keys(body)) if (!["add", "drop", "edit", "remove"].includes(key)) invalid(`body: 허용하지 않는 항목입니다: ${key}`);
  for (const key of ["edit", "remove"] as const) if (body[key] !== undefined && typeof body[key] !== "boolean") invalid(`${key}: true나 false여야 합니다.`);
  const patch: MaterialRulePatch = {
    ...(body.add === undefined ? {} : { add: refs(body.add, "add") }), ...(body.drop === undefined ? {} : { drop: refs(body.drop, "drop") }),
    ...(body.edit === undefined ? {} : { edit: body.edit as boolean }), ...(body.remove === undefined ? {} : { remove: body.remove as boolean }),
  };
  if (!Object.keys(patch).length) invalid("바꿀 것을 하나 이상 보내 주세요(add·drop·edit·remove).");
  return patch;
}

export function patchMaterials(rule: MaterialRule, patch: MaterialRulePatch): MaterialRule {
  const kept = rule.excluded.filter((item) => !hasMaterial(patch.drop ?? [], item));
  const excluded = [...kept];
  for (const item of patch.add ?? []) if (!hasMaterial(excluded, item)) excluded.push(item);
  if (excluded.length > MAX_MATERIAL_EXCLUDED) invalid(`제외한 자료는 ${MAX_MATERIAL_EXCLUDED}개까지 둘 수 있습니다. 폴더를 제외하면 그 아래를 한 번에 제외합니다.`);
  return { excluded, edit: patch.edit ?? rule.edit, remove: patch.remove ?? rule.remove };
}

/** 「모든 봇」과 봇 하나의 정함을 겹친다. */
export function mergeMaterials(all: MaterialRule, bot: MaterialRule): MaterialRule {
  return { excluded: [...all.excluded, ...bot.excluded.filter((item) => !hasMaterial(all.excluded, item))], edit: all.edit && bot.edit, remove: all.remove && bot.remove };
}

/** 제외한 폴더와 그 아래의 항목, 제외한 메모의 ID. */
export function hiddenNoteIds(items: readonly Pick<NoteItem, "id" | "parentId">[], excluded: readonly MaterialRef[]): Set<string> {
  const hidden = new Set(excluded.filter((item) => item.kind === "note" || item.kind === "folder").map((item) => item.id));
  const folders = new Set(excluded.filter((item) => item.kind === "folder").map((item) => item.id));
  if (!folders.size) return hidden;
  const parents = new Map(items.map((item) => [item.id, item.parentId]));
  for (const item of items) {
    const seen = new Set<string>();
    for (let id = item.parentId; id && !seen.has(id); id = parents.get(id) ?? null) {
      if (folders.has(id)) { hidden.add(item.id); break; }
      seen.add(id);
    }
  }
  return hidden;
}
