import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { NotifyOccurrenceInput } from "@relay/core";
import { isTransient, type ChatLink } from "../chat/chat-link";

/*
 * 접수하기도 전에 이 PC에서 실패로 정해진 예약 회차를 저장소에 알린다. 저장소에 닿지 못하면 파일에 두었다가 다시 보낸다.
 * 회차 키(예약 ID + 원래 예정 시각)가 같으면 저장소가 한 번만 남기므로 여러 번 보내도 알림은 한 건이다.
 */

const KEEP = 200;
const RETRY_MS = 60_000;

export class NoticeOutbox {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sending: Promise<void> | null = null;

  constructor(private readonly file: string, private readonly link: Pick<ChatLink, "call">) {}

  private read(): NotifyOccurrenceInput[] {
    try { const found = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : []; return Array.isArray(found) ? found : []; } catch { return []; }
  }

  private write(items: NotifyOccurrenceInput[]) {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(items.slice(-KEEP)), "utf8");
      renameSync(temp, this.file);
    } catch { /* 적지 못하면 이번 한 번만 보내 본다. */ }
  }

  /** 실패한 회차를 남기고 곧바로 보내 본다. */
  add(item: NotifyOccurrenceInput): Promise<void> {
    const items = this.read();
    if (!items.some((known) => known.scheduleId === item.scheduleId && known.plannedAt === item.plannedAt)) this.write([...items, item]);
    return this.flush();
  }

  /** 남은 것을 보낸다. 닿지 못한 것만 두고 나중에 다시 한다. */
  flush(): Promise<void> {
    this.sending ??= (async () => {
      const left: NotifyOccurrenceInput[] = [];
      for (const item of this.read()) {
        try { await this.link.call("/api/v1/notifications/occurrences", item); } catch (error) { if (isTransient(error)) left.push(item); }
      }
      this.write(left);
      if (this.timer) clearTimeout(this.timer);
      this.timer = left.length ? setTimeout(() => void this.flush(), RETRY_MS) : null;
      (this.timer as { unref?: () => void } | null)?.unref?.();
    })().finally(() => { this.sending = null; });
    return this.sending;
  }

  stop() { if (this.timer) clearTimeout(this.timer); this.timer = null; }
}
