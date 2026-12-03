import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import {
  blueprintLabel, blueprintReference, BOT_STATUS_LABELS, compileBlueprint, DELIVERY_STATE_LABELS, DELIVERY_STYLES,
  parseBlueprintExport, resolveBlueprint, shortBlueprintRefs,
  type Blueprint, type BlueprintList, type BotListResponse, type BotTarget, type CompileSources, type DeliveryStyle,
  type NoteItem, type NoteList, type Session,
} from "@relay/core";
import { loadConfig } from "../config";
import { openDatabase } from "../db/database";
import { invalid, RelayError } from "../errors";
import { NoteStore } from "../notes/notes.store";
import { semanticLinks } from "../notes/embed-cli";
import { RemoteClient } from "../remote/client";
import { RemoteSessions } from "../remote/sessions";
import { SessionRepository } from "../session/session.repository";
import { BlueprintStore } from "./blueprint.store";
import { BotRegistry } from "../bots/registry";
import { OrcaBotAdapter } from "../bots/orca.adapter";
import { WebhookBotAdapter } from "../bots/webhook.adapter";

const pad = (n: number) => String(n).padStart(2, "0");
const formatTime = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function makeRegistry(config: ReturnType<typeof loadConfig>, store?: BlueprintStore) {
  const adapters = [
    new OrcaBotAdapter({ config: config.bots?.orca, deviceId: config.remote?.deviceId ?? "local", deviceName: config.remote?.deviceName }),
    ...(store ? [new WebhookBotAdapter(store)] : []),
  ];
  return new BotRegistry(adapters, () => store?.listProfiles() ?? []);
}

async function loadBlueprints(config: ReturnType<typeof loadConfig>): Promise<{ items: Blueprint[]; revision: number }> {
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

async function loadCompileSources(config: ReturnType<typeof loadConfig>): Promise<CompileSources> {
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
      : node.type === "output" ? `budget=${node.data.budgetTokens} style=${node.data.deliveryStyle}`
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

export function blueprintCommands(program: Command, deps: { asciiJson: (value: unknown) => string }) {
  const bp = program.command("blueprint [id]")
    .description("노드로 조립한 메모 설계도 조회·컴파일·봇 전달 (relay-blueprint 스킬 참고)")
    .option("--budget <tokens>", "토큰 한도 어림 (600~32000)")
    .option("--full", "ID 트리 외에 연결된 메모 본문까지 함께 포함")
    .option("--raw", "비밀번호·토큰처럼 보이는 값을 가리지 않음")
    .action(async (id: string | undefined, o: { budget?: string; full?: boolean; raw?: boolean }, c: Command) => {
      if (!id) { process.stdout.write(c.helpInformation()); return; }
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const budget = o.budget !== undefined ? Number(o.budget) : undefined;
      if (budget !== undefined && (!Number.isInteger(budget) || budget < 600 || budget > 32000)) invalid("--budget: 600~32000 사이의 정수를 입력하세요.");
      const { items } = await loadBlueprints(config);
      const found = resolveBlueprint(items, id);
      const shortId = shortBlueprintRefs(items.map((item) => item.id)).get(found.id) ?? found.id.slice(0, 8);
      const sources = await loadCompileSources(config);
      const compiled = compileBlueprint(found, sources, {
        shortId,
        ...(budget !== undefined ? { budget } : {}),
        ...(o.full ? { contentMode: "full" as const } : {}),
        ...(o.raw ? { raw: true } : {}),
      });
      process.stdout.write(c.optsWithGlobals().json ? `${deps.asciiJson(compiled)}\n` : compiled.markdown);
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
        try { data = await makeRegistry(config, new BlueprintStore(db)).list(true); } finally { db.close(); }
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
    .action(async (id: string, o: { bot: string; adapter?: string; chat?: string; type?: string; style?: string; subject?: string; note?: string; budget?: string; raw?: boolean }, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      if (o.style && !(DELIVERY_STYLES as readonly string[]).includes(o.style)) invalid(`--style: ${DELIVERY_STYLES.join(" | ")} 중 하나를 입력하세요.`);
      if (o.type && o.type !== "handoff" && o.type !== "question") invalid("--type: handoff | question 중 하나를 입력하세요.");
      const budget = o.budget !== undefined ? Number(o.budget) : undefined;
      if (budget !== undefined && (!Number.isInteger(budget) || budget < 600 || budget > 32000)) invalid("--budget: 600~32000 사이의 정수를 입력하세요.");

      const options: Record<string, unknown> = { ...(o.chat ? { chat: o.chat } : {}), ...(o.type ? { type: o.type } : {}) };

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
          options,
        };
        const res = await client.json<{ delivery: { id: string; state: string; targetName: string; summary: string | null; error: string | null } }>(`/api/v1/blueprints/${encodeURIComponent(id)}/deliver`, payload);
        const d = res.delivery;
        process.stdout.write(c.optsWithGlobals().json
          ? `${deps.asciiJson(res)}\n`
          : `[${DELIVERY_STATE_LABELS[d.state as keyof typeof DELIVERY_STATE_LABELS] ?? d.state}] ${d.targetName} · 전달 ID: ${d.id}${d.summary ? `\n${d.summary}` : ""}${d.error ? `\n오류: ${d.error}` : ""}\n`);
        return;
      }

      const db = openDatabase(config);
      try {
        const store = new BlueprintStore(db);
        const registry = makeRegistry(config, store);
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
          : `[${DELIVERY_STATE_LABELS[updated.state]}] ${updated.targetName} · 전달 ID: ${updated.id}${updated.summary ? `\n${updated.summary}` : ""}${updated.error ? `\n오류: ${updated.error}` : ""}\n`);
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
      const incoming = parseBlueprintExport(raw);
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
