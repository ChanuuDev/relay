import { useMemo } from "react";
import { blueprintLabel, MATERIAL_KIND_LABELS, type MaterialAccessResponse, type MaterialRef, type MaterialRulePatch } from "@relay/core";
import { openBlueprint, useBlueprints } from "./blueprint";
import { openEvent } from "./calendar-view";
import { request } from "./native-bots";
import { labelOf, openNote, pathOf, useNotes } from "./notes";
import { eventLabel, openTask, taskLabel, usePlanner } from "./planner";

/* 봇이 볼 수 있는 Relay 자료의 정함. 봇이 도는 PC에 있고(`/api/v1/bots/native/access`·`/api/v1/bots/native/<봇>/access`), 목록은 더하고 빼는 것만 보낸다. */

const API = "/api/v1/bots/native";

/** 「모든 봇」의 정함과 이 봇의 정함을 함께 읽는다. */
export const readMaterials = (botId: string) => request<MaterialAccessResponse>(`${API}/${botId}/access`, undefined, true);
/** botId가 null이면 모든 봇의 정함을 바꾼다. 그때의 답에는 봇 하나의 것이 없다. */
export const saveMaterials = (botId: string | null, patch: MaterialRulePatch) => request<MaterialAccessResponse>(botId ? `${API}/${botId}/access` : `${API}/access`, patch);

/** 제외한 자료 하나를 화면에 보일 이름과 자리. 지워진 자료면 title이 null이다. */
export type MaterialName = { title: string | null; meta: string; open: (() => void) | null };

/** 자료의 이름을 화면이 이미 들고 있는 것에서 찾는다. */
export function useMaterialNames(): (ref: MaterialRef) => MaterialName {
  const notes = useNotes((state) => state.items), tasks = usePlanner((state) => state.tasks), events = usePlanner((state) => state.events), blueprints = useBlueprints((state) => state.blueprints);
  return useMemo(() => (ref) => {
    const kind = MATERIAL_KIND_LABELS[ref.kind], gone: MaterialName = { title: null, meta: kind, open: null };
    const meta = (...parts: (string | null | undefined)[]) => [kind, ...parts.map((part) => part?.trim())].filter(Boolean).join(" · ");
    if (ref.kind === "note" || ref.kind === "folder") {
      const item = notes[ref.id];
      if (!item) return gone;
      return { title: labelOf(item), meta: meta(pathOf(notes, item.parentId).map((folder) => folder.name).join(" / "), ref.kind === "folder" ? "아래의 메모 모두" : null), open: () => openNote(item.id) };
    }
    if (ref.kind === "task") { const item = tasks[ref.id]; return item ? { title: taskLabel(item), meta: meta(item.project), open: () => void openTask(item.id) } : gone; }
    if (ref.kind === "event") { const item = events[ref.id]; return item ? { title: eventLabel(item), meta: meta(item.start.slice(0, 10)), open: () => void openEvent(item.id) } : gone; }
    const item = blueprints[ref.id];
    return item ? { title: blueprintLabel(item), meta: meta(item.project), open: () => void openBlueprint(item.id) } : gone;
  }, [notes, tasks, events, blueprints]);
}
