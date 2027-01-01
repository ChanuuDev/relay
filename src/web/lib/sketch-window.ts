import { create } from "zustand";
import { onIntent, openAppWindow } from "./app-intent";
import { useLightbox } from "./chat-lightbox";
import { useDesktop } from "./desktop-store";
import { say } from "./feedback";
import { popoutApp } from "./popout";
import { paper, type Box, type Ink, type Shape, type Tool, type View } from "./sketch";

/** background는 바탕(base)이 빈 종이가 아니라 그림이나 문서라는 뜻이고, title은 이 스케치를 불러오거나 저장한 도면의 이름이다. */
export type Sheet = { base: ImageBitmap; background: boolean; shapes: Shape[]; area: Box; title?: string };
export type Draft = {
  sheet: Sheet; saved: Sheet; past: Sheet[]; future: Sheet[]; selected: Shape[];
  tool: Tool; ink: Ink; view: View | null; name: string;
};
type Attach = (file: File) => Promise<void>;
/** drawing은 그 그림에 도면 정보가 들었으면 편집할 수 있는 상태로 돌려준다. */
export type SketchSource = { name?: string; background?: () => HTMLCanvasElement | Promise<HTMLCanvasElement>; drawing?: () => Promise<Sheet | null>; attach?: Attach; toBody?: boolean };
export type SketchRequest = { id: string; name?: string; sheet: Promise<Sheet>; draft?: Draft; attach?: Attach; toBody?: boolean };

export const useSketch = create<{ request: SketchRequest | null }>(() => ({ request: null }));
const occupied = "열려 있는 스케치를 닫으면 새 스케치를 시작할 수 있습니다.";

export function openSketch(source: SketchSource) {
  const desktop = useDesktop.getState();
  if (useSketch.getState().request && !desktop.closing.sketch) {
    desktop.open("sketch");
    useLightbox.getState().close();
    say(occupied);
    return;
  }
  // 확대창·문서가 닫히거나 다른 쪽으로 바뀌기 전에 현재 화면을 읽는다.
  const sheet = (async () => {
    // 새 종이만 처음 열 때의 방향을 따른다. 회전하거나 원본을 불러와도 내보낼 범위는 바꾸지 않는다.
    const portrait = desktop.shell === "mobile" && window.innerHeight > window.innerWidth;
    const [canvas, drawing] = await Promise.all([source.background?.() ?? (portrait ? paper(900, 1440) : paper()),
      source.drawing?.().catch((err) => { say(err instanceof Error ? err.message : "도면을 읽지 못했습니다."); return null; })]);
    if (drawing) return { ...drawing, title: source.name?.replace(/\.png$/i, "") };
    const base = await createImageBitmap(canvas);
    return { base, background: !!source.background, shapes: [], area: { x: 0, y: 0, w: base.width, h: base.height } };
  })();
  const request = { id: crypto.randomUUID(), name: source.name, attach: source.attach, toBody: source.toBody, sheet };
  useLightbox.getState().close();
  if (popoutApp && popoutApp !== "sketch") {
    void sendSketch(request);
    return;
  }
  useSketch.setState({ request });
  if (desktop.shell === "desktop") desktop.open("sketch");
}

// 쪽지에는 일회용 채널 이름만 넣는다. 그림과 편집 이력은 메모리로 건네고 첨부는 처음 요청한 초안에서 처리한다.
export async function sendSketch(request: SketchRequest, draft?: Draft) {
  const channel = new BroadcastChannel("relay-sketch-" + crypto.randomUUID());
  const attach = request.attach;
  const payload = (draft ? Promise.resolve(draft.sheet) : request.sheet).then((sheet) => ({ sheet, draft, name: request.name, attach: !!attach, toBody: request.toBody }))
    .catch(() => ({ error: "원본 그림을 열지 못했습니다." }));
  return new Promise<boolean>((resolve) => {
    const finish = (sent: boolean) => {
      clearTimeout(timeout);
      if (!sent || !attach) channel.close();
      resolve(sent);
    };
    const timeout = setTimeout(() => { say("스케치 창에 연결하지 못했습니다."); finish(false); }, 30000);
    channel.onmessage = async ({ data }) => {
      if (data === "ready") {
        try { channel.postMessage(await payload); }
        catch { say("그림을 새 창으로 옮기지 못했습니다."); finish(false); }
      }
      else if (data === "opened") finish(true);
      else if (data === "occupied") { say(occupied); finish(false); }
      else if (data === "closed") finish(false);
      else if (data instanceof File && attach) {
        try { await attach(data); channel.postMessage({ done: true }); }
        catch (err) { channel.postMessage({ error: err instanceof Error ? err.message : "첨부하지 못했습니다." }); }
      }
    };
    void openAppWindow("sketch", { channel: channel.name }).then((ok) => { if (!ok) finish(false); });
  });
}

let receiving = false;
onIntent("sketch", ({ channel: id }) => {
  const channel = new BroadcastChannel(id);
  if (receiving || useSketch.getState().request) {
    channel.postMessage("occupied");
    channel.close();
    return;
  }
  receiving = true;
  const timeout = setTimeout(() => {
    receiving = false;
    channel.close();
    say("스케치를 보낸 창과 연결하지 못했습니다.");
  }, 30000);
  const attach: Attach = (file) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("원래 창과 연결할 수 없습니다. 별도 파일로 저장해 주세요.")), 30000);
    channel.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (data.done) resolve();
      else reject(new Error(data.error));
    };
    channel.postMessage(file);
  });
  channel.onmessage = ({ data }) => {
    clearTimeout(timeout);
    receiving = false;
    channel.onmessage = null;
    if (data.error) { say(data.error); channel.postMessage("closed"); channel.close(); return; }
    useSketch.setState({ request: { ...data, id, sheet: Promise.resolve(data.sheet), attach: data.attach ? attach : undefined } });
    channel.postMessage("opened");
    if (data.attach) window.addEventListener("pagehide", () => { channel.postMessage("closed"); channel.close(); }, { once: true });
    else channel.close();
  };
  channel.postMessage("ready");
});
