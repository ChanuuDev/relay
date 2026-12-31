import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { Bot, Camera } from "lucide-react";
import { NATIVE_BOT_ENGINE_PROVIDERS, type NativeBotEngine, type NativeBotView } from "@relay/core";
import { agentProvider } from "../../lib/chat";
import { request, useNativeBots, type ProfileDraft } from "../../lib/native-bots";
import { providerIcon } from "../../lib/planner";
import { Button } from "../ui/button";
import { sizable } from "../desktop/panel-size";

export function imageUrl(data: string, type: string) {
  return URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type }));
}

// 같은 화면의 목록·대화·설정은 한 번만 읽는다. 마지막 표시가 사라지면 URL도 폐기한다.
const visible = new Map<string, { users: number; url: Promise<string | null> }>();
/** key가 같은 그림은 한 번만 읽어 함께 쓴다. key가 없으면 그림이 없는 것이다. */
export function useImage(key: string | null | undefined, load: () => Promise<string | null>) {
  const read = useRef(load);
  read.current = load;
  const [loaded, setLoaded] = useState<{ key: string; url: string }>();
  useEffect(() => {
    setLoaded(undefined);
    if (!key) return;
    const entry = visible.get(key) ?? { users: 0, url: read.current().catch(() => null) };
    visible.set(key, entry);
    entry.users++;
    let alive = true;
    void entry.url.then((url) => { if (alive && url) setLoaded({ key, url }); });
    return () => {
      alive = false;
      if (!--entry.users) {
        visible.delete(key);
        void entry.url.then((url) => { if (url) URL.revokeObjectURL(url); });
      }
    };
  }, [key]);
  return key && loaded?.key === key ? loaded.url : null;
}

function useProfile(id: string | null | undefined, version: string | null | undefined, draft?: ProfileDraft) {
  const generation = useNativeBots((state) => state.generation);
  return useImage(draft ? draft.data : id && version ? generation + ":" + id + ":" + version : null, async () => {
    if (draft?.data) return imageUrl(draft.data, "image/png");
    const result = await request<{ version: string; data: string }>("/api/v1/bots/native/" + encodeURIComponent(id!) + "/profile", undefined, true);
    return result.version === version ? imageUrl(result.data, "image/webp") : null;
  });
}

export function BotProfile({ id, engine, agent, size = 20, draft }: {
  id?: string | null; engine?: NativeBotEngine | null; agent?: string | null; size?: number; draft?: ProfileDraft;
}) {
  const version = useNativeBots((state) => !state.listError && id ? state.items.find((item) => item.id === id)?.profile : null);
  const url = useProfile(id, version, draft);
  const [brokenImage, setBrokenImage] = useState("");
  const [brokenIcon, setBrokenIcon] = useState("");
  const provider = engine ? NATIVE_BOT_ENGINE_PROVIDERS[engine] : agentProvider(agent);
  const photo = url && brokenImage !== url;
  const src = photo ? url : provider ? providerIcon(provider) : null;
  return src && brokenIcon !== src
    ? <img className="chat-mark" src={src} alt="" width={size} height={size} style={{ borderRadius: "30%" }} data-profile={photo || undefined}
      draggable={false} decoding="async" onError={() => photo ? setBrokenImage(src) : setBrokenIcon(src)} />
    : <span className="chat-mark chat-mark-plain" style={{ width: size, height: size }} aria-hidden="true"><Bot /></span>;
}

const invalid = "이미지를 읽을 수 없어요. 다른 파일을 선택해 주세요.";
type Crop = { image: ImageBitmap; base: string | null };
type DraftProps = { value?: ProfileDraft; onChange(value: ProfileDraft | undefined): void; disabled?: boolean };

