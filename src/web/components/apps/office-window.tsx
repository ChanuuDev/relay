import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { LoaderCircle, Maximize2, Minus, Moon, Plus, Sun, Sunset, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ChatListResponse, ChatRoomsResponse, NativeBotListResponse } from "@relay/core";
import { Window } from "../desktop/window";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { Button } from "../ui/button";
import { whileShown } from "../../lib/awake";
import { useDesktop } from "../../lib/desktop-store";
import { resource } from "../../lib/queries";
import { reduced } from "../../lib/motion";
import { keepNextTap } from "../../lib/touch";
import { BADGE_URL, BADGES, SIT_SECONDS, SPRITES, WORKER_URL } from "../../lib/office/office-data";
import { BUILDINGS, buildingOf, storeBuilding, storedBuilding, storedSeats, storeSeats, type BuildingId } from "../../lib/office/buildings";
import { assignDesks, BOT_STATE_HINTS, BOT_STATE_LABELS, castBodies, memberOf, officeBots, workLine, workStateLabel, type OfficeBot } from "../../lib/office/bots";
import { OfficeSim, TALLIES, type Agent, type OfficeSession, type Tally } from "../../lib/office/sim";
import { blit, clampCamera, LIFT_PX, loadImage, OfficeRenderer, toScene, toScreen, ZONE_COLORS, type Camera, type DropMark, type View } from "../../lib/office/render";
import { seatNode, type OfficeLayout } from "../../lib/office/layout";
import { SIGN_COLORS, World } from "../../lib/office/world";
import { clip } from "../../lib/office/bubble";
import { hash } from "../../lib/office/look";
import { PET_LIFT_PX, PET_NAMES, PetSim, remarkFor, type Species } from "../../lib/office/pets";
import { PET_URL, PETS } from "../../lib/office/pet-data";
import { OfficePanels } from "../../mobile/screens/small-apps";
import { MobileOnly, useMobileApp } from "../../mobile/slots";
import { botMeta, OfficeBotCard } from "./office-bot-card";

/** 봇 목록과, 봇마다 지금 하는 일을 알려 주는 채팅·대화방 목록. 대화방이 없는 저장소나 옛 서버에서는 봇만 앉는다. */
const BOTS_URL = "/api/v1/bots/native", CHATS_URL = "/api/v1/chats", ROOMS_URL = "/api/v1/chats/rooms";
const watch = <T,>(url: string, enabled: boolean) => ({ ...resource<T>(url, enabled), refetchInterval: 4000 });
type Counts = Record<Tally, { shown: number; total: number }>;
const EMPTY_COUNTS = Object.fromEntries(TALLIES.map((tally) => [tally, { shown: 0, total: 0 }])) as Counts;
const sameCounts = (a: Counts, b: Counts) => TALLIES.every((tally) => a[tally].shown === b[tally].shown && a[tally].total === b[tally].total);
/** 머리 위 한마디 말풍선을 띄우는 순간: 일하는 봇은 책상에 앉아 있을 때, 확인을 기다리는 봇은 그 방에 닿은 뒤, 꺼진 봇은 나가는 동안. */
const talking = (agent: Agent | undefined, kind: "work" | "ask" | "home") => Boolean(agent) && (kind === "home" ? agent!.leaving === "home"
  : agent!.leaving ? false
  : kind === "ask" ? agent!.zone === "blocked" && (agent!.mode === "seated" || agent!.mode === "sitdown" || agent!.mode === "stand")
  : (agent!.zone === "working" || agent!.zone === "handoff") && (agent!.mode === "seated" || agent!.mode === "sitdown"));
const busyNow = (bot: OfficeBot) => bot.state === "working" || bot.state === "handoff" || bot.state === "blocked";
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

type Rect = { left: number; top: number; right: number; bottom: number };
const overlaps = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Relay 봇이 일하는 도트 사무실. 봇마다 캐릭터 하나와 자기 책상이 있고, 일이 생기면 책상에 앉고 확인이 필요하면 그 방으로 가며, 일을 마치면 로비와 홀에서 쉰다.
 *  봇을 고르면 대화방·채팅마다 무슨 일을 어디까지 했는지 보인다. 세션 목록·기록·조작은 Sessions 앱이 맡는다. */
