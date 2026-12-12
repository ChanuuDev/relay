import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Maximize2, Minus, Moon, Plus, Sun, Sunset, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { Window } from "../desktop/window";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { DesktopMenu, type MenuEntry } from "../desktop/menu";
import { Button } from "../ui/button";
import { useDesktop } from "../../lib/desktop-store";
import { resource, type HistoryData, type ListData } from "../../lib/queries";
import { openSession } from "../../lib/planner";
import { reduced } from "../../lib/motion";
import { sendAction, STATUS_TO } from "../../lib/session-actions";
import { SESSION_STATUSES, STATUS_LABELS, type Session, type SessionAction } from "../../../session/session.types";
import { BADGE_URL, BADGES, SIT_SECONDS, SPRITES, WORKER_URL } from "../../lib/office/office-data";
import { BUILDINGS, buildingOf, storeBuilding, storedBuilding, storedSeats, storeSeats, type BuildingId } from "../../lib/office/buildings";
import { OfficeSim, TALLIES, type Agent, type OfficeSession, type Tally } from "../../lib/office/sim";
import { blit, clampCamera, LIFT_PX, loadImage, OfficeRenderer, toScene, toScreen, ZONE_COLORS, type Camera, type DropMark, type View } from "../../lib/office/render";
import { zoneAt, type OfficeLayout } from "../../lib/office/layout";
import { SIGN_COLORS, World } from "../../lib/office/world";
import { bubbleLines, clip, shortId, stamp, talkLine, zoneLabel } from "../../lib/office/bubble";
import { hash } from "../../lib/office/look";
import { PET_LIFT_PX, PET_NAMES, PetSim, remarkFor, type Species } from "../../lib/office/pets";
import { PET_URL, PETS } from "../../lib/office/pet-data";
import { OfficePanels } from "../../mobile/screens/small-apps";
import { Floating, MobileOnly, useMobileApp } from "../../mobile/slots";

const LIST_URL = "/api/v1/sessions?limit=100";
type Counts = Record<Tally, { shown: number; total: number }>;
const EMPTY_COUNTS = Object.fromEntries(TALLIES.map((tally) => [tally, { shown: 0, total: 0 }])) as Counts;
const sameCounts = (a: Counts, b: Counts) => TALLIES.every((tally) => a[tally].shown === b[tally].shown && a[tally].total === b[tally].total);
const nameOf = (session: Pick<OfficeSession, "sessionName">) => session.sessionName ?? "이름 없는 세션";
const isSessionQuery = (key: readonly unknown[]) => typeof key[1] === "string" && key[1].startsWith("/api/v1/sessions");
/** 머리 위 한마디 말풍선을 띄우는 순간: 작업 중인 세션은 책상에 앉아 있을 때, 퇴근하는 세션은 나가는 동안. */
const talking = (agent: Agent | undefined, kind: "work" | "home") => Boolean(agent) && (kind === "home"
  ? agent!.leaving === "home"
  : !agent!.leaving && agent!.zone === "working" && !agent!.session.endedAt && (agent!.mode === "seated" || agent!.mode === "sitdown"));
/** 잡은 손(포인터)에서 발밑 바닥까지: 옷깃에서 발까지 30px에 들린 높이를 더한다. */
const HOLD_OFFSET = 30 + LIFT_PX;
/** 반려동물은 목덜미를 잡는다: 잡은 손에서 발밑까지 10px에 들린 높이를 더한다. */
const PET_HOLD_OFFSET = 10 + PET_LIFT_PX;
/** 손가락으로 누르는 자리의 크기(화면)와 캐릭터의 폭(배경). */
const TOUCH_PX = 44, FIGURE_PX = 30;
/** 말풍선마다 숨쉬기 박자를 어긋나게 한다. */
const floatDelay = (id: string) => `${-(hash(id) % 2800)}ms`;
/** 울음소리 말풍선을 띄울 수 있는 반려동물 수(말풍선 자리) */
const PET_BUBBLES = 8;
/** 반려동물이 곁에 와서 반길 때 사람이 한마디 할 확률 */
const REMARK_CHANCE = 0.7;
/** 사옥 단추 아이콘: 밤·낮·노을 */
const BUILDING_ICONS: Record<BuildingId, LucideIcon> = { night: Moon, birch: Sun, oak: Sunset };

const toOffice = (session: Session): OfficeSession => ({
  id: session.id, provider: session.provider, agent: session.agent, providerSessionId: session.providerSessionId,
  sessionName: session.sessionName, summary: session.summary, status: session.status,
  createdAt: session.createdAt, updatedAt: session.updatedAt, endedAt: session.endedAt, endReason: session.endReason,
});

/** 메뉴가 화면 아래로 넘치지 않게 올린다(항목 26px, 머리 24px, 구분선 9px). */
const menuTop = (top: number, entries: MenuEntry[]) => {
  const height = entries.reduce((sum, entry) => sum + (entry.kind === "separator" ? 9 : entry.kind === "label" ? 24 : 26), 8);
  return Math.max(8, Math.min(top, window.innerHeight - height - 8));
};