export function ProfileEditor({ bot, name, engine, value, onChange, size = 96, disabled }: DraftProps & { bot?: NativeBotView; name: string; engine: NativeBotEngine; size?: number }) {
  return <ImageEditor label={`${name || "새 봇"} 프로필 이미지 변경`} current={bot?.profile ?? null} owner={bot?.id} value={value} onChange={onChange} disabled={disabled}
    preview={<BotProfile id={bot?.id} engine={engine} size={size} draft={value} />} fallback={<><BotProfile engine={engine} size={60} />{name || "새 봇"}</>}
    words={{ tip: "프로필 이미지 변경", reset: "기본 아이콘", ask: "기본 아이콘으로 변경할까요?", confirm: "기본값으로 변경", latest: "최신 프로필 불러오기" }} />;
}

/** 그림을 골라 정사각형으로 맞추고, 지우면 기본 모습으로 돌린다. 봇과 스페이스가 함께 쓴다. current는 저장된 그림의 버전이다. */
export function ImageEditor({ label, current, owner, value, onChange, disabled, preview, fallback, words, round }: DraftProps & {
  label: string; current: string | null; owner?: string; preview: ReactNode; fallback: ReactNode; round?: boolean; words: { tip: string; reset: string; ask: string; confirm: string; latest: string };
}) {
  const input = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  const [crop, setCrop] = useState<Crop>();
  const [reset, setReset] = useState(false);
  const [error, setError] = useState("");
  const hasImage = value ? !!value.data : !!current;
  const base = value ? value.base : current;
  useEffect(() => () => { sequence.current++; }, [owner]);
  useEffect(() => () => crop?.image.close(), [crop]);
  async function choose(file: File) {
    const turn = ++sequence.current;
    setError("");
    if (file.size > 5 * 1024 * 1024) { setError("5MB 이하의 이미지를 선택해 주세요."); return; }
    try {
      await checkFile(file);
      const image = await createImageBitmap(file);
      if (turn !== sequence.current) { image.close(); return; }
      if (image.width * image.height > MAX_PIXELS) { image.close(); throw new Error(); }
      setCrop({ image, base });
    } catch { if (turn === sequence.current) setError(invalid); }
  }
  const close = () => { setCrop(undefined); setReset(false); };
  return <div className="bot-profile-editor">
    <input hidden ref={input} type="file" accept="image/jpeg,image/png,image/webp" disabled={disabled}
      onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void choose(file); }} />
    <button type="button" className="bot-profile-pick" data-round={round || undefined} aria-label={label} data-tooltip={words.tip} disabled={disabled} onClick={() => input.current?.click()}>
      {preview}<Camera aria-hidden="true" />
    </button>
    <div className="bot-profile-actions">
      <button type="button" disabled={disabled} onClick={() => input.current?.click()}>{hasImage ? "이미지 변경" : "이미지 등록"}</button>
      {hasImage && <button type="button" disabled={disabled} onClick={() => setReset(true)}>{words.reset}</button>}
      {value && base !== current && <button type="button" onClick={() => onChange(undefined)}>{words.latest}</button>}
      {error && <span role="alert">{error}</span>}
    </div>
    <Dialog.Root open={!!crop || reset} onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Portal>
        <div className="confirm-overlay planner-overlay" aria-hidden="true" />
        <Dialog.Content {...sizable()} className="planner-dialog bot-profile-dialog material-menu" aria-describedby={undefined}>
          <Dialog.Title>{crop ? "사진 맞추기" : words.ask}</Dialog.Title>
          {crop ? <CropImage image={crop.image} onApply={(data) => { onChange({ base: crop.base, data }); close(); }} cancel={close} />
            : <>
              <div className="bot-profile-default">{fallback}</div>
              <footer><Button type="button" variant="outline" onClick={close}>취소</Button>
                <Button type="button" onClick={() => { onChange(current ? { base, data: null } : undefined); close(); }}>{words.confirm}</Button></footer>
            </>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </div>;
}

