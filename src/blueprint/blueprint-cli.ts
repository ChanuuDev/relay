import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import {
  autoLayoutGraph, blueprintLabel, blueprintReference, BLUEPRINT_WORKFLOW_LABELS, BLUEPRINT_WORKFLOWS, BOT_STATUS_LABELS, compileBlueprint,
  DEFAULT_BLUEPRINT_BUDGET, DELIVERY_STATE_LABELS, DELIVERY_STATES, DELIVERY_STYLES,
  INBOX_STATE_LABELS, INBOX_STATES, normalizeDeliveryId, parseBlueprint, parseBlueprintExport, parseInboxInput, resolveBlueprint, shortBlueprintRefs,
  type Blueprint, type BlueprintEdge, type BlueprintList, type BlueprintNode, type BlueprintWorkflow, type BotDelivery, type DeliveryState, type BotListResponse, type BotTarget, type CompileSources, type CompiledBlueprint,
  type DeliveryStyle, type InboxListResponse, type InboxMessage, type InboxState, type NoteItem, type NoteList, type Session,
} from "@relay/core";
import { loadConfig } from "../config";
import { openDatabase } from "../db/database";
import { invalid, RelayError } from "../errors";
import type { MemoIndex } from "../notes/memo";
import { NoteStore } from "../notes/notes.store";
import { readNotes } from "../notes/source";
import { semanticLinks } from "../notes/embed-cli";
import { RemoteClient } from "../remote/client";
import { RemoteSessions } from "../remote/sessions";
import { SessionRepository } from "../session/session.repository";
import { BlueprintStore } from "./blueprint.store";
import { BotRegistry } from "../bots/registry";
import { OrcaBotAdapter } from "../bots/orca.adapter";
import { WebhookBotAdapter } from "../bots/webhook.adapter";
import { deliverHere } from "../bots/deliver-here";
import { NATIVE_ADAPTER_ID } from "../bots/native.adapter";
import { createNativeBots, withNativeBots, type NativeBots } from "../bots/native/index";
import { turnGuard, type MaterialGuard } from "../bots/native/materials";
import { runningDataDirectory } from "../web/control";

const pad = (n: number) => String(n).padStart(2, "0");
const formatTime = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** native를 주면 Relay 봇도 넣는다. 여기서는 차례를 줄에 넣기만 하고, 봇을 띄우는 것은 Relay 서버가 한다. */
function makeRegistry(config: ReturnType<typeof loadConfig>, store?: BlueprintStore, native?: NativeBots) {
  const adapters = [
    ...(native ? [native.adapter] : []),
    new OrcaBotAdapter({ config: config.bots?.orca, deviceId: config.remote?.deviceId ?? "local", deviceName: config.remote?.deviceName }),
    ...(store ? [new WebhookBotAdapter(store)] : []),
  ];
  return new BotRegistry(adapters, () => store?.listProfiles() ?? []);
}

async function readBlueprints(config: ReturnType<typeof loadConfig>): Promise<{ items: Blueprint[]; revision: number }> {
  if (config.mode === "remote") {
    const res = await new RemoteClient(config).json<BlueprintList>("/api/v1/blueprints");
    return { items: res.items, revision: res.revision };
  }
  const db = openDatabase(config, true);
  try {
    const res = new BlueprintStore(db).list();
    return { items: res.items, revision: res.revision };
  } finally { db.close(); }
}

/** 블루프린트 목록. 봇의 차례에서는 그 봇에게서 제외한 것이 빠진다. */
export async function loadBlueprints(config: ReturnType<typeof loadConfig>): Promise<{ items: Blueprint[]; revision: number }> {
  const all = await readBlueprints(config), guard = turnGuard(config);
  return guard ? { ...all, items: guard.only("blueprint", all.items) } : all;
}

/** 제외한 블루프린트의 전달과 회신도 그 봇에게 보이지 않는다. */
const aboutSeen = <T extends { blueprintId?: string | null }>(guard: MaterialGuard | null, items: T[]): T[] => (guard?.hides ? items.filter((item) => !item.blueprintId || !guard.hidden("blueprint", item.blueprintId)) : items);

/** 전달 기록. 블루프린트·상태로 좁힌다(최근 것이 먼저). */
export async function loadDeliveries(config: ReturnType<typeof loadConfig>, filter: { blueprintId?: string; states?: DeliveryState[]; limit?: number } = {}): Promise<BotDelivery[]> {
  return aboutSeen(turnGuard(config), await readDeliveries(config, filter));
}
async function readDeliveries(config: ReturnType<typeof loadConfig>, filter: { blueprintId?: string; states?: DeliveryState[]; limit?: number } = {}): Promise<BotDelivery[]> {
  if (config.mode === "remote") {
    const qs = new URLSearchParams();
    if (filter.blueprintId) qs.set("blueprintId", filter.blueprintId);
    if (filter.states?.length) qs.set("state", filter.states.join(","));
    qs.set("limit", String(filter.limit ?? 50));
    return (await new RemoteClient(config).json<{ items: BotDelivery[] }>(`/api/v1/deliveries?${qs.toString()}`)).items;
  }
  const db = openDatabase(config, true);
  try { return new BlueprintStore(db).listDeliveries({ ...filter, limit: filter.limit ?? 50 }); } finally { db.close(); }
}

/** 수신함 메시지. 블루프린트·전달로 좁힌다. */
export async function loadInbox(config: ReturnType<typeof loadConfig>, filter: { blueprintId?: string; deliveryId?: string; unreadOnly?: boolean; limit?: number } = {}): Promise<InboxListResponse> {
  const all = await readInbox(config, filter), items = aboutSeen(turnGuard(config), all.items);
  return items.length === all.items.length ? all : { ...all, items };
}
async function readInbox(config: ReturnType<typeof loadConfig>, filter: { blueprintId?: string; deliveryId?: string; unreadOnly?: boolean; limit?: number } = {}): Promise<InboxListResponse> {
  if (config.mode === "remote") {
    const qs = new URLSearchParams();
    if (filter.unreadOnly) qs.set("unread", "1");
    if (filter.deliveryId) qs.set("deliveryId", normalizeDeliveryId(filter.deliveryId));
    if (filter.blueprintId) qs.set("blueprintId", filter.blueprintId.trim());
    qs.set("limit", String(filter.limit ?? 50));
    return new RemoteClient(config).json<InboxListResponse>(`/api/v1/inbox?${qs.toString()}`);
  }
  const db = openDatabase(config, true);
  try { return new BlueprintStore(db).listInbox({ ...filter, limit: filter.limit ?? 50 }); } finally { db.close(); }
}

