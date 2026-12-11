/* 서버로 아직 보내지 못한 변경을 브라우저(localStorage)에 남겨 두는 상자. 메모·일정 관리·블루프린트·계산기가 저마다 열쇠 하나를 쓴다.
   같은 앱을 여러 창(바탕화면과 별도 창)에서 열면 그 열쇠를 함께 쓴다. 그래서 창마다 제가 넣은 항목만 넣고 뺀다.
   통째로 쓰거나 지우면, 서버가 꺼진 사이 다른 창이 남기고 닫힌 변경까지 사라진다. */

/** 저장하는 꼴. 항목 하나는 열쇠와 값이다(지운 항목의 값은 null로 둔다). */
export interface PendingFormat<V> {
  parse: (stored: unknown) => Iterable<readonly [string, V]>;
  format: (entries: Map<string, V>) => unknown;
}

export function pendingBox<V>(key: string, shape: PendingFormat<V>) {
  /** 이 창이 마지막으로 남긴 항목(JSON). 다른 창이 그 뒤에 고쳐 쓴 항목은 건드리지 않으려고 값까지 기억한다. */
  let mine = new Map<string, string>();
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(`pending:${key}`) : null;

  function read(): Map<string, V> {
    try { return new Map(shape.parse(JSON.parse(localStorage.getItem(key) ?? "null"))); }
    catch { return new Map(); }
  }

  return {
    /** 남아 있는 변경을 모두 꺼내 이 창이 맡는다(시작할 때). 저장소에서 지우지는 않는다. */
    take(): Map<string, V> {
      const all = read();
      mine = new Map([...all].map(([id, value]) => [id, JSON.stringify(value)]));
      return all;
    },
    /** 이 창의 보내지 못한 변경을 지금 것으로 맞춘다. 보낸 항목은 빼고, 새로 고친 항목은 넣는다. */
    write(entries: Map<string, V>) {
      const now = new Map([...entries].map(([id, value]) => [id, JSON.stringify(value)]));
      try {
        const all = read();
        let changed = false;
        for (const [id, json] of mine) {
          if (now.has(id) || !all.has(id) || JSON.stringify(all.get(id)) !== json) continue;
          all.delete(id);
          changed = true;
        }
        for (const [id, value] of entries) {
          if (mine.get(id) === now.get(id)) continue;
          // 지웠다 다시 넣어, 나중에 고친 항목이 뒤에 오게 한다.
          all.delete(id);
          all.set(id, value);
          changed = true;
        }
        mine = now;
        if (!changed) return;
        if (all.size) localStorage.setItem(key, JSON.stringify(shape.format(all)));
        else localStorage.removeItem(key);
      } catch { /* 브라우저에 남기지 못해도 서버로는 보낸다. */ }
    },
    /** 보내지 못한 변경을 남긴 채 이 창이 닫힌다고 알린다. 떠 있는 다른 창이 이어받아 보낸다. */
    leave() { try { channel?.postMessage("left"); } catch { /* 이어받을 창이 없으면 다음에 열 때 보낸다. */ } },
    /** 다른 창이 변경을 남기고 닫혔을 때 그 변경을 받는다. */
    onLeft(listener: (entries: Map<string, V>) => void) {
      channel?.addEventListener("message", () => {
        const left = new Map([...read()].filter(([id, value]) => mine.get(id) !== JSON.stringify(value)));
        if (left.size) listener(left);
      });
    },
  };
}
