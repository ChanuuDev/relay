/* 앱 창(운영체제 창)끼리 건네는 쪽지. 받을 창이 떠 있으면 방송으로 바로 듣고, 아직 없으면 우편함(localStorage)에 남은 것을 뜨면서 꺼낸다.
   같은 브라우저(앱)의 같은 주소에서 연 창끼리만 통한다. */

/** to가 null이면 모든 창에 알리는 말이다(우편함에는 넣지 않는다). */
type Letter = { id: string; at: number; to: string | null; what: unknown };
export interface LetterChannel { postMessage(message: unknown): void; onmessage: ((event: { data: unknown }) => void) | null }
export type LetterStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** 이만큼 지난 쪽지는 버린다. 열다 만 창이 한참 뒤에 떠서 엉뚱한 것을 여는 일을 막는다. */
export const LETTER_TTL = 30_000;
/** 우편함 하나에 쌓아 두는 쪽지 수. */
const MAX_LETTERS = 20;
export const mailboxKey = (app: string) => `relay-intent:${app}`;

const isLetter = (value: unknown): value is Letter => {
  const letter = value as Partial<Letter> | null;
  return Boolean(letter) && typeof letter === "object" && typeof letter!.id === "string" && typeof letter!.at === "number" && (letter!.to === null || typeof letter!.to === "string") && "what" in letter!;
};

/** me는 이 창의 앱(바탕화면이면 null). */
export function intentBox({ me, storage, channel, now = Date.now, newId = () => crypto.randomUUID() }: {
  me: string | null; storage: LetterStorage | null; channel: LetterChannel | null; now?: () => number; newId?: () => string;
}) {
  const seen = new Set<string>();
  const fresh = (letter: Letter) => now() - letter.at <= LETTER_TTL;
  function read(app: string): Letter[] {
    try {
      const list = JSON.parse(storage?.getItem(mailboxKey(app)) ?? "[]") as unknown;
      return Array.isArray(list) ? list.filter(isLetter).filter(fresh) : [];
    } catch { return []; }
  }
  function write(app: string, letters: Letter[]) {
    try {
      if (letters.length) storage?.setItem(mailboxKey(app), JSON.stringify(letters.slice(-MAX_LETTERS)));
      else storage?.removeItem(mailboxKey(app));
    } catch { /* 저장 공간이 없으면 떠 있는 창에만 닿는다. */ }
  }
  const post = (letter: Letter) => { try { channel?.postMessage(letter); } catch { /* 방송하지 못해도 우편함이 있다. */ } };

  return {
    /** app의 창에 시킨다. 떠 있는 창은 바로, 이제 뜨는 창은 뜨면서 한다. */
    send(app: string, what: unknown) {
      const letter: Letter = { id: newId(), at: now(), to: app, what };
      write(app, [...read(app), letter]);
      post(letter);
      return letter.id;
    },
    /** app에 넣어 둔 쪽지를 거둔다(창을 열지 못했을 때). */
    cancel(app: string, id: string) { write(app, read(app).filter((letter) => letter.id !== id)); },
    /** 지금 떠 있는 다른 모든 창에 알린다. */
    shout(what: unknown) { post({ id: newId(), at: now(), to: null, what }); },
    /** 받기 시작한다. 이 창이 뜨는 동안 우편함에 온 것부터 한다. 같은 쪽지는 한 번만 한다. */
    listen(run: (what: unknown, everyone: boolean) => void) {
      const accept = (letter: Letter) => {
        if (seen.has(letter.id) || !fresh(letter)) return;
        seen.add(letter.id);
        run(letter.what, letter.to === null);
      };
      if (channel) channel.onmessage = ({ data }) => {
        if (!isLetter(data) || (data.to !== null && data.to !== me)) return;
        if (data.to !== null) write(data.to, read(data.to).filter((letter) => letter.id !== data.id));
        accept(data);
      };
      if (me === null) return;
      const waiting = read(me);
      write(me, []);
      for (const letter of waiting) if (letter.to === me) accept(letter);
    },
  };
}