async function loadCompileSources(config: ReturnType<typeof loadConfig>): Promise<CompileSources> {
  const all = await readCompileSources(config), guard = turnGuard(config);
  return guard ? { ...all, notes: await guard.noteItems(all.notes) } : all;
}

/** 봇이 블루프린트를 다른 봇에게 넘길 때: 자기에게 보이지 않는 메모가 든 것은 넘기지 못한다(그 내용이 컴파일한 글로 새기 때문이다). */
async function checkSendable(config: ReturnType<typeof loadConfig>, query: string): Promise<void> {
  const guard = turnGuard(config);
  if (!guard?.hides) return;
  const found = resolveBlueprint((await loadBlueprints(config)).items, query), hidden = await guard.noteIds();
  const { manifest } = compileBlueprint(found, { notes: (await readNotes(config)).items, sessions: [] }, { contentMode: "full" });
  if (manifest.notes.some((note) => hidden.has(note.id))) throw new RelayError("FORBIDDEN", "주인이 이 봇에게서 제외한 메모가 든 블루프린트라 전달할 수 없습니다. 사용자에게 알려 주세요.", 2, 403);
}

async function readCompileSources(config: ReturnType<typeof loadConfig>): Promise<CompileSources> {
  if (config.mode === "remote") {
    const client = new RemoteClient(config);
    const notes = await client.json<NoteList>("/api/v1/notes");
    const sessions: Session[] = [];
    try {
      const page = await new RemoteSessions(client).list({ limit: 100, offset: 0 });
      sessions.push(...page.items);
    } catch { /* ignore */ }
    return { notes: notes.items as NoteItem[], sessions, semanticLinks: await semanticLinks(config) };
  }
  const db = openDatabase(config, true);
  try {
    const notes = new NoteStore(db).list().items;
    const sessions = new SessionRepository(db).rows("", [], 200, 0);
    db.close();
    return { notes, sessions, semanticLinks: await semanticLinks(config) };
  } finally { db.close(); }
}

function listText(items: Blueprint[]): string {
  if (!items.length) return "저장된 블루프린트가 없습니다. Relay 화면의 「블루프린트」 앱에서 설계도를 만들어 보세요.";
  const shorts = shortBlueprintRefs(items.map((b) => b.id));
  const lines = [`Relay Blueprint · ${items.length}개`, ""];
  for (const bp of items) {
    const short = shorts.get(bp.id) ?? bp.id.slice(0, 8);
    const slug = bp.slug ? ` (${bp.slug})` : "";
    const project = bp.project ? ` · ${bp.project}` : "";
    lines.push(`- ${blueprintLabel(bp)}${slug}${project} · 노드 ${bp.graph.nodes.length} · 선 ${bp.graph.edges.length} · ${formatTime(bp.updatedAt)} · ID: ${short}`);
  }
  lines.push("", "설계도 읽기: relay blueprint <ID|slug>", "봇에 전달: relay blueprint send <ID|slug> --bot <이름|ID>");
  return lines.join("\n");
}

function inspectText(bp: Blueprint, shortId: string): string {
  const lines = [
    `# Blueprint 점검: ${blueprintLabel(bp)}`,
    "",
    `- ID: ${bp.id} (짧은 ID: ${shortId}${bp.slug ? `, 슬러그: ${bp.slug}` : ""})`,
    ...(bp.project ? [`- 프로젝트: ${bp.project}`] : []),
    ...(bp.description ? [`- 설명: ${bp.description}`] : []),
    `- 수정: ${formatTime(bp.updatedAt)}`,
    `- 참조 줄: ${blueprintReference(bp, shortId)}`,
    "",
    `## 노드 (${bp.graph.nodes.length})`,
    "",
  ];
  for (const node of bp.graph.nodes) {
    const detail = node.type === "note" ? `noteId=${node.data.noteId || "(비어 있음)"} mode=${node.data.mode}`
      : node.type === "folder" ? `${node.data.sourceKind}=${node.data.target || "(비어 있음)"}`
      : node.type === "session" ? `sessionId=${node.data.sessionId || "(비어 있음)"}`
      : node.type === "prompt" ? `${node.data.kind} "${node.data.title}" (${node.data.text.length}자)`
      : node.type === "group" ? `"${node.data.heading}" priority=${node.data.priority}`
      : node.type === "output" ? `budget=${node.data.budgetTokens} style=${node.data.deliveryStyle} workflow=${node.data.workflow ?? "direct"}`
      : JSON.stringify(node.data);
    lines.push(`- [${node.type}] ${node.id} · ${detail}`);
  }
  lines.push("", `## 연결 (${bp.graph.edges.length})`, "");
  for (const edge of bp.graph.edges) {
    lines.push(`- ${edge.source}.${edge.sourcePort} → ${edge.target}.${edge.targetPort} (순서 ${edge.order}${edge.label ? ` · ${edge.label}` : ""})`);
  }
  return lines.join("\n");
}

function botsText(data: BotListResponse): string {
  const lines = [`전달 가능한 봇 · ${data.items.length}개`, ""];
  lines.push("## 어댑터");
  for (const a of data.adapters) {
    lines.push(`- ${a.label} (${a.id}): ${a.ok ? "연결됨" : "꺼짐"}${a.version ? ` v${a.version}` : ""} · 봇 ${a.count}개${a.reason ? ` — ${a.reason}` : ""}`);
  }
  if (data.items.length) {
    lines.push("", "## 봇 목록");
    for (const bot of data.items) {
      const desc = bot.description ? ` — ${bot.description.slice(0, 90)}${bot.description.length > 90 ? "…" : ""}` : "";
      lines.push(`- [${bot.adapterId}] ${bot.name} (${BOT_STATUS_LABELS[bot.status]}${bot.agent ? ` · ${bot.agent}` : ""}) · ID: ${bot.id}${desc}`);
    }
  } else {
    lines.push("", "사용 가능한 봇이 없습니다. Orca가 실행 중인지 확인하거나 Relay 화면에서 Webhook 봇을 등록하세요.");
  }
  return lines.join("\n");
}