export function OfficeWindow() {
  const win = useDesktop((state) => state.windows.office);
  const mobile = useMobileApp() !== null;
  // 모바일에서는 다녀온 앱이 뒤에 남아 있으므로, 사무실을 보고 있을 때만 걷고 그리고 목록을 받는다.
  const watching = useDesktop((state) => state.focused === "office");
  const active = win.open && !win.minimized && (!mobile || watching);
  const bots = useQuery(watch<NativeBotListResponse>(BOTS_URL, active));
  const chats = useQuery(watch<ChatListResponse>(CHATS_URL, active));
  const rooms = useQuery(watch<ChatRoomsResponse>(ROOMS_URL, active));
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const talkRefs = useRef(new Map<string, HTMLDivElement>());
  const talkingNow = useRef<ReadonlySet<string>>(new Set());
  const nameRefs = useRef(new Map<string, HTMLDivElement>());
  const engine = useRef<{ sim: OfficeSim; renderer: OfficeRenderer; backdrop: HTMLImageElement | null; pets: PetSim | null; building: BuildingId; pins: Map<string, string>; desks: string[] } | null>(null);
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
  /** 고른 봇. 카드(모바일은 오른쪽 패널에도)에 대화방마다 하는 일이 나온다. */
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
  const [roster, setRoster] = useState<OfficeBot[]>([]);
  const [farewells, setFarewells] = useState<{ id: string; name: string }[]>([]);
  /** 사옥 그림을 받아 엔진을 새로 만들 때마다 오른다. 새 시뮬레이션에 목록을 다시 넣고 캔버스를 한 번 떠오르게 한다. */
  const [generation, setGeneration] = useState(0);
  /** 「방금 마침」에서 「쉬는 중」으로 넘어가는 때를 맞추려고 가끔 다시 센다. */
  const [clock, setClock] = useState(() => Date.now());
  /** 보는 동안 일을 마친 봇 → 마친 때. 대화방의 일은 목록만으로는 누가 언제 마쳤는지 알 수 없다. */
  const busyRef = useRef(new Set<string>()), finishedRef = useRef(new Map<string, number>());
  const crew = useMemo(() => {
    if (!bots.data) return null;
    const read = () => officeBots(bots.data.items, chats.data?.items ?? [], rooms.data?.items ?? [], clock, finishedRef.current);
    const list = read(), busy = new Set(list.filter(busyNow).map((bot) => bot.id));
    let finished = false;
    for (const id of busyRef.current) if (!busy.has(id)) { finishedRef.current.set(id, Date.now()); finished = true; }
    busyRef.current = busy;
    return finished ? read() : list;
  }, [bots.data, chats.data, rooms.data, clock]);
  const crewRef = useRef<OfficeBot[]>([]);
  const marks = useRef({ hovered: hovered as string | null, selected: picked });
  marks.current = { hovered: hovered ?? focused, selected: picked };
  // 고른 봇은 카드가 말해 주므로 그 봇의 한 줄 말풍선은 접는다.
  const shown = dragging ? null : hovered ?? focused;
  const shownBot = shown && shown !== picked ? roster.find((bot) => bot.id === shown) ?? null : null;
  const pickedBot = crew?.find((bot) => bot.id === picked) ?? null;
  const talkers = useMemo(() => roster.filter((bot) => bot.state === "working" || bot.state === "handoff"), [roster]);
  const askers = useMemo(() => roster.filter((bot) => bot.state === "blocked"), [roster]);
  // 홀(쉬는 중)과 로비(방금 마침)의 봇은 가끔 마주 보고 이야기한다. 말은 시뮬레이션이 정하고 여기서는 자리만 둔다.
  const chatters = useMemo(() => roster.filter((bot) => bot.state === "hall" || bot.state === "done"), [roster]);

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
      // 고른 자리로 남기는 것은 작업 방의 책상뿐이다(봇의 자기 자리). 다른 방은 그때그때 빈자리에 앉는다.
      const sim = new OfficeSim(plan.layout, { sitSeconds: SIT_SECONDS, reduced: reduced(), bodies: SPRITES.bodies.length, pins, pinZone: "working",
        // 책상을 내준 봇이 있으면 곧바로 다른 빈 책상을 준다.
        onPin: () => { assignDesks(crewRef.current, engine.current?.desks ?? [], pins); storeSeats(building, pins); } });
      engine.current = {
        sim,
        renderer: new OfficeRenderer(world, atlas, SPRITES, SIT_SECONDS, { image: badges, sheet: BADGES }, pets ? { image: pets, sheet: PETS } : undefined),
        backdrop: backdropImage,
        // 그림이 있는 종만 나온다.
        pets: pets ? new PetSim(plan.layout, sim.graph, { reduced: reduced(), species: Object.keys(PETS.species) as Species[] }) : null,
        building, pins, desks: plan.layout.zones.working.seats.filter((seat) => !seat.stand && !seat.lounge).map((seat) => seatNode(seat.id)),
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
    setRoster(crewRef.current.filter((bot) => visible.has(bot.id)));
    // 꺼서 퇴근하는 봇은 나가면서 인사 말풍선을 띄운다.
    setFarewells(agents.filter((agent) => agent.leaving === "home" || Boolean(agent.session.endedAt)).map((agent) => ({ id: agent.id, name: agent.session.sessionName ?? "" })));
  }

  // 봇과 하는 일이 바뀔 때마다 누가 어디로 가야 하는지 다시 정한다. 새 봇은 캐릭터와 자기 책상을 받는다.
  useEffect(() => {
    const current = engine.current;
    if (!ready || !current || !crew) return;
    if (assignDesks(crew, current.desks, current.pins)) storeSeats(current.building, current.pins);
    const cast = castBodies(crew, SPRITES.bodies.length), now = Date.now();
    crewRef.current = crew;
    current.sim.sync(crew.map((bot): OfficeSession => memberOf(bot, cast.get(bot.id), now)));
    showSim(current.sim);
  }, [ready, crew, generation]);

  useEffect(() => {
    if (active) return whileShown(() => setClock(Date.now()), 20_000);
  }, [active]);

  // 반려동물은 스스로 드나들므로 키보드로 부를 목록을 가끔 맞춘다.
  useEffect(() => {
    if (!ready || !active) return;
    const refresh = () => {
      const pets = engine.current?.pets?.all().filter((pet) => !pet.leaving).map((pet) => ({ id: pet.id, species: pet.species })) ?? [];
      setPetRoster((previous) => (previous.length === pets.length && previous.every((pet, index) => pet.id === pets[index]!.id) ? previous : pets));
    };
    refresh();
    return whileShown(refresh, 1000);
  }, [ready, active, generation]);

  // 고른 봇이 지워지면 카드도 닫는다.
  useEffect(() => { if (picked && crew && !crew.some((bot) => bot.id === picked)) setPicked(null); }, [picked, crew]);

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
    // 봇 카드의 목록은 손가락으로 스크롤하므로, 바닥에 닿은 손가락만 막는다.
    const settle = keepNextTap(stage, () => fingers.current.size > 0);
    return () => { stage.removeEventListener("wheel", wheel); settle(); };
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
      } else say = talking(current.sim.agent(id), kind === "home" ? "home" : kind === "ask" ? "ask" : "work");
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
    // 이름표는 발밑에 단다. 들고 있는 동안과 화면 밖에서는 숨긴다.
    for (const [id, element] of nameRefs.current) {
      const head = current.renderer.headOf(id), agent = current.sim.agent(id);
      if (!head || !agent || agent.leaving || agent.mode === "held" || agent.mode === "appear") { element.style.visibility = "hidden"; continue; }
      const point = screenOf(head.x, head.foot);
      if (point.x < 0 || point.x > view.current.width || point.y < 0 || point.y > view.current.height) { element.style.visibility = "hidden"; continue; }
      element.style.transform = `translate(${Math.round(point.x)}px, ${Math.round(point.y + 3)}px) translateX(-50%)`;
      element.style.visibility = "visible";
    }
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

  /** 봇을 고른다. 고른 봇을 다시 누르면 카드를 닫는다. */
  const pick = (id: string | null) => { setHovered(null); setPicked((previous) => (id && previous === id ? null : id)); };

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
    if ((event.target as HTMLElement).closest(".office-card")) { if (hovered) setHovered(null); if (petHovered) setPetHovered(false); return; }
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
    const agent = hitAgent && roster.some((bot) => bot.id === hitAgent) ? hitAgent : null;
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
    if (drag.agent) { pick(drag.agent); return; }
    if (drag.pet) { pokePet(drag.pet); return; }
    // 빈 바닥을 누르면 카드를 닫는다.
    if (!(event.target as HTMLElement).closest("button")) setPicked(null);
  }
  /** 들고 있던 반려동물을 놓은 자리에 내려놓는다. */
  function dropPet(id: string) {
    setDragging(null);
    engine.current?.pets?.drop(id);
  }
  /** 내려놓는다. 작업 방의 책상에 놓으면 그 책상이 이 봇의 자리가 되고(앉은 봇이 있으면 맞바꾼다), 그 밖에는 제자리로 돌아간다. 봇의 상태는 바뀌지 않는다. */
  function dropAgent(id: string) {
    setDragging(null);
    engine.current?.sim.drop(id);
  }

  function chooseBuilding(id: BuildingId) {
    if (id === building) return;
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

  const legend = <div className="office-legend" aria-label="상태별 봇 수">
    {TALLIES.map((tally) => <span key={tally} className="office-legend-item" data-tally={tally}
      data-tooltip={counts[tally].total > counts[tally].shown && tally !== "home" ? `${BOT_STATE_HINTS[tally]} · ${counts[tally].shown}개만 자리에 있습니다` : BOT_STATE_HINTS[tally]}>
      <i style={{ background: ZONE_COLORS[tally], boxShadow: tally === "home" ? "none" : `0 0 6px ${ZONE_COLORS[tally]}` }} aria-hidden="true" />
      <span className="office-legend-label">{BOT_STATE_LABELS[tally]}</span><b>{counts[tally].total}</b>
    </span>)}
  </div>;
  const empty = ready && bots.data && bots.data.items.length === 0;
  const lines = shownBot ? shownBot.works.slice(0, 3).map((work) => ({ time: workStateLabel(work.state), text: clip(`${work.place} · ${work.title}`, 26) })) : [];
  const talkRef = (key: string) => (element: HTMLDivElement | null) => {
    if (element) talkRefs.current.set(key, element); else talkRefs.current.delete(key);
  };
  const nameRef = (id: string) => (element: HTMLDivElement | null) => {
    if (element) nameRefs.current.set(id, element); else nameRefs.current.delete(id);
  };

  return <Window id="office" bodyClassName="office-body" header={<WindowTitleBar id="office" compact={legend} />}>
    <MobileOnly><OfficePanels crew={crew ?? []} picked={pickedBot} active={active} onPick={(id) => setPicked(id)}
      zones={TALLIES.map((tally) => [BOT_STATE_LABELS[tally], `${counts[tally].total}개`])} /></MobileOnly>
    <div ref={stageRef} className="office-stage" data-building={building} data-ready={ready ? "" : undefined} data-hovering={hovered || petHovered ? "" : undefined} data-dragging={dragging ? "" : undefined}
      onPointerMove={onPointerMove} onPointerDown={onPointerDown} onPointerUp={onPointerUp}
      onPointerCancel={(event) => {
        fingers.current.delete(event.pointerId);
        const drag = pointer.current; pointer.current = null;
        release(drag);
      }}
      onPointerLeave={() => { if (!pointer.current) { setHovered(null); setPetHovered(false); } }}>
      <canvas ref={canvasRef} className="office-canvas" role="img" data-fade={generation > 1 ? (generation % 2 ? "odd" : "even") : undefined}
        aria-label={`봇이 일하는 도트 사무실: ${TALLIES.map((tally) => `${BOT_STATE_LABELS[tally]} ${counts[tally].total}`).join(", ")}`} />
      {roster.map((bot) => <div key={bot.id} ref={nameRef(bot.id)} className="office-name" data-name={bot.id} data-state={bot.state} data-picked={bot.id === picked || undefined}
        style={{ visibility: "hidden" }} aria-hidden="true">{clip(bot.name, 12)}</div>)}
      {talkers.map((bot) => <div key={bot.id} ref={talkRef(`work:${bot.id}`)} className="office-talk office-float" data-kind="work" data-talk={bot.id}
        style={{ animationDelay: floatDelay(bot.id) }} aria-hidden="true">
        <span>{clip(workLine(bot), 18)}</span>
      </div>)}
      {askers.map((bot) => <div key={bot.id} ref={talkRef(`ask:${bot.id}`)} className="office-talk office-float" data-kind="ask" data-talk={bot.id}
        style={{ animationDelay: floatDelay(bot.id) }} aria-hidden="true">
        <span>확인이 필요해요</span>
      </div>)}
      {chatters.map((bot) => <div key={bot.id} ref={talkRef(`chat:${bot.id}`)} className="office-talk office-float" data-kind="chat" data-talk={bot.id}
        style={{ animationDelay: floatDelay(bot.id) }} aria-hidden="true">
        <span />
      </div>)}
      {farewells.map((bot) => <div key={bot.id} ref={talkRef(`home:${bot.id}`)} className="office-talk office-float" data-kind="home" data-talk={bot.id}
        style={{ animationDelay: floatDelay(bot.id) }} aria-hidden="true">
        <span>퇴근합니다! 수고하셨습니다</span>
      </div>)}
      {Array.from({ length: PET_BUBBLES }, (_, index) => <div key={`pet-${index}`} ref={(element) => { petRefs.current[index] = element; }}
        className="office-talk office-float" data-kind="pet" style={{ visibility: "hidden", animationDelay: `${-index * 350}ms` }} aria-hidden="true">
        <span />
      </div>)}
      {shownBot ? <div ref={bubbleRef} className="office-bubble office-float" data-agent={shownBot.id} role="status" aria-live="polite"
        style={{ visibility: "hidden", animationDelay: floatDelay(shownBot.id) }}>
        <div className="office-bubble-title">{shownBot.name}</div>
        <div className="office-bubble-meta"><i style={{ background: ZONE_COLORS[shownBot.state] }} aria-hidden="true" />{botMeta(shownBot)}</div>
        <ol className="office-bubble-lines">
          {lines.map((line, index) => <li key={index}><time>{line.time}</time><span>{line.text}</span></li>)}
          {!lines.length && <li><span>{shownBot.state === "working" || shownBot.state === "handoff" ? "답하는 중입니다" : "지금 맡은 일이 없습니다"}</span></li>}
        </ol>
        <div className="office-bubble-hint">눌러서 하는 일 보기 · 끌어서 책상 고르기</div>
      </div> : null}
      {pickedBot && <OfficeBotCard bot={pickedBot} active={active} onClose={() => { const id = pickedBot.id; setPicked(null); document.querySelector<HTMLElement>(`[data-office-agent="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }); }} />}
      <div className="office-buildings" role="radiogroup" aria-label="사옥" onPointerDown={(event) => event.stopPropagation()}>
        {BUILDINGS.map((entry) => {
          const Icon = BUILDING_ICONS[entry.id];
          const checked = entry.id === building;
          // 좁은 창에서는 아이콘만 남으므로 이름을 따로 둔다.
          return <button key={entry.id} type="button" role="radio" aria-label={entry.name} aria-checked={checked} tabIndex={checked ? 0 : -1} data-building={entry.id}
            data-tooltip={`${entry.name}: ${entry.hint}`} onClick={() => chooseBuilding(entry.id)} onKeyDown={buildingKey}>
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
      {failed || bots.error ? <div className="office-overlay" role="alert"><TriangleAlert aria-hidden="true" />{failed ?? bots.error?.message}</div> : null}
      {empty ? <div className="office-overlay" role="status">아직 봇이 없습니다. Bots에서 봇을 만들면 이곳에 자리가 생깁니다.
        <Button type="button" variant="outline" size="xs" onClick={() => useDesktop.getState().open("bots")}>Bots 열기</Button></div> : null}
      <ul className="sr-only" aria-label="사무실의 봇. 고르면 대화방마다 하는 일이 보입니다">
        {(crew ?? []).map((bot) => <li key={bot.id}>
          <button type="button" data-office-agent={bot.id} aria-pressed={bot.id === picked} onFocus={() => setFocused(bot.id)} onBlur={() => setFocused(null)} onClick={() => pick(bot.id)}>
            {bot.name}, {BOT_STATE_LABELS[bot.state]}{bot.works.length ? `, ${workLine(bot)}` : ""}
          </button>
        </li>)}
      </ul>
      <ul className="sr-only" aria-label="사무실 반려동물. 고르면 불러서 뛰며 웁니다">
        {petRoster.map((pet) => <li key={pet.id}>
          <button type="button" data-office-pet={pet.species} onClick={() => pokePet(pet.id)}>{PET_NAMES[pet.species]} 부르기</button>
        </li>)}
      </ul>
    </div>
  </Window>;
}