type Menu = { id: number; sessionId: string; left: number; top: number; keyboard: boolean };
type Notice = { tone: "done" | "error"; text: string; id: number };
type Rect = { left: number; top: number; right: number; bottom: number };
const overlaps = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** 에이전트 세션을 도트 사무실로 보여 준다. 상태마다 구역 책상에 앉고, 상태가 바뀌면 걸어서 옮기며, 일을 마치고 세션이 끝나면 퇴근한다. */
export function OfficeWindow() {
  const win = useDesktop((state) => state.windows.office);
  const mobile = useMobileApp() !== null;
  // 모바일에서는 다녀온 앱이 뒤에 남아 있으므로, 사무실을 보고 있을 때만 걷고 그리고 목록을 받는다.
  const watching = useDesktop((state) => state.focused === "office");
  const active = win.open && !win.minimized && (!mobile || watching);
  const queryClient = useQueryClient();
  const list = useQuery(resource<ListData>(LIST_URL, active));
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const talkRefs = useRef(new Map<string, HTMLDivElement>());
  const talkingNow = useRef<ReadonlySet<string>>(new Set());
  const engine = useRef<{ sim: OfficeSim; renderer: OfficeRenderer; backdrop: HTMLImageElement | null; pets: PetSim | null } | null>(null);
  const petRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [building, setBuilding] = useState<BuildingId>(storedBuilding);
  /** 그리고 있는 사옥의 좌석·길. 사옥 그림을 다 받기 전에는 고르기 전 사옥 그대로다. */
  const layoutOf = (): OfficeLayout => engine.current?.sim.layout ?? buildingOf(building).layout;
  const camera = useRef<Camera>({ zoom: 1, cx: buildingOf(building).layout.image.width / 2, cy: buildingOf(building).layout.image.height / 2 });
  const view = useRef<View>({ width: 1, height: 1, dpr: 1 });
  const pointer = useRef<{ x: number; y: number; id: number; panned: boolean; cx: number; cy: number; agent: string | null; pet: string | null; dragging: boolean } | null>(null);
  /** 손가락 두 개로 벌리고 오므리는 동안의 자리들 */
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const [dragging, setDragging] = useState<string | null>(null);
  /** 모바일에서 마지막에 고른 세션. 오른쪽 패널에 상태와 할 일이 나온다. */
  const [picked, setPicked] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  /** 마우스가 반려동물 위에 있다(누르면 부른다) */
  const [petHovered, setPetHovered] = useState(false);
  /** 키보드로 부를 수 있게 지금 사무실에 있는 반려동물 */
  const [petRoster, setPetRoster] = useState<{ id: string; species: Species }[]>([]);
  const [focused, setFocused] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [counts, setCounts] = useState<Counts>(EMPTY_COUNTS);
  const [roster, setRoster] = useState<OfficeSession[]>([]);
  const [farewells, setFarewells] = useState<OfficeSession[]>([]);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [menuLeaving, setMenuLeaving] = useState(false);
  const menuLeavingRef = useRef(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  /** 사옥 그림을 받아 엔진을 새로 만들 때마다 오른다. 새 시뮬레이션에 목록을 다시 넣고 캔버스를 한 번 떠오르게 한다. */
  const [generation, setGeneration] = useState(0);
  /** 마지막으로 받은 목록. 메뉴에서 퇴근시킨 뒤 목록을 다시 받기 전에도 자리·말풍선을 곧바로 고친다. */
  const sessionsRef = useRef<OfficeSession[]>([]);
  const selected = menu && !menuLeaving ? menu.sessionId : null;
  const marks = useRef({ hovered: hovered as string | null, selected });
  marks.current = { hovered: hovered ?? focused, selected };
  // 메뉴를 연 동안에는 기록 말풍선을 접는다(메뉴가 같은 자리에 뜬다).
  const shown = menu || dragging ? null : hovered ?? focused;
  const shownSession = roster.find((session) => session.id === shown) ?? null;
  const history = useQuery(resource<HistoryData>(`/api/v1/sessions/${encodeURIComponent(shown ?? "")}/updates?limit=3`, Boolean(shown) && active));
  const talkers = useMemo(() => roster.filter((session) => session.status === "working" && !session.endedAt), [roster]);
  // 홀(대기)과 로비(완료)의 세션은 가끔 마주 보고 이야기한다. 말은 시뮬레이션이 정하고 여기서는 자리만 둔다.
  const chatters = useMemo(() => roster.filter((session) => session.status === null || session.status === "done"), [roster]);

  // 사옥 그림 묶음(가구·벽 조각·바닥 재질)과 캐릭터 그림을 모두 받은 뒤 그 사옥의 격자 지도로 시뮬레이션과 그리기 준비를 한다.
  // 사옥을 바꾸면 새 사옥 그림을 다 받을 때까지 지금 사옥을 그대로 그리다가, 모두를 새 사옥 제자리에 앉힌다.
  useEffect(() => {
    let cancelled = false;
    const plan = buildingOf(building);
    // 배경 그림을 받지 못해도 사무실은 연다(하늘색 그러데이션만 깐다).
    const backdrop = plan.theme.backdrop ? loadImage(plan.theme.backdrop).catch(() => null) : Promise.resolve(null);
    // 반려동물 그림을 받지 못해도 사무실은 연다(동물만 없다).
    const petImage = loadImage(PET_URL).catch(() => null);
    Promise.all([loadImage(plan.kit.atlas), loadImage(plan.kit.floors), loadImage(WORKER_URL), loadImage(BADGE_URL), backdrop, petImage]).then(([kit, floors, atlas, badges, backdropImage, pets]) => {
      if (cancelled) return;
      // 끌어 놓아 고른 자리는 사옥마다 이 브라우저에 남는다.
      const pins = storedSeats(building);
      const world = new World(plan.plan, kit, floors, plan.theme);
      const sim = new OfficeSim(plan.layout, { sitSeconds: SIT_SECONDS, reduced: reduced(), bodies: SPRITES.bodies.length, pins, onPin: () => storeSeats(building, pins) });
      engine.current = {
        sim,
        renderer: new OfficeRenderer(world, atlas, SPRITES, SIT_SECONDS, { image: badges, sheet: BADGES }, pets ? { image: pets, sheet: PETS } : undefined),
        backdrop: backdropImage,
        // 그림이 있는 종만 나온다.
        pets: pets ? new PetSim(plan.layout, sim.graph, { reduced: reduced(), species: Object.keys(PETS.species) as Species[] }) : null,
      };
      const { width, height } = plan.layout.image;
      camera.current = clampCamera({ zoom: 1, cx: width / 2, cy: height / 2 }, view.current, width, height);
      pointer.current = null;
      setDragging(null);
      setHovered(null);
      setZoomed(false);
      setGeneration((value) => value + 1);
      setReady(true);
    }).catch((error: unknown) => { if (!cancelled) setFailed(error instanceof Error ? error.message : String(error)); });
    return () => { cancelled = true; };
  }, [building]);

  /** 시뮬레이션이 정한 자리를 범례·키보드 목록·인사 말풍선에 옮긴다. */
  function showSim(sim: OfficeSim) {
    const next = sim.counts();
    setCounts((previous) => (sameCounts(previous, next) ? previous : next));
    const agents = sim.agents();
    const visible = new Set(agents.filter((agent) => !agent.leaving).map((agent) => agent.id));
    setRoster(sessionsRef.current.filter((session) => visible.has(session.id)));
    // 로비에 머무는 완료 세션과 지금 퇴근하는 세션은 나갈 때 인사 말풍선을 띄운다.
    setFarewells(agents.filter((agent) => agent.leaving === "home" || agent.homeAt !== null).map((agent) => agent.session));
  }

  // 목록이 바뀔 때마다 누가 어디로 가야 하는지 다시 정한다.
  useEffect(() => {
    const current = engine.current;
    if (!ready || !current || !list.data) return;
    sessionsRef.current = list.data.items.map(toOffice);
    current.sim.sync(sessionsRef.current);
    showSim(current.sim);
  }, [ready, list.data, generation]);

  // 반려동물은 스스로 드나들므로 키보드로 부를 목록을 가끔 맞춘다.
  useEffect(() => {
    if (!ready || !active) return;
    const refresh = () => {
      const pets = engine.current?.pets?.all().filter((pet) => !pet.leaving).map((pet) => ({ id: pet.id, species: pet.species })) ?? [];
      setPetRoster((previous) => (previous.length === pets.length && previous.every((pet, index) => pet.id === pets[index]!.id) ? previous : pets));
    };
    refresh();
    const timer = setInterval(refresh, 1000);
    return () => clearInterval(timer);
  }, [ready, active, generation]);

  // 메뉴를 연 캐릭터가 사무실을 떠나면(퇴근·목록에서 빠짐) 메뉴도 닫는다. 메뉴는 그 세션이 있어야 그려지므로
  // 닫히는 중(메뉴에서 퇴근을 고른 직후)이었어도 닫힘 끝 알림을 기다리지 않고 바로 치운다.
  useEffect(() => {
    if (menu && !roster.some((session) => session.id === menu.sessionId)) { setMenu(null); setMenuLeaving(false); menuLeavingRef.current = false; }
  }, [menu, roster]);

  useEffect(() => {
    if (notice?.tone !== "done") return;
    const timer = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  // 창 크기를 따라 캔버스 해상도를 맞춘다.
  useEffect(() => {
    const stage = stageRef.current, canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const resize = () => {
      // 여는 애니메이션의 transform에 흔들리지 않도록 배치 크기(clientWidth)를 쓴다.
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      view.current = { width: Math.max(1, stage.clientWidth), height: Math.max(1, stage.clientHeight), dpr };
      canvas.width = Math.round(view.current.width * dpr);
      canvas.height = Math.round(view.current.height * dpr);
      camera.current = clampCamera(camera.current, view.current, layoutOf().image.width, layoutOf().image.height);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [active]);

  // 창이 보이는 동안만 매 프레임 걷고 그린다. 탭이 가려지면 브라우저가 프레임을 멈춘다.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!ready || !active || !canvas) return;
    const context = canvas.getContext("2d")!;
    let frame = 0, last = performance.now(), time = 0;
    const tick = (now: number) => {
      const current = engine.current!;
      // 첫 프레임의 시각은 프레임이 시작된 때라 방금 잰 last보다 앞설 수 있다. 시간이 거꾸로 가면 없는 그림 칸을 찾게 된다.
      const dt = Math.max(0, (now - last) / 1000);
      last = now;
      time += Math.min(dt, 0.1);
      current.sim.step(dt);
      if (current.pets) {
        current.pets.step(dt, current.sim.agents());
        // 반려동물이 곁에 와서 반기면 사람이 그 동물을 보고 한마디 한다.
        for (const { pet, friend } of current.pets.takeGreetings()) {
          if (Math.random() < REMARK_CHANCE) current.sim.remark(friend, remarkFor(pet.species), 2.6, pet.x);
        }
      }
      current.renderer.draw(current.sim, time, marks.current.hovered, marks.current.selected, talkingNow.current, dropMark(current), current.pets ?? undefined);
      blit(context, current.renderer.scene, camera.current, view.current, current.renderer.theme, current.backdrop);
      placeBubbles(current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [ready, active]);

  // 휠로 커서 자리를 중심으로 확대·축소한다. React의 wheel은 passive라 직접 단다.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      zoomAt(camera.current.zoom * Math.exp(-event.deltaY * 0.0015), event.clientX - rect.left, event.clientY - rect.top);
    };
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => stage.removeEventListener("wheel", wheel);
  }, [active]);

  // 움직임 줄이기 설정을 따른다.
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => {
      if (!engine.current) return;
      engine.current.sim.reduced = query.matches;
      if (engine.current.pets) engine.current.pets.reduced = query.matches;
    };
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);

  /** 끌고 있는 캐릭터를 놓을 칸: 놓으면 앉을 좌석(없으면 내려앉을 칸)을 그 구역 색으로 빛내고, 자리를 맞바꿀 동료에게 고리를 두른다. */
  function dropMark(current: { sim: OfficeSim }): DropMark | null {
    const id = pointer.current?.dragging ? pointer.current.agent : null;
    const agent = id ? current.sim.agent(id) : undefined;
    if (!id || !agent || agent.mode !== "held") return null;
    const target = current.sim.dropTarget(id, agent.x, agent.y);
    if (!target) return null;
    return { cell: target.cell, color: SIGN_COLORS[target.zone ?? "hall"], swap: target.swap };
  }

  const screenOf = (x: number, y: number) => toScreen(camera.current, view.current, layoutOf().image.width, layoutOf().image.height, x, y);

  /** 기록 말풍선을 먼저 달고, 작업 중·퇴근 한마디 말풍선은 서로·기록 말풍선과 겹치지 않는 자리에만 단다(겹치면 한 칸 위로, 그래도 겹치면 숨긴다). */
  function placeBubbles(current: { sim: OfficeSim; renderer: OfficeRenderer }) {
    const edge = 6, gap = 10;
    const placed: Rect[] = [];
    const bubble = bubbleRef.current;
    const target = bubble?.dataset.agent;
    if (bubble && target) {
      const head = current.renderer.headOf(target);
      if (head) placed.push(placeDetail(bubble, head));
      else bubble.style.visibility = "hidden";
    }
    const visible = new Set<string>();
    for (const element of talkRefs.current.values()) {
      const id = element.dataset.talk!;
      const kind = element.dataset.kind;
      let say = false;
      if (kind === "chat") {
        const line = current.sim.chatLine(id);
        const text = element.firstElementChild;
        if (line && text) { if (text.textContent !== line) text.textContent = line; say = true; }
      } else say = talking(current.sim.agent(id), kind === "home" ? "home" : "work");
      const head = id === target || !say ? null : current.renderer.headOf(id);
      if (!head) { element.style.visibility = "hidden"; continue; }
      const point = screenOf(head.x, head.y);
      // 확대해서 머리가 화면 밖으로 나간 캐릭터의 말풍선은 가장자리에 몰리지 않게 숨긴다.
      if (point.x < 0 || point.x > view.current.width || point.y < 0 || point.y > view.current.height + 40) { element.style.visibility = "hidden"; continue; }
      const w = element.offsetWidth, h = element.offsetHeight;
      const left = Math.min(Math.max(point.x - w / 2, edge), Math.max(edge, view.current.width - w - edge));
      let spot: Rect | null = null;
      for (const lift of [0, h + 4]) {
        const top = point.y - gap - h - lift;
        const rect = { left, top, right: left + w, bottom: top + h };
        if (top >= edge && !placed.some((other) => overlaps(rect, other))) { spot = rect; break; }
      }
      if (!spot) { element.style.visibility = "hidden"; continue; }
      placed.push(spot);
      visible.add(id);
      element.style.transform = `translate(${Math.round(spot.left)}px, ${Math.round(spot.top)}px)`;
      element.style.setProperty("--tail-x", `${Math.round(Math.min(Math.max(point.x - spot.left, 10), w - 10))}px`);
      element.style.visibility = "visible";
    }
    talkingNow.current = visible;
    // 반려동물 울음소리는 사람 말풍선을 가리지 않는 자리에만 작게 띄운다.
    const pets = engine.current?.pets?.all() ?? [];
    petRefs.current.forEach((element, index) => {
      if (!element) return;
      const pet = pets[index];
      const head = pet?.sound ? current.renderer.petHeadOf(pet.id) : null;
      if (!pet || !head) { element.style.visibility = "hidden"; return; }
      const text = element.firstElementChild;
      if (text && text.textContent !== pet.sound) text.textContent = pet.sound;
      const point = screenOf(head.x, head.y);
      if (point.x < 0 || point.x > view.current.width || point.y < 0 || point.y > view.current.height + 40) { element.style.visibility = "hidden"; return; }
      const w = element.offsetWidth, h = element.offsetHeight;
      const left = Math.min(Math.max(point.x - w / 2, edge), Math.max(edge, view.current.width - w - edge));
      const top = point.y - 6 - h;
      const rect = { left, top, right: left + w, bottom: top + h };
      if (top < edge || placed.some((other) => overlaps(rect, other))) { element.style.visibility = "hidden"; return; }
      placed.push(rect);
      element.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
      element.style.setProperty("--tail-x", `${Math.round(Math.min(Math.max(point.x - left, 8), w - 8))}px`);
      element.style.visibility = "visible";
    });
  }

  /** 기록 말풍선 꼬리가 머리를 가리키게 두되, 창 밖으로 나가지 않게 좌우를 당기고 위에 자리가 없으면 발밑으로 내린다. */
  function placeDetail(bubble: HTMLDivElement, head: { x: number; y: number; foot: number }): Rect {
    const top = screenOf(head.x, head.y);
    const foot = screenOf(head.x, head.foot);
    const w = bubble.offsetWidth, h = bubble.offsetHeight, gap = 12, edge = 8;
    const below = top.y - gap - h < edge;
    const left = Math.min(Math.max(top.x - w / 2, edge), Math.max(edge, view.current.width - w - edge));
    const y = below ? foot.y + gap : top.y - gap - h;
    bubble.style.transform = `translate(${Math.round(left)}px, ${Math.round(y)}px)`;
    bubble.style.setProperty("--tail-x", `${Math.round(Math.min(Math.max(top.x - left, 14), w - 14))}px`);
    if (below) bubble.dataset.below = ""; else delete bubble.dataset.below;
    bubble.style.visibility = "visible";
    return { left, top: y, right: left + w, bottom: y + h };
  }

  function zoomAt(zoom: number, x = view.current.width / 2, y = view.current.height / 2) {
    const { width, height } = layoutOf().image;
    const before = toScene(camera.current, view.current, width, height, x, y);
    const next = clampCamera({ ...camera.current, zoom }, view.current, width, height);
    const after = toScene(next, view.current, width, height, x, y);
    camera.current = clampCamera({ zoom: next.zoom, cx: next.cx + before.x - after.x, cy: next.cy + before.y - after.y }, view.current, width, height);
    setZoomed(camera.current.zoom > 1.01);
  }

  const scenePoint = (event: ReactPointerEvent) => {
    const stage = stageRef.current!;
    const rect = stage.getBoundingClientRect();
    const ratio = stage.clientWidth / Math.max(1, rect.width);
    return toScene(camera.current, view.current, layoutOf().image.width, layoutOf().image.height, (event.clientX - rect.left) * ratio, (event.clientY - rect.top) * ratio);
  };
  /** 손가락으로 누르는 자리는 화면에서 44px쯤 되게 넓힌다. 확대하면 그림이 커지므로 덜 넓힌다. */
  const reachOf = (event: ReactPointerEvent) => {
    if (event.pointerType !== "touch") return 0;
    const { scale } = screenOf(0, 0);
    return Math.max(0, (TOUCH_PX - FIGURE_PX * scale) / 2) / scale;
  };
  const hit = (event: ReactPointerEvent) => {
    const point = scenePoint(event);
    return engine.current?.renderer.hit(point.x, point.y, reachOf(event)) ?? null;
  };
  const petHit = (event: ReactPointerEvent) => {
    const point = scenePoint(event);
    return engine.current?.renderer.petHit(point.x, point.y, reachOf(event)) ?? null;
  };
  /** 반려동물을 부른다: 제자리에서 뛰며 운다. */
  function pokePet(id: string) { engine.current?.pets?.poke(id); }

  function openMenu(sessionId: string, left: number, top: number, keyboard: boolean) {
    setPicked(sessionId);
    menuLeavingRef.current = false;
    setMenuLeaving(false);
    setHovered(null);
    setMenu({ id: Date.now(), sessionId, left, top, keyboard });
  }
  /** 키보드로 고른 캐릭터는 머리 옆에 메뉴를 연다. */
  function openMenuAt(sessionId: string) {
    const head = engine.current?.renderer.headOf(sessionId);
    const rect = stageRef.current?.getBoundingClientRect();
    if (!head || !rect) { openMenu(sessionId, rect ? rect.left + rect.width / 2 : 200, rect ? rect.top + 80 : 200, true); return; }
    const point = screenOf(head.x, head.y);
    openMenu(sessionId, rect.left + point.x + 16, rect.top + point.y, true);
  }
  function closeMenu(returnFocus: boolean) {
    if (!menu || menuLeavingRef.current) return;
    menuLeavingRef.current = true;
    setMenuLeaving(true);
    if (returnFocus && menu.keyboard) document.querySelector<HTMLElement>(`[data-office-agent="${CSS.escape(menu.sessionId)}"]`)?.focus({ preventScroll: true });
  }
  function menuExited() {
    if (!menuLeavingRef.current) return;
    menuLeavingRef.current = false;
    setMenu(null);
    setMenuLeaving(false);
  }

  /** 상태 바꾸기·퇴근을 서버에 보내고 목록을 곧바로 다시 읽는다. 캐릭터는 다음 동기화에서 새 구역으로 서둘러 걸어간다. */
  async function run(session: OfficeSession, actions: SessionAction[], done: string, failed?: () => void) {
    try {
      for (const action of actions) await sendAction(session.id, action);
      await queryClient.invalidateQueries({ predicate: (query) => isSessionQuery(query.queryKey) });
      setNotice({ tone: "done", text: done, id: Date.now() });
    } catch (error) {
      failed?.();
      setNotice({ tone: "error", text: `처리하지 못했습니다: ${error instanceof Error ? error.message : "알 수 없는 오류입니다."}`, id: Date.now() });
    }
  }

  /** 퇴근은 서버의 답을 기다리지 않고 곧바로 EXIT 문으로 나가게 한다. 보내지 못하면 제자리로 돌려놓는다. */
  function sendHome(session: OfficeSession, actions: SessionAction[]) {
    const sim = engine.current?.sim;
    sim?.sendHome(session.id);
    if (sim) showSim(sim);
    void run(session, actions, `‘${clip(nameOf(session), 20)}’ 세션이 작업을 마치고 퇴근합니다.`, () => {
      const current = engine.current?.sim;
      if (!current) return;
      current.recall(session.id);
      current.sync(sessionsRef.current);
      showSim(current);
    });
  }

  function menuEntries(session: OfficeSession): MenuEntry[] {
    const name = nameOf(session);
    const home: SessionAction[] = [...(session.status === "done" ? [] : [{ action: "status", status: "done" } as const]), ...(session.endedAt ? [] : [{ action: "end" } as const])];
    return [
      { kind: "label", id: "who", label: clip(name, 22) },
      { kind: "separator", id: "sep-who" },
      { kind: "label", id: "status-label", label: "작업 상태" },
      ...SESSION_STATUSES.map((status): MenuEntry => ({
        kind: "radio", id: `status-${status}`, label: STATUS_LABELS[status], checked: session.status === status,
        onSelect: () => { if (session.status !== status) void run(session, [{ action: "status", status }], `‘${clip(name, 20)}’ 세션을 ${STATUS_TO[status]} 옮깁니다.`); },
      })),
      { kind: "separator", id: "sep-home" },
      { kind: "item", id: "home", label: "퇴근 (작업 종료)", onSelect: () => sendHome(session, home) },
      { kind: "item", id: "detail", label: "세션 상세 열기", onSelect: () => openSession(session.id) },
    ];
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const finger = fingers.current.get(event.pointerId);
    if (finger && fingers.current.size === 2) {
      // 두 손가락 사이가 벌어진 만큼 확대하고, 가운데가 움직인 만큼 옮긴다.
      const other = Array.from(fingers.current.entries()).find(([id]) => id !== event.pointerId)![1], rect = event.currentTarget.getBoundingClientRect();
      const span = (point: { x: number; y: number }) => Math.max(1, Math.hypot(point.x - other.x, point.y - other.y));
      const now = { x: event.clientX, y: event.clientY }, scale = screenOf(0, 0).scale;
      const { width, height } = layoutOf().image;
      camera.current = clampCamera({ ...camera.current, cx: camera.current.cx - (now.x - finger.x) / 2 / scale, cy: camera.current.cy - (now.y - finger.y) / 2 / scale }, view.current, width, height);
      zoomAt(camera.current.zoom * (span(now) / span(finger)), (now.x + other.x) / 2 - rect.left, (now.y + other.y) / 2 - rect.top);
      fingers.current.set(event.pointerId, now);
      return;
    }
    const drag = pointer.current;
    if (drag && drag.id === event.pointerId) {
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      // 손가락은 누르는 동안에도 조금 흔들린다.
      const slack = event.pointerType === "touch" ? 10 : 4;
      // 캐릭터를 누른 채 끌면 등을 잡아 들어 올린다. 발밑 바닥이 포인터 아래를 따라온다.
      if (drag.agent) {
        const sim = engine.current?.sim;
        if (!drag.dragging && Math.hypot(dx, dy) > slack && sim?.grab(drag.agent)) { drag.dragging = true; setDragging(drag.agent); setHovered(null); }
        if (drag.dragging) {
          const point = scenePoint(event);
          sim?.hold(drag.agent, point.x, point.y + HOLD_OFFSET);
        }
        return;
      }
      // 반려동물도 끌면 목덜미를 잡혀 들린 채 따라오고, 놓은 자리의 걷는 칸에 내려앉는다.
      if (drag.pet) {
        const pets = engine.current?.pets;
        if (!drag.dragging && Math.hypot(dx, dy) > slack && pets?.grab(drag.pet)) { drag.dragging = true; setDragging(drag.pet); setHovered(null); setPetHovered(false); }
        if (drag.dragging) {
          const point = scenePoint(event);
          pets?.hold(drag.pet, point.x, point.y + PET_HOLD_OFFSET);
        }
        return;
      }
      if (!drag.panned && Math.hypot(dx, dy) > slack && camera.current.zoom > 1.01) drag.panned = true;
      if (drag.panned) {
        const scale = screenOf(0, 0).scale;
        camera.current = clampCamera({ zoom: camera.current.zoom, cx: drag.cx - dx / scale, cy: drag.cy - dy / scale }, view.current, layoutOf().image.width, layoutOf().image.height);
        return;
      }
    }
    if (menu) return;
    const id = hit(event);
    if (id !== hovered) setHovered(id);
    const overPet = !id && Boolean(petHit(event));
    if (overPet !== petHovered) setPetHovered(overPet);
  }
  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    if (event.pointerType === "touch") {
      fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      // 둘째 손가락이 닿으면 하던 끌기를 놓고 확대로 넘어간다.
      if (fingers.current.size > 1) { release(pointer.current); pointer.current = null; event.currentTarget.setPointerCapture(event.pointerId); return; }
    }
    const hitAgent = hit(event);
    const agent = hitAgent && roster.some((session) => session.id === hitAgent) ? hitAgent : null;
    pointer.current = { x: event.clientX, y: event.clientY, id: event.pointerId, panned: false, cx: camera.current.cx, cy: camera.current.cy,
      agent, pet: agent ? null : petHit(event), dragging: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  /** 들고 있던 것이 있으면 그 자리에 내려놓는다. */
  function release(drag: typeof pointer.current) {
    if (drag?.dragging && drag.agent) dropAgent(drag.agent);
    if (drag?.dragging && drag.pet) dropPet(drag.pet);
  }
  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    fingers.current.delete(event.pointerId);
    const drag = pointer.current;
    pointer.current = null;
    if (!drag || drag.id !== event.pointerId || drag.panned) return;
    if (drag.dragging && drag.agent) { dropAgent(drag.agent); return; }
    if (drag.dragging && drag.pet) { dropPet(drag.pet); return; }
    if (drag.agent) { openMenu(drag.agent, event.clientX + 6, event.clientY + 6, false); return; }
    if (drag.pet) pokePet(drag.pet);
  }
  /** 들고 있던 반려동물을 놓은 자리에 내려놓는다. */
  function dropPet(id: string) {
    setDragging(null);
    engine.current?.pets?.drop(id);
  }
  /** 내려놓은 자리가 다른 구역이면 그 구역의 작업 상태로 바꾼다. 같은 구역·홀·벽이면 제자리로 돌아간다. */
  function dropAgent(id: string) {
    const sim = engine.current?.sim;
    const agent = sim?.agent(id);
    setDragging(null);
    if (!sim || !agent) return;
    const zone = zoneAt(layoutOf(), agent.x, agent.y);
    sim.drop(id);
    const session = roster.find((entry) => entry.id === id);
    if (!session || !zone || zone === "hall" || zone === agent.zone) return;
    void run(session, [{ action: "status", status: zone }], `‘${clip(nameOf(session), 20)}’ 세션을 ${STATUS_TO[zone]} 옮깁니다.`);
  }

  function chooseBuilding(id: BuildingId) {
    if (id === building) return;
    if (menu) { setMenu(null); setMenuLeaving(false); menuLeavingRef.current = false; }
    setBuilding(id);
    storeBuilding(id);
  }
  /** 사옥 단추 묶음은 라디오 그룹이라 방향키로 고르고 초점도 함께 옮긴다. */
  function buildingKey(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    const edge = event.key === "Home" ? 0 : event.key === "End" ? BUILDINGS.length - 1 : null;
    if (!step && edge === null) return;
    event.preventDefault();
    const index = BUILDINGS.findIndex((entry) => entry.id === building);
    const next = BUILDINGS[edge ?? (index + step + BUILDINGS.length) % BUILDINGS.length]!;
    chooseBuilding(next.id);
    event.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-building="${next.id}"]`)?.focus();
  }

  const legend = <div className="office-legend" aria-label="구역별 세션 수">
    {TALLIES.map((tally) => <span key={tally} className="office-legend-item" data-tally={tally}
      title={tally === "home" ? "퇴근한 세션: 완료하고 세션이 끝났거나, 완료한 뒤 10분 넘게 새 기록이 없는 세션" : counts[tally].total > counts[tally].shown ? `최근 ${counts[tally].shown}개만 자리에 있습니다` : undefined}>
      <i style={{ background: ZONE_COLORS[tally], boxShadow: tally === "home" ? "none" : `0 0 6px ${ZONE_COLORS[tally]}` }} aria-hidden="true" />
      <span className="office-legend-label">{zoneLabel(tally)}</span><b>{counts[tally].total}</b>
    </span>)}
  </div>;
  const empty = ready && list.data && list.data.items.length === 0;
  const lines = useMemo(() => (shownSession ? bubbleLines(shownSession, history.data?.items) : []), [shownSession, history.data]);
  const menuSession = menu ? roster.find((session) => session.id === menu.sessionId) ?? null : null;
  const items = menuSession ? menuEntries(menuSession) : [];
  const pickedSession = roster.find((session) => session.id === picked) ?? null;
  const talkRef = (key: string) => (element: HTMLDivElement | null) => {
    if (element) talkRefs.current.set(key, element); else talkRefs.current.delete(key);
  };

  return <Window id="office" bodyClassName="office-body" header={<WindowTitleBar id="office" right={legend} />}>
    <MobileOnly><OfficePanels roster={roster} picked={pickedSession} entries={pickedSession ? menuEntries(pickedSession) : []} active={active} onPick={setPicked}
      zoneOf={(session) => zoneLabel(session.status ?? "hall")} zones={TALLIES.map((tally) => [zoneLabel(tally), `${counts[tally].total}개`])} /></MobileOnly>
    <div ref={stageRef} className="office-stage" data-building={building} data-ready={ready ? "" : undefined} data-hovering={hovered || petHovered ? "" : undefined} data-dragging={dragging ? "" : undefined}
      onPointerMove={onPointerMove} onPointerDown={onPointerDown} onPointerUp={onPointerUp}
      onPointerCancel={(event) => {
        fingers.current.delete(event.pointerId);
        const drag = pointer.current; pointer.current = null;
        release(drag);
      }}
      onPointerLeave={() => { if (!pointer.current) { setHovered(null); setPetHovered(false); } }}>
      <canvas ref={canvasRef} className="office-canvas" role="img" data-fade={generation > 1 ? (generation % 2 ? "odd" : "even") : undefined}
        aria-label={`도트 사무실: ${TALLIES.map((tally) => `${zoneLabel(tally)} ${counts[tally].total}`).join(", ")}`} />
      {talkers.map((session) => <div key={session.id} ref={talkRef(`work:${session.id}`)} className="office-talk office-float" data-kind="work" data-talk={session.id}
        style={{ animationDelay: floatDelay(session.id) }} aria-hidden="true">
        <time>{stamp(session.updatedAt)}</time><span>{talkLine(session.summary)}</span>
      </div>)}
      {chatters.map((session) => <div key={session.id} ref={talkRef(`chat:${session.id}`)} className="office-talk office-float" data-kind="chat" data-talk={session.id}
        style={{ animationDelay: floatDelay(session.id) }} aria-hidden="true">
        <span />
      </div>)}
      {farewells.map((session) => <div key={session.id} ref={talkRef(`home:${session.id}`)} className="office-talk office-float" data-kind="home" data-talk={session.id}
        style={{ animationDelay: floatDelay(session.id) }} aria-hidden="true">
        <span>퇴근합니다! 수고하셨습니다</span>
      </div>)}
      {Array.from({ length: PET_BUBBLES }, (_, index) => <div key={`pet-${index}`} ref={(element) => { petRefs.current[index] = element; }}
        className="office-talk office-float" data-kind="pet" style={{ visibility: "hidden", animationDelay: `${-index * 350}ms` }} aria-hidden="true">
        <span />
      </div>)}
      {shownSession ? <div ref={bubbleRef} className="office-bubble office-float" data-agent={shownSession.id} role="status" aria-live="polite"
        style={{ visibility: "hidden", animationDelay: floatDelay(shownSession.id) }}>
        <div className="office-bubble-title">{nameOf(shownSession)}</div>
        <div className="office-bubble-meta">
          <i style={{ background: ZONE_COLORS[shownSession.status ?? "hall"] }} aria-hidden="true" />
          {shownSession.agent} · 세션 {shortId(shownSession)} · {shownSession.status ? STATUS_LABELS[shownSession.status] : "상태 없음"}{shownSession.endedAt ? " · 종료됨" : ""}
        </div>
        <ol className="office-bubble-lines">{lines.map((line, index) => <li key={index}><time>{line.time}</time><span>{line.text}</span></li>)}</ol>
        <div className="office-bubble-hint">눌러서 상태 바꾸기·퇴근 · 끌어서 다른 방에 놓기</div>
      </div> : null}
      <div className="office-buildings" role="radiogroup" aria-label="사옥" onPointerDown={(event) => event.stopPropagation()}>
        {BUILDINGS.map((entry) => {
          const Icon = BUILDING_ICONS[entry.id];
          const checked = entry.id === building;
          return <button key={entry.id} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1} data-building={entry.id}
            title={entry.hint} onClick={() => chooseBuilding(entry.id)} onKeyDown={buildingKey}>
            <Icon aria-hidden="true" /><span>{entry.name}</span>
          </button>;
        })}
      </div>
      <div className="office-zoom" onPointerDown={(event) => event.stopPropagation()}>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="축소" disabled={!zoomed} onClick={() => zoomAt(camera.current.zoom / 1.4)}><Minus /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="전체 보기" disabled={!zoomed} onClick={() => zoomAt(1)}><Maximize2 /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="확대" onClick={() => zoomAt(camera.current.zoom * 1.4)}><Plus /></Button>
      </div>
      {!ready && !failed ? <div className="office-overlay" role="status"><LoaderCircle className="office-spin" aria-hidden="true" />사무실 문을 여는 중…</div> : null}
      {failed || list.error ? <div className="office-overlay" role="alert"><TriangleAlert aria-hidden="true" />{failed ?? list.error?.message}</div> : null}
      {empty ? <div className="office-overlay" role="status">아직 출근한 세션이 없습니다. <code>relay record</code>로 세션을 기록하면 홀에 나타납니다.</div> : null}
      {notice && <Floating><div key={notice.id} className="office-toast material-toast" role={notice.tone === "error" ? "alert" : "status"} data-tone={notice.tone}>
        {notice.tone === "error" && <TriangleAlert aria-hidden="true" />}
        <span>{notice.text}</span>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="안내 닫기" onClick={() => setNotice(null)}><X aria-hidden="true" /></Button>
      </div></Floating>}
      <ul className="sr-only" aria-label="사무실에 있는 세션. 고르면 작업 상태를 바꾸거나 퇴근시킵니다">
        {roster.map((session) => <li key={session.id}>
          <button type="button" data-office-agent={session.id} aria-haspopup="menu" onFocus={() => setFocused(session.id)} onBlur={() => setFocused(null)}
            onClick={() => openMenuAt(session.id)}>
            {nameOf(session)}, {zoneLabel(session.status ?? "hall")}{session.endedAt ? ", 종료됨" : ""}
          </button>
        </li>)}
      </ul>
      <ul className="sr-only" aria-label="사무실 반려동물. 고르면 불러서 뛰며 웁니다">
        {petRoster.map((pet) => <li key={pet.id}>
          <button type="button" data-office-pet={pet.species} onClick={() => pokePet(pet.id)}>{PET_NAMES[pet.species]} 부르기</button>
        </li>)}
      </ul>
    </div>
    {menu && menuSession && <DesktopMenu key={menu.id} items={items} position={{ left: menu.left, top: menuTop(menu.top, items) }} leaving={menuLeaving}
      onClose={closeMenu} onExited={menuExited} className="office-menu" />}
  </Window>;
}