function findBot(bots: BotTarget[], query: string, adapter?: string): BotTarget {
  const pool = adapter ? bots.filter((b) => b.adapterId === adapter) : bots;
  const q = query.trim();
  const exact = pool.find((b) => b.id === q || b.providerTargetId === q || b.name.toLowerCase() === q.toLowerCase());
  if (exact) return exact;
  const partial = pool.filter((b) => b.id.startsWith(q) || b.providerTargetId.startsWith(q) || b.name.toLowerCase().includes(q.toLowerCase()));
  if (partial.length === 1) return partial[0]!;
  if (partial.length > 1) {
    throw new RelayError("INVALID_ARGUMENT", `‘${q}’와 맞는 봇이 여럿입니다. 정확한 ID로 지정하세요.`, 2, 400, {
      matches: partial.map((b) => ({ id: b.id, name: b.name, adapterId: b.adapterId })),
    });
  }
  throw new RelayError("NOT_FOUND", `봇을 찾을 수 없습니다: ${q}. relay blueprint bots로 확인하세요.`, 3, 404);
}

/** Relay 봇은 Relay 서버가 띄운다. 서버가 꺼져 있으면 줄에 서서 기다린다고 알린다. */
async function serverNote(config: ReturnType<typeof loadConfig>, target: BotTarget): Promise<string> {
  if (target.adapterId !== NATIVE_ADAPTER_ID) return "";
  return await runningDataDirectory(`http://127.0.0.1:${config.webPort}`) ? "" : "\nRelay 서버가 꺼져 있어 봇이 아직 시작하지 않았습니다. `relay web`을 켜면 이어서 시작합니다.";
}

const WORKFLOW_HELP = `작업 절차 문단: ${BLUEPRINT_WORKFLOWS.map((key) => `${key}(${BLUEPRINT_WORKFLOW_LABELS[key]})`).join(" | ")} — 새 설계도 기본값은 direct, 조회·전달 시에는 이번에만 적용`;
function workflowOf(raw: unknown): BlueprintWorkflow | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !(BLUEPRINT_WORKFLOWS as readonly string[]).includes(raw)) invalid(`--workflow: ${BLUEPRINT_WORKFLOWS.join(" | ")} 중 하나를 입력하세요.`);
  return raw as BlueprintWorkflow;
}
const collect = (value: string, list: string[]) => [...list, value];

