import { errorFromBody, parseTask, type CalendarEvent, type EventList, type Task, type TaskList } from "@relay/core";
import type { Config } from "../config";
import { openDatabase } from "../db/database";
import { RemoteClient } from "../remote/client";
import { PlannerStore } from "./planner.store";

type Kept<T> = { revision: number; items: T[] };

/**
 * 저장소의 Task와 일정을 있는 그대로 되풀이해 읽는다(이벤트 예약이 살핀다). 저장 번호가 그대로면 앞서 읽은 것을 준다.
 * 봇에게 보일 것은 부르는 쪽이 bots/native/materials로 거른다.
 */
export class PlannerSource {
  private keptTasks: Kept<Task> | null = null;
  private keptEvents: Kept<CalendarEvent> | null = null;
  constructor(private readonly config: Config) {}

  async tasks(): Promise<Task[]> {
    this.keptTasks = await this.read(this.keptTasks, "/api/v1/tasks", (store) => store.tasks(),
      // 옛 원격 서버는 작업 기록을 모른다. 빠진 필드를 채워 같은 모양으로 읽는다.
      (list: TaskList) => list.items.map((item, index) => parseTask(item, `items[${index}]`, Date.now())));
    return this.keptTasks.items;
  }

  async events(): Promise<CalendarEvent[]> {
    this.keptEvents = await this.read(this.keptEvents, "/api/v1/events", (store) => store.events(), (list: EventList) => list.items);
    return this.keptEvents.items;
  }

  private async read<T, L extends { revision: number; items: T[] }>(kept: Kept<T> | null, route: string, local: (store: PlannerStore) => L, shape: (list: L) => T[]): Promise<Kept<T>> {
    if (this.config.mode === "remote") {
      const response = await new RemoteClient(this.config, 10_000).fetch(route, kept ? { headers: { "If-None-Match": `"${kept.revision}"` } } : {});
      if (response.status === 304 && kept) { await response.body?.cancel(); return kept; }
      if (!response.ok) throw errorFromBody(await response.json().catch(() => null), response.status);
      const list = await response.json() as L;
      return { revision: list.revision, items: shape(list) };
    }
    const db = openDatabase(this.config, true);
    try {
      const store = new PlannerStore(db);
      if (kept && store.revision() === kept.revision) return kept;
      const list = local(store);
      return { revision: list.revision, items: list.items };
    } finally { db.close(); }
  }
}
