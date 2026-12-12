import type { ChatAttachment } from "@relay/core";
import type { CalendarEvent, Task } from "../../lib/planner";

/* 대화에 붙인 메모·블루프린트를 실제로 첨부하거나 설계로 삼은 태스크와 일정. 이름이 비슷하다는 이유로 잇지 않는다. */
export function linkedPlans(attached: readonly Pick<ChatAttachment, "kind" | "id">[], tasks: Readonly<Record<string, Task>>, events: Readonly<Record<string, CalendarEvent>>) {
  const ids = (kind: ChatAttachment["kind"]) => new Set(attached.flatMap((item) => (item.kind === kind && item.id ? [item.id] : [])));
  const notes = ids("note"), blueprints = ids("blueprint");
  if (!notes.size && !blueprints.size) return { tasks: [], events: [] };
  const found = Object.values(tasks).filter((task) => task.notes.some((id) => notes.has(id)) || (task.design !== null && notes.has(task.design)) || (task.blueprint !== null && blueprints.has(task.blueprint)));
  const taskIds = new Set(found.map((task) => task.id));
  return {
    // 할 일을 먼저, 그 안에서는 최근에 바뀐 것부터.
    tasks: found.sort((a, b) => Number(a.status === "done") - Number(b.status === "done") || b.updatedAt - a.updatedAt),
    events: Object.values(events).filter((event) => event.attachments.some((item) => (item.kind === "note" ? notes.has(item.id) : taskIds.has(item.id)))).sort((a, b) => a.start.localeCompare(b.start)),
  };
}