export function blueprintCommands(program: Command, deps: { asciiJson: (value: unknown) => string; memoIndex?: (config: ReturnType<typeof loadConfig>) => Promise<MemoIndex> }) {
  const bp = program.command("blueprint [id]")
    .description("노드로 조립한 메모 설계도 조회·만들기·컴파일·봇 전달 (relay-blueprint 스킬 참고)")
    .option("--budget <tokens>", "토큰 한도 어림 (600~32000)")
    .option("--full", "ID 트리 외에 연결된 메모 본문까지 함께 포함")
    .option("--raw", "비밀번호·토큰처럼 보이는 값을 가리지 않음")
    .option("--workflow <mode>", WORKFLOW_HELP)
    .action(async (id: string | undefined, o: { budget?: string; full?: boolean; raw?: boolean; workflow?: string }, c: Command) => {
      if (!id) { process.stdout.write(c.helpInformation()); return; }
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const budget = o.budget !== undefined ? Number(o.budget) : undefined;
      if (budget !== undefined && (!Number.isInteger(budget) || budget < 600 || budget > 32000)) invalid("--budget: 600~32000 사이의 정수를 입력하세요.");
      const workflow = workflowOf(o.workflow);
      const { items } = await loadBlueprints(config);
      const found = resolveBlueprint(items, id);
      const shortId = shortBlueprintRefs(items.map((item) => item.id)).get(found.id) ?? found.id.slice(0, 8);
      const sources = await loadCompileSources(config);
      const compiled = compileBlueprint(found, sources, {
        shortId,
        ...(budget !== undefined ? { budget } : {}),
        ...(o.full ? { contentMode: "full" as const } : {}),
        ...(o.raw ? { raw: true } : {}),
        ...(workflow ? { workflow } : {}),
      });
      process.stdout.write(c.optsWithGlobals().json ? `${deps.asciiJson(compiled)}\n` : compiled.markdown);
    });

  bp.command("create")
    .description("설계도를 만듦: 목표 지시문과 메모·폴더·세션을 출력 노드에 이어 저장 (화면의 블루프린트 앱에서 이어서 고칠 수 있음)")
    .option("--title <title>", "설계도 제목")
    .option("--goal <text>", "작업 목표 지시문")
    .option("--goal-file <path>", "작업 목표 지시문을 파일에서 읽음 (-는 표준 입력)")
    .option("--must <id>", "필수 기준으로 이을 메모·폴더 ID (여러 번)", collect, [])
    .option("--context <id>", "참고 컨텍스트로 이을 메모·폴더 ID (여러 번)", collect, [])
    .option("--session <id>", "이을 작업 세션 ID (여러 번)", collect, [])
    .option("--project <name>", "프로젝트")
    .option("--slug <slug>", "짧은 이름 (영문 소문자·숫자·-·_)")
    .option("--description <text>", "설명")
    .option("--full", "전달할 때 메모 본문까지 포함 (기본은 계층 ID 트리)")
    .action(async (given: Record<string, unknown>, c: Command) => {
      // 윗 명령(blueprint)의 --workflow·--full·--project 옵션이 같은 이름의 값을 가져가므로 합쳐 읽는다.
      const o = { ...c.optsWithGlobals(), ...given } as { title?: string; goal?: string; goalFile?: string; must: string[]; context: string[]; session: string[];
        project?: string; slug?: string; description?: string; full?: boolean; workflow?: string; dataDir?: string; json?: boolean };
      const title = o.title?.trim();
      if (!title) invalid("--title: 설계도 제목을 입력하세요.");
      if (o.goal !== undefined && o.goalFile !== undefined) invalid("--goal과 --goal-file은 함께 쓸 수 없습니다.");
      let goal = o.goal ?? "";
      if (o.goalFile !== undefined) {
        try { goal = readFileSync(o.goalFile === "-" ? 0 : path.resolve(o.goalFile), "utf8").replace(/^\uFEFF/, ""); }
        catch { throw new RelayError("FILE_NOT_FOUND", `지시문 파일을 읽을 수 없습니다: ${o.goalFile}`, 3, 404); }
      }
      goal = goal.replace(/\r\n?/g, "\n").trim();
      if (!goal && !o.must.length && !o.context.length && !o.session.length) invalid("--goal(또는 --goal-file)이나 --must·--context·--session 가운데 하나는 주세요.");
      const workflow = workflowOf(o.workflow) ?? "direct";
      const config = loadConfig(o.dataDir);
      const { items } = await loadBlueprints(config);

      const makeId = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
      const outputId = makeId("n");
      const nodes: BlueprintNode[] = [];
      const edges: BlueprintEdge[] = [];
      // 자동 정렬은 같은 열의 노드를 y 순서로 세운다. 만든 순서(목표 → 필수 → 참고 → 세션)가 위에서 아래로 가게 y에 차례를 적어 둔다.
      const wire = (source: string, targetPort: string) => edges.push({ id: makeId("e"), source, sourcePort: "out", target: outputId, targetPort, order: edges.filter((edge) => edge.targetPort === targetPort).length });
      if (goal) {
        const id = makeId("n");
        nodes.push({ id, type: "prompt", x: 0, y: nodes.length, data: { kind: "goal", title: "작업 목표", text: goal } });
        wire(id, "directive");
      }
      const refs = [...o.must.map((raw) => ["must", raw] as const), ...o.context.map((raw) => ["context", raw] as const)];
      if (refs.length) {
        if (!deps.memoIndex) invalid("메모 색인을 열 수 없습니다.");
        const index = await deps.memoIndex(config);
        for (const [port, raw] of refs) {
          const item = index.resolve(raw);
          const id = makeId("n");
          nodes.push(item.kind === "folder"
            ? { id, type: "folder", x: 0, y: nodes.length, data: { sourceKind: "folder", target: item.id, recursive: true, sortBy: "tree", maxNotes: 30 } }
            : { id, type: "note", x: 0, y: nodes.length, data: { noteId: item.id, mode: "ref" } });
          wire(id, port);
        }
      }
      for (const raw of o.session) {
        const id = makeId("n");
        nodes.push({ id, type: "session", x: 0, y: nodes.length, data: { sessionId: raw.trim() } });
        wire(id, "sessions");
      }
      nodes.push({ id: outputId, type: "output", x: 0, y: 0, data: { budgetTokens: DEFAULT_BLUEPRINT_BUDGET, redactSecrets: true, deliveryStyle: "hybrid", contentMode: o.full ? "full" : "tree", workflow } });

      const now = Date.now();
      const created = parseBlueprint({
        id: makeId("bp"), slug: o.slug ?? null, title, description: o.description ?? "", project: o.project ?? "",
        // 화면에서는 캔버스 왼쪽에 「노드 추가」 팔레트가 떠 있다. 첫 열이 그 밑에 깔리지 않게 보기를 오른쪽으로 민다.
        graph: autoLayoutGraph({ version: 1, nodes, edges, viewport: { x: 120, y: 24, zoom: 1 } }), createdAt: now, updatedAt: now,
      }, "blueprint", now);
      if (created.slug && items.some((item) => item.slug?.toLowerCase() === created.slug)) throw new RelayError("CONFLICT", `이미 사용 중인 블루프린트 슬러그입니다: ${created.slug}`, 2, 409);

      let revision: number;
      if (config.mode === "remote") {
        revision = (await new RemoteClient(config).json<{ revision: number }>("/api/v1/blueprints", { upserts: [created], deletes: [] })).revision;
      } else {
        const db = openDatabase(config);
        try { revision = new BlueprintStore(db).apply({ upserts: [created], deletes: [] }).revision; } finally { db.close(); }
      }
      const shortId = shortBlueprintRefs([...items.map((item) => item.id), created.id]).get(created.id) ?? created.id.slice(0, 8);
      const ref = created.slug || shortId;
      const result = { schemaVersion: 1 as const, revision, shortId, referenceLine: blueprintReference(created, shortId), cliCommand: `relay blueprint ${ref}`, item: created };
      process.stdout.write(o.json ? `${deps.asciiJson(result)}\n` : [
        `블루프린트를 만들었습니다: ${blueprintLabel(created)} · ID: ${ref}`,
        `- 구성: 노드 ${created.graph.nodes.length}개 · 선 ${created.graph.edges.length}개 · 작업 절차: ${BLUEPRINT_WORKFLOW_LABELS[workflow]}`,
        `- 읽기: relay blueprint ${ref}`,
        `- 전달: relay blueprint send ${ref} --bot <이름|ID>`,
        "",
      ].join("\n"));
    });

  bp.command("list")
    .description("저장된 블루프린트 목록")
    .option("--project <name>", "프로젝트로 좁힘")
    .action(async (o: { project?: string }, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const { items, revision } = await loadBlueprints(config);
      const filtered = o.project ? items.filter((item) => item.project.toLowerCase() === o.project!.toLowerCase()) : items;
      const result = { schemaVersion: 1 as const, revision, total: filtered.length, items: filtered };
      process.stdout.write(c.optsWithGlobals().json ? `${deps.asciiJson(result)}\n` : `${listText(filtered)}\n`);
    });

  bp.command("inspect <id>")
    .description("블루프린트의 노드·연결·참조 메모 구조 확인")
    .action(async (id: string, _o, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const { items } = await loadBlueprints(config);
      const found = resolveBlueprint(items, id);
      const shortId = shortBlueprintRefs(items.map((item) => item.id)).get(found.id) ?? found.id.slice(0, 8);
      const result = { schemaVersion: 1 as const, shortId, referenceLine: blueprintReference(found, shortId), item: found };
      process.stdout.write(c.optsWithGlobals().json ? `${deps.asciiJson(result)}\n` : `${inspectText(found, shortId)}\n`);
    });

  bp.command("link <id>")
    .description("봇이나 채팅창에 붙여 넣을 블루프린트 참조 문구 출력")
    .action(async (id: string, _o, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const { items } = await loadBlueprints(config);
      const found = resolveBlueprint(items, id);
      const shortId = shortBlueprintRefs(items.map((item) => item.id)).get(found.id) ?? found.id.slice(0, 8);
      const referenceLine = blueprintReference(found, shortId);
      const ref = found.slug || shortId;
      const result = { schemaVersion: 1 as const, id: found.id, shortId, slug: found.slug, referenceLine, cliCommand: `relay blueprint ${ref}` };
      process.stdout.write(c.optsWithGlobals().json ? `${deps.asciiJson(result)}\n` : `${referenceLine}\n`);
    });

  bp.command("bots")
    .description("전달 가능한 봇 목록과 어댑터 상태 조회")
    .option("--adapter <id>", "특정 어댑터만 (orca | webhook 등)")
    .action(async (o: { adapter?: string }, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      let data: BotListResponse;
      if (config.mode === "remote") {
        data = await new RemoteClient(config).json<BotListResponse>("/api/v1/bots");
      } else {
        const db = openDatabase(config, true);
        try { data = await makeRegistry(config, new BlueprintStore(db), createNativeBots(config, db, { launch: false })).list(true); } finally { db.close(); }
      }
      if (o.adapter) {
        data = {
          ...data,
          adapters: data.adapters.filter((a) => a.id === o.adapter),
          items: data.items.filter((b) => b.adapterId === o.adapter),
        };
      }
      process.stdout.write(c.optsWithGlobals().json ? `${deps.asciiJson(data)}\n` : `${botsText(data)}\n`);
    });

  bp.command("deliveries [id]")
    .description("봇 전달 기록: 전달 ID·상태·대상 봇 (ID·슬러그를 주면 그 블루프린트의 전달만). 받은 일의 회신할 전달 ID를 다시 찾을 때 씀")
    .option("--state <states>", `상태로 좁힘, 쉼표로 여럿: ${DELIVERY_STATES.join(" | ")}`)
    .option("--limit <n>", "표시 건수 (1~200, 기본 20)")
    .action(async (id: string | undefined, o: { state?: string; limit?: string }, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const limit = o.limit !== undefined ? Number(o.limit) : 20;
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) invalid("--limit: 1~200 사이의 정수를 입력하세요.");
      const states = o.state?.split(",").map((value) => value.trim()).filter(Boolean) as DeliveryState[] | undefined;
      if (states?.some((value) => !(DELIVERY_STATES as readonly string[]).includes(value))) invalid(`--state: ${DELIVERY_STATES.join(" | ")} 중에서 쉼표로 적으세요.`);
      const blueprint = id !== undefined ? resolveBlueprint((await loadBlueprints(config)).items, id) : null;
      const items = await loadDeliveries(config, { ...(blueprint ? { blueprintId: blueprint.id } : {}), ...(states?.length ? { states } : {}), limit });
      if (c.optsWithGlobals().json) return void process.stdout.write(`${deps.asciiJson({ schemaVersion: 1, blueprint: blueprint ? { id: blueprint.id, slug: blueprint.slug } : null, items })}\n`);
      const scope = blueprint ? ` · 블루프린트 ${blueprint.slug || blueprint.id}` : "";
      if (!items.length) return void process.stdout.write(`전달 기록이 없습니다${scope}.\n`);
      const open = (state: DeliveryState) => state === "sent" || state === "working" || state === "waiting";
      process.stdout.write(`${[`전달 기록 ${items.length}건${scope}`, "", ...items.map((item) => {
        const replies = item.replies.filter((reply) => reply.from === "bot").length;
        return `- ${item.id} · ${DELIVERY_STATE_LABELS[item.state]} · ${item.targetName} · ${formatTime(item.createdAt)}${blueprint ? "" : ` · ${item.blueprintTitle}`}${replies ? ` · 회신 ${replies}건` : ""}${open(item.state) ? `\n  회신: relay inbox reply ${item.id} --stdin` : ""}`;
      })].join("\n")}\n`);
    });

  bp.command("send <id>")
    .description("조립된 블루프린트를 선택한 봇에 전달")
    .requiredOption("--bot <target>", "대상 봇 이름 또는 ID (relay blueprint bots 참고)")
    .option("--adapter <id>", "봇 어댑터 (orca | webhook 등)")
    .option("--chat <chat>", "Orca 봇 채팅: new(기본) | home | <chatId>")
    .option("--type <type>", "Orca 전달 유형: handoff(기본) | question")
    .option("--style <style>", "전달 방식: link | hybrid(기본) | inline")
    .option("--subject <text>", "전달 제목 (생략 시 블루프린트 제목)")
    .option("--note <text>", "봇에게 덧붙일 추가 지시 한 줄")
    .option("--budget <tokens>", "토큰 한도 어림 (600~32000)")
    .option("--raw", "비밀 가림 해제")
    .action(async (id: string, given: { bot: string; adapter?: string; chat?: string; type?: string; style?: string; subject?: string; note?: string; budget?: string; raw?: boolean }, c: Command) => {
      // 윗 명령(blueprint)의 --budget·--raw·--workflow가 같은 이름의 값을 가져가므로 합쳐 읽는다.
      const o = { ...c.optsWithGlobals(), ...given } as typeof given & { workflow?: string };
      const workflow = workflowOf(o.workflow);
      const config = loadConfig(c.optsWithGlobals().dataDir);
      if (o.style && !(DELIVERY_STYLES as readonly string[]).includes(o.style)) invalid(`--style: ${DELIVERY_STYLES.join(" | ")} 중 하나를 입력하세요.`);
      if (o.type && o.type !== "handoff" && o.type !== "question") invalid("--type: handoff | question 중 하나를 입력하세요.");
      const budget = o.budget !== undefined ? Number(o.budget) : undefined;
      if (budget !== undefined && (!Number.isInteger(budget) || budget < 600 || budget > 32000)) invalid("--budget: 600~32000 사이의 정수를 입력하세요.");

      await checkSendable(config, id);

      // 작업 절차 덮어쓰기는 전달 기록에도 남긴다(다른 기기가 같은 설정으로 다시 컴파일한다).
      const options: Record<string, unknown> = { ...(o.chat ? { chat: o.chat } : {}), ...(o.type ? { type: o.type } : {}), ...(workflow ? { workflow } : {}) };

      if (config.mode === "remote") {
        const client = new RemoteClient(config, 30_000);
        const bots = await client.json<BotListResponse>("/api/v1/bots");
        const target = findBot(bots.items, o.bot, o.adapter);
        const payload = {
          target: { adapterId: target.adapterId, targetId: target.id, deviceId: target.deviceId, label: target.name, options },
          ...(o.subject ? { subject: o.subject } : {}),
          ...(o.note ? { extraNote: o.note } : {}),
          ...(o.style ? { deliveryStyle: o.style as DeliveryStyle } : {}),
          ...(budget !== undefined ? { budget } : {}),
          ...(o.raw ? { raw: true } : {}),
          ...(workflow ? { workflow } : {}),
          options,
        };
        const sent = await client.json<{ delivery: BotDelivery; compiled: CompiledBlueprint }>(`/api/v1/blueprints/${encodeURIComponent(id)}/deliver`, payload);
        const res = { ...sent };
        // 이 PC의 Relay 봇이면 다른 기기의 요청이 아니므로 여기서 바로 넘긴다.
        if (target.adapterId === NATIVE_ADAPTER_ID && target.deviceId === config.remote?.deviceId && res.delivery.state === "requested") {
          res.delivery = await withNativeBots(config, true, (native) => deliverHere(client, makeRegistry(config, undefined, native), res.delivery, res.compiled));
        }
        const d = res.delivery;
        const note = await serverNote(config, target);
        process.stdout.write(c.optsWithGlobals().json
          ? `${deps.asciiJson(res)}\n`
          : `[${DELIVERY_STATE_LABELS[d.state as keyof typeof DELIVERY_STATE_LABELS] ?? d.state}] ${d.targetName} · 전달 ID: ${d.id}${d.summary ? `\n${d.summary}` : ""}${d.error ? `\n오류: ${d.error}` : note}\n`);
        return;
      }

      const db = openDatabase(config);
      try {
        const store = new BlueprintStore(db);
        const registry = makeRegistry(config, store, createNativeBots(config, db, { launch: false }));
        const bots = await registry.list(true);
        const target = findBot(bots.items, o.bot, o.adapter);
        const list = store.list().items;
        const found = resolveBlueprint(list, id);
        const shortId = shortBlueprintRefs(list.map((item) => item.id)).get(found.id) ?? found.id.slice(0, 8);
        const notes = new NoteStore(db).list().items;
        const sessions = new SessionRepository(db).rows("", [], 200, 0);
        const outputNode = found.graph.nodes.find((n) => n.type === "output");
        const style: DeliveryStyle = (o.style as DeliveryStyle | undefined) ?? (outputNode?.type === "output" ? outputNode.data.deliveryStyle : target.defaultDeliveryStyle);
        const compiled = compileBlueprint(found, { notes, sessions }, {
          shortId,
          ...(budget !== undefined ? { budget } : {}),
          ...(o.raw ? { raw: true } : {}),
          ...(style === "inline" ? { contentMode: "full" as const } : {}),
          ...(workflow ? { workflow } : {}),
        });
        const subject = o.subject || blueprintLabel(found);
        const deliveryId = `dlv_${crypto.randomUUID()}`;
        store.createDelivery({
          id: deliveryId, blueprintId: found.id, blueprintTitle: blueprintLabel(found), compiledHash: compiled.compiledHash,
          deliveryStyle: style, adapterId: target.adapterId, targetId: target.id, targetName: target.name, deviceId: target.deviceId,
          subject, extraNote: o.note ?? "", options, state: "requested", externalRef: null, summary: null, error: null, replies: [],
        });
        const receipt = await registry.deliver({
          deliveryId, blueprintId: found.id, blueprintTitle: blueprintLabel(found),
          target: { adapterId: target.adapterId, targetId: target.id, deviceId: target.deviceId, label: target.name, options },
          subject, extraNote: o.note ?? "", deliveryStyle: style, compiled, options,
        });
        const updated = store.updateDelivery(deliveryId, receipt);
        const out = { schemaVersion: 1 as const, delivery: updated, compiled };
        process.stdout.write(c.optsWithGlobals().json
          ? `${deps.asciiJson(out)}\n`
          : `[${DELIVERY_STATE_LABELS[updated.state]}] ${updated.targetName} · 전달 ID: ${updated.id}${updated.summary ? `\n${updated.summary}` : ""}${updated.error ? `\n오류: ${updated.error}` : await serverNote(config, target)}\n`);
        if (updated.state === "failed") process.exitCode = 1;
      } finally { db.close(); }
    });

  bp.command("export <file>")
    .description("모든 블루프린트를 JSON 파일로 내보냄")
    .action(async (file: string, _o, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const { items } = await loadBlueprints(config);
      const target = path.resolve(file);
      const data = { format: "relay-blueprints" as const, schemaVersion: 1 as const, exportedAt: new Date().toISOString(), items };
      writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`, "utf8");
      const result = { schemaVersion: 1 as const, path: target, count: items.length };
      process.stdout.write(c.optsWithGlobals().json ? `${deps.asciiJson(result)}\n` : `블루프린트 ${items.length}개를 내보냈습니다: ${target}\n`);
    });

  bp.command("import <file>")
    .description("내보낸 JSON 파일의 블루프린트를 합침")
    .action(async (file: string, _o, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const raw = JSON.parse(readFileSync(path.resolve(file), "utf8")) as unknown;
      const incoming = parseBlueprintExport(raw), guard = turnGuard(config);
      if (guard) guard.batch("blueprint", (await readBlueprints(config)).items, { upserts: incoming, deletes: [] });
      if (config.mode === "remote") {
        const res = await new RemoteClient(config).json<{ revision: number }>("/api/v1/blueprints", { upserts: incoming, deletes: [] });
        const result = { schemaVersion: 1 as const, revision: res.revision, imported: incoming.length };
        process.stdout.write(c.optsWithGlobals().json ? `${deps.asciiJson(result)}\n` : `블루프린트 ${incoming.length}개를 가져왔습니다.\n`);
        return;
      }
      const db = openDatabase(config);
      try {
        const result = new BlueprintStore(db).merge(incoming);
        process.stdout.write(c.optsWithGlobals().json ? `${deps.asciiJson(result)}\n` : `블루프린트를 가져왔습니다: 추가 ${result.added} · 갱신 ${result.updated} · 그대로 ${result.kept}\n`);
      } finally { db.close(); }
    });
}

async function readInboxBody(o: { body?: string; file?: string; stdin?: boolean }): Promise<string> {
  if (o.file) {
    try { return readFileSync(path.resolve(o.file), "utf8").trim(); }
    catch { throw new RelayError("FILE_NOT_FOUND", `본문 파일을 읽을 수 없습니다: ${o.file}`, 3, 404); }
  }
  if (typeof o.body === "string" && o.body.trim()) return o.body.trim();
  if (o.stdin || !process.stdin.isTTY) {
    const raw = (await Bun.stdin.text()).trim();
    if (raw) return raw;
  }
  invalid("본문이 비어 있습니다. --body \"...\", --file <경로>, 또는 --stdin(파이프 입력)으로 내용을 넘기세요.");
}

function inboxListText(data: InboxListResponse): string {
  if (!data.items.length) return "수신함에 도착한 메시지가 없습니다.";
  const lines = [`Relay 수신함 · ${data.items.length}건 (안 읽음 ${data.unreadCount}건)`, ""];
  for (const msg of data.items) {
    const unread = msg.readAt === null ? "●" : "○";
    const state = INBOX_STATE_LABELS[msg.state] ?? msg.state;
    const preview = msg.body.replace(/\s+/g, " ").trim().slice(0, 72);
    const shortId = msg.id.slice(0, 12);
    lines.push(`${unread} [${state}] ${msg.senderName || "봇"} · ${msg.subject || msg.blueprintTitle || "봇 응답"} (${formatTime(msg.createdAt)}) · ID: ${shortId}`);
    if (preview) lines.push(`    ${preview}${msg.body.length > 72 ? "…" : ""}`);
  }
  lines.push("", "전문 읽기: relay inbox show <ID>", "모두 읽음: relay inbox read --all");
  return lines.join("\n");
}

function inboxDetailText(msg: InboxMessage): string {
  const lines = [
    `# ${msg.subject || msg.blueprintTitle || "봇 응답"}`,
    "",
    `- ID: ${msg.id}`,
    `- 보낸이: ${msg.senderName || "봇"}${msg.adapterId ? ` (${msg.adapterId})` : ""}`,
    `- 상태: ${INBOX_STATE_LABELS[msg.state] ?? msg.state} · ${msg.readAt ? "읽음" : "안 읽음"}`,
    `- 시각: ${formatTime(msg.createdAt)}`,
    ...(msg.blueprintTitle ? [`- 설계도: ${msg.blueprintTitle}${msg.blueprintId ? ` (${msg.blueprintId.slice(0, 8)})` : ""}`] : []),
    ...(msg.deliveryId ? [`- 전달 ID: ${msg.deliveryId}`] : []),
    "",
    msg.body,
  ];
  return `${lines.join("\n")}\n`;
}

