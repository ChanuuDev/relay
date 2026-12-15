import { Injectable, type OnModuleDestroy } from "@nestjs/common";

/**
 * 기다리는 요청을 깨운다. PC의 「할 일 있나」(long-poll)와, 멈추기·허락처럼 PC의 답을 기다리는 화면 요청이 쓴다.
 * 이 프로세스 안의 알림일 뿐이라 놓칠 수 있다. 기다리는 쪽은 늘 저장소를 다시 읽어 확인하고, 알림이 없어도 잠시 뒤 한 번 더 읽는다.
 */
@Injectable()
export class ChatSignals implements OnModuleDestroy {
  private readonly waiting = new Map<string, Set<() => void>>();
  private closed = false;

  static device = (userId: string, deviceId: string) => `device/${userId}/${deviceId}`;
  static thread = (userId: string, threadId: string) => `thread/${userId}/${threadId}`;
  /** 그 사용자의 채팅이나 PC에 무슨 일이든 있으면 깨어난다(작업 상태 알림을 받아 가는 Windows 앱이 기다린다). */
  static user = (userId: string) => `user/${userId}`;

  notify(...keys: string[]) {
    const users = new Set<string>();
    for (const key of keys) {
      for (const wake of this.waiting.get(key) ?? []) wake();
      const owner = /^(?:thread|device)\/([^/]+)\//.exec(key)?.[1];
      if (owner) users.add(ChatSignals.user(owner));
    }
    for (const key of users) for (const wake of this.waiting.get(key) ?? []) wake();
  }

  /** key의 알림이나 시간이 지나기를 기다린다. 서버를 닫는 중이면 바로 돌아온다. */
  wait(key: string, ms: number): Promise<void> {
    if (this.closed || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const set = this.waiting.get(key) ?? new Set();
      const done = () => { clearTimeout(timer); set.delete(done); if (!set.size && this.waiting.get(key) === set) this.waiting.delete(key); resolve(); };
      const timer = setTimeout(done, ms);
      set.add(done);
      this.waiting.set(key, set);
    });
  }

  /** check가 값을 줄 때까지 되풀이한다. limitMs 안에 없으면 null이다. */
  async until<T>(key: string, limitMs: number, check: () => Promise<T | null>): Promise<T | null> {
    const end = Date.now() + limitMs;
    for (;;) {
      const wake = this.wait(key, Math.min(1_000, Math.max(0, end - Date.now())));
      const found = await check();
      if (found !== null || Date.now() >= end || this.closed) return found;
      await wake;
    }
  }

  get closing() { return this.closed; }

  onModuleDestroy() {
    this.closed = true;
    for (const set of this.waiting.values()) for (const wake of [...set]) wake();
  }
}