// 픽셀 버퍼를 할당하기 전 헤더의 크기를 제한한다. 움직이는 WebP와 APNG는 첫 장만 저장하지 않는다.
const MAX_PIXELS = 16_000_000;
async function checkFile(file: File) {
  const data = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(data.buffer);
  const check = (width: number, height: number) => {
    if (!width || !height || width * height > MAX_PIXELS) throw new Error();
  };
  if (view.getUint16(0) === 0xffd8) {
    for (let i = 2; data[i] === 0xff;) {
      while (data[i] === 0xff) i++;
      const marker = view.getUint8(i++);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return check(view.getUint16(i + 5), view.getUint16(i + 3));
      }
      const bytes = view.getUint16(i);
      if (bytes < 2 || marker === 0xda) throw new Error();
      i += bytes;
    }
    throw new Error();
  }
  const tag = (i: number) => String.fromCharCode(...data.subarray(i, i + 4));
  const png = view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a;
  if (!png && !(tag(0) === "RIFF" && tag(8) === "WEBP")) throw new Error();
  let found = false;
  for (let i = png ? 8 : 12; i + 8 <= data.length;) {
    const kind = tag(png ? i + 4 : i);
    if (kind === "acTL" || kind === "ANIM" || kind === "ANMF") throw new Error();
    if (png && kind === "IHDR") {
      check(view.getUint32(i + 8), view.getUint32(i + 12));
      found = true;
    } else if (!png && kind === "VP8 ") {
      check(view.getUint16(i + 14, true) & 0x3fff, view.getUint16(i + 16, true) & 0x3fff);
      found = true;
    } else if (!png && kind === "VP8L") {
      const packed = view.getUint32(i + 9, true);
      check((packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1);
      found = true;
    } else if (!png && kind === "VP8X") {
      check((view.getUint32(i + 12, true) & 0xffffff) + 1, (view.getUint32(i + 14, true) >>> 8) + 1);
    }
    const bytes = view.getUint32(png ? i : i + 4, !png);
    i += png ? bytes + 12 : bytes + 8 + bytes % 2;
  }
  if (!found) throw new Error();
}

function CropImage({ image, onApply, cancel }: { image: ImageBitmap; onApply(data: string): void; cancel(): void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [scale, setScale] = useState(100);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const edge = Math.min(image.width, image.height), output = Math.min(512, edge);
  const span = edge * 100 / scale;
  const bound = (value: number, full: number) => Math.min((full - span) / 2, Math.max((span - full) / 2, value));
  const x = bound(offset.x, image.width), y = bound(offset.y, image.height);
  const move = (dx: number, dy: number) => setOffset({ x: bound(x + dx * span, image.width), y: bound(y + dy * span, image.height) });
  useEffect(() => {
    const ctx = ref.current!.getContext("2d")!;
    ctx.clearRect(0, 0, output, output);
    ctx.drawImage(image, (image.width - span) / 2 - x, (image.height - span) / 2 - y, span, span, 0, 0, output, output);
  }, [image, x, y, span, output]);
  return <>
    <canvas ref={ref} width={output} height={output} aria-label="사진 위치, 드래그하거나 방향키로 이동" tabIndex={0}
      onKeyDown={(event) => {
        const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
        if (delta) { event.preventDefault(); move(delta[0]! / 50, delta[1]! / 50); }
      }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }}
      onPointerMove={(event) => {
        const last = drag.current;
        if (!last || last.id !== event.pointerId) return;
        const width = event.currentTarget.clientWidth;
        move((event.clientX - last.x) / width, (event.clientY - last.y) / width);
        last.x = event.clientX; last.y = event.clientY;
      }} onLostPointerCapture={() => { drag.current = null; }} />
    <label>확대 <input type="range" min={100} max={300} value={scale} onChange={(event) => setScale(Number(event.target.value))} />{scale}%</label>
    <footer><Button type="button" variant="outline" onClick={cancel}>취소</Button>
      <Button type="button" onClick={() => onApply(ref.current!.toDataURL("image/png").split(",")[1]!)}>적용</Button></footer>
  </>;
}