/** `relay inbox` 명령: 봇·에이전트가 작업 결과를 Relay 수신함으로 돌려보내고, 사용자가 조회·읽음 처리한다. */
export function inboxCommands(program: Command, deps: { asciiJson: (value: unknown) => string }) {
  async function listAction(o: { unread?: boolean; delivery?: string; blueprint?: string; limit?: string }, c: Command) {
    const config = loadConfig(c.optsWithGlobals().dataDir);
    const limit = o.limit !== undefined ? Number(o.limit) : 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) invalid("--limit: 1~200 사이의 정수를 입력하세요.");
    const data = await loadInbox(config, { ...(o.unread ? { unreadOnly: true } : {}), ...(o.delivery ? { deliveryId: o.delivery } : {}), ...(o.blueprint ? { blueprintId: o.blueprint } : {}), limit });
    process.stdout.write(c.optsWithGlobals().json ? `${deps.asciiJson(data)}\n` : `${inboxListText(data)}\n`);
  }

  async function postInbox(
    c: Command,
    payload: {
      deliveryId?: string;
      blueprintId?: string;
      senderName?: string;
      subject?: string;
      body: string;
      state?: InboxState;
    },
  ) {
    const parsed = parseInboxInput(payload);
    const config = loadConfig(c.optsWithGlobals().dataDir);
    let result: { schemaVersion: 1; item: InboxMessage; delivery?: BotDelivery | null };
    if (config.mode === "remote") {
      result = await new RemoteClient(config, 30_000).json<{ schemaVersion: 1; item: InboxMessage; delivery?: BotDelivery | null }>("/api/v1/inbox", parsed);
    } else {
      const db = openDatabase(config);
      try {
        const created = new BlueprintStore(db).createInboxMessage(parsed);
        result = { schemaVersion: 1, item: created.item, ...(created.delivery ? { delivery: created.delivery } : {}) };
      } finally { db.close(); }
    }
    const item = result.item;
    process.stdout.write(c.optsWithGlobals().json
      ? `${deps.asciiJson(result)}\n`
      : `Relay 수신함에 저장했습니다 (${INBOX_STATE_LABELS[item.state] ?? item.state}) · ID: ${item.id}${item.deliveryId ? ` · 전달: ${item.deliveryId}` : ""}\n`);
  }

  const inbox = program.command("inbox")
    .description("봇·에이전트 작업 결과 수신함 조회 및 결과 회신 (`relay inbox reply <deliveryId>`)")
    .option("--unread", "안 읽은 메시지만 표시")
    .option("--delivery <id>", "특정 전달 ID의 회신만 표시")
    .option("--blueprint <id>", "특정 블루프린트의 회신만 표시")
    .option("--limit <n>", "표시 건수 (1~200, 기본 50)")
    .action((o, c: Command) => listAction(o, c));

  inbox.command("list")
    .description("수신함 메시지 목록 조회")
    .option("--unread", "안 읽은 메시지만 표시")
    .option("--delivery <id>", "특정 전달 ID의 회신만 표시")
    .option("--blueprint <id>", "특정 블루프린트의 회신만 표시")
    .option("--limit <n>", "표시 건수 (1~200, 기본 50)")
    .action((o, c: Command) => listAction(o, c));

  inbox.command("show <id>")
    .description("수신함 메시지 전문 읽기")
    .option("--mark-read", "읽으면서 읽음 처리")
    .action(async (id: string, o: { markRead?: boolean }, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      let item: InboxMessage;
      if (config.mode === "remote") {
        const client = new RemoteClient(config);
        item = (await client.json<{ item: InboxMessage }>(`/api/v1/inbox/${encodeURIComponent(id)}`)).item;
        if (o.markRead && item.readAt === null) {
          await client.json("/api/v1/inbox/read", { ids: [item.id], read: true });
          item = { ...item, readAt: Date.now() };
        }
      } else {
        const db = openDatabase(config, !o.markRead);
        try {
          const store = new BlueprintStore(db);
          const found = store.getInboxMessage(id);
          if (!found) throw new RelayError("NOT_FOUND", `수신함 메시지를 찾을 수 없습니다: ${id}`, 3, 404);
          if (o.markRead && found.readAt === null) {
            store.markInboxRead({ ids: [found.id], read: true });
            item = store.getInboxMessage(found.id) ?? found;
          } else {
            item = found;
          }
        } finally { db.close(); }
      }
      if (!aboutSeen(turnGuard(config), [item]).length) throw new RelayError("NOT_FOUND", `수신함 메시지를 찾을 수 없습니다: ${id}`, 3, 404);
      process.stdout.write(c.optsWithGlobals().json ? `${deps.asciiJson({ schemaVersion: 1, item })}\n` : inboxDetailText(item));
    });

  inbox.command("reply <deliveryId>")
    .description("블루프린트 전달(deliveryId)에 대한 봇 작업 결과를 Relay 수신함으로 회신")
    .option("--body <text>", "회신 본문 (Markdown)")
    .option("--file <path>", "회신 본문을 파일에서 읽음")
    .option("--stdin", "표준 입력(stdin)에서 Markdown 본문을 읽음")
    .option("--subject <title>", "메시지 제목 (생략 시 전달 제목 사용)")
    .option("--sender <name>", "보낸이 이름 (생략 시 대상 봇 이름 사용)")
    .option("--state <state>", `진행 상태: ${INBOX_STATES.join(" | ")} (기본 finished)`)
    .action(async (deliveryId: string, o: { body?: string; file?: string; stdin?: boolean; subject?: string; sender?: string; state?: string }, c: Command) => {
      if (o.state && !(INBOX_STATES as readonly string[]).includes(o.state)) invalid(`--state: ${INBOX_STATES.join(" | ")} 중 하나를 입력하세요.`);
      const body = await readInboxBody(o);
      await postInbox(c, {
        deliveryId: normalizeDeliveryId(deliveryId),
        ...(o.subject ? { subject: o.subject } : {}),
        ...(o.sender ? { senderName: o.sender } : {}),
        body,
        state: (o.state as InboxState | undefined) ?? "finished",
      });
    });

  inbox.command("send")
    .description("독립 알림·보고 메시지를 Relay 수신함으로 전송")
    .option("--body <text>", "메시지 본문 (Markdown)")
    .option("--file <path>", "메시지 본문을 파일에서 읽음")
    .option("--stdin", "표준 입력(stdin)에서 본문을 읽음")
    .option("--subject <title>", "메시지 제목")
    .option("--from <name>", "보낸이 이름 (예: AGY 봇)")
    .option("--delivery <id>", "연결할 전달 ID")
    .option("--blueprint <id>", "연결할 블루프린트 ID 또는 슬러그")
    .option("--state <state>", `상태: ${INBOX_STATES.join(" | ")} (기본 finished)`)
    .action(async (o: { body?: string; file?: string; stdin?: boolean; subject?: string; from?: string; delivery?: string; blueprint?: string; state?: string }, c: Command) => {
      if (o.state && !(INBOX_STATES as readonly string[]).includes(o.state)) invalid(`--state: ${INBOX_STATES.join(" | ")} 중 하나를 입력하세요.`);
      const body = await readInboxBody(o);
      await postInbox(c, {
        ...(o.delivery ? { deliveryId: normalizeDeliveryId(o.delivery) } : {}),
        ...(o.blueprint ? { blueprintId: o.blueprint } : {}),
        ...(o.from ? { senderName: o.from } : {}),
        ...(o.subject ? { subject: o.subject } : {}),
        body,
        state: (o.state as InboxState | undefined) ?? "finished",
      });
    });

  inbox.command("read [id]")
    .description("수신함 메시지를 읽음(또는 --unread로 안 읽음) 처리")
    .option("--all", "수신함의 모든 메시지를 처리")
    .option("--unread", "안 읽음으로 되돌림")
    .action(async (id: string | undefined, o: { all?: boolean; unread?: boolean }, c: Command) => {
      if (!o.all && !id) invalid("메시지 ID 또는 --all을 지정하세요.");
      const read = !o.unread;
      const config = loadConfig(c.optsWithGlobals().dataDir);
      let res: { unreadCount: number };
      if (config.mode === "remote") {
        const client = new RemoteClient(config);
        let targetId = id;
        if (targetId && !o.all) {
          const found = await client.json<{ item: InboxMessage }>(`/api/v1/inbox/${encodeURIComponent(targetId)}`);
          targetId = found.item.id;
        }
        res = await client.json<{ unreadCount: number }>("/api/v1/inbox/read", o.all ? { all: true, read } : { ids: [targetId!], read });
      } else {
        const db = openDatabase(config);
        try {
          const store = new BlueprintStore(db);
          if (o.all) {
            res = store.markInboxRead({ all: true, read });
          } else {
            const found = store.getInboxMessage(id!);
            if (!found) throw new RelayError("NOT_FOUND", `수신함 메시지를 찾을 수 없습니다: ${id}`, 3, 404);
            res = store.markInboxRead({ ids: [found.id], read });
          }
        } finally { db.close(); }
      }
      process.stdout.write(c.optsWithGlobals().json
        ? `${deps.asciiJson({ schemaVersion: 1, ...res })}\n`
        : `${read ? "읽음" : "안 읽음"} 처리했습니다. 남은 안 읽음: ${res.unreadCount}건\n`);
    });

  inbox.command("delete <id>")
    .description("수신함 메시지 삭제")
    .action(async (id: string, _o, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      let res: { deleted: boolean; unreadCount: number };
      if (config.mode === "remote") {
        res = await new RemoteClient(config).json<{ deleted: boolean; unreadCount: number }>(`/api/v1/inbox/${encodeURIComponent(id)}/delete`, {});
      } else {
        const db = openDatabase(config);
        try { res = new BlueprintStore(db).deleteInboxMessage(id); } finally { db.close(); }
      }
      process.stdout.write(c.optsWithGlobals().json
        ? `${deps.asciiJson({ schemaVersion: 1, ...res })}\n`
        : (res.deleted ? `수신함 메시지를 삭제했습니다. 남은 안 읽음: ${res.unreadCount}건\n` : `삭제할 메시지를 찾지 못했습니다: ${id}\n`));
    });
}
