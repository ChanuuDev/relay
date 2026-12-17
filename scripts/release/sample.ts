import { createHash } from "node:crypto";

/* 실행 중인 API에 예시 자료를 넣고(fill) 화면과 CLI가 읽는 것을 모두 읽어(crawl) 견준다(differences).
   옛 버전이 만든 자료를 새 버전이 그대로 보여 주는지, 되돌린 옛 버전이 다시 읽는지 볼 때 쓴다(compat.ts). 실제 자료는 여기 들어오지 않는다. */

export class Api {
  deviceId = "";
  constructor(readonly url: string, readonly token: string) {}
  async call(method: string, route: string, body?: unknown): Promise<{ status: number; type: string; text: string; bytes: Uint8Array }> {
    const response = await fetch(this.url + route, { method, headers: { Authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(this.deviceId ? { "x-relay-device": this.deviceId } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60_000) });
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { status: response.status, type: response.headers.get("content-type") ?? "", bytes, get text() { return new TextDecoder().decode(bytes); } };
  }
  async get<T = any>(route: string): Promise<T> {
    const out = await this.call("GET", route);
    if (out.status !== 200) throw new Error(`GET ${route} → ${out.status} ${out.text.slice(0, 200)}`);
    return JSON.parse(out.text) as T;
  }
  async post<T = any>(route: string, body: unknown): Promise<T> {
    const out = await this.call("POST", route, body);
    if (out.status >= 300) throw new Error(`POST ${route} → ${out.status} ${out.text.slice(0, 300)}`);
    return JSON.parse(out.text) as T;
  }
}

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1").toString("base64");
export const BOTS = [{ id: "bot_aaaaaaaaaaaa", name: "기획 봇", engine: "claude" }, { id: "bot_bbbbbbbbbbbb", name: "개발 봇", engine: "codex" }, { id: "bot_cccccccccccc", name: "검토 봇", engine: "claude" }] as const;
const hex = (text: string) => createHash("md5").update(text).digest("hex");
const engines = ["claude", "codex", "grok", "antigravity"].map((engine) => ({ engine, available: true, live: engine === "claude", canAsk: engine === "claude", accountStatus: engine === "antigravity" ? "unknown" : "ready",
  accountScope: engine === "antigravity" ? null : hex(`acct-${engine}`), policyDigest: hex(`policy-${engine}`), workspaceScope: hex(`space-${engine}`), notes: [] }));
let serial = 0;
const requestId = () => `req-sample-${String(serial += 1).padStart(4, "0")}`;

/** 기다리는 봇 차례를 모두 집어 답을 적는다. 봇이 있는 PC 노릇이다. */
export async function answer(api: Api, text: (botId: string) => string) {
  for (;;) {
    const { plan } = await api.post<{ plan: any }>("/api/v1/execution/claim", { waitMs: 0 });
    if (!plan) return;
    const ref = { threadId: plan.threadId, turnId: plan.turnId, runId: plan.runId, generation: plan.generation };
    const session = plan.session && { key: plan.session.key, accountScope: plan.accountScope, workspaceScope: plan.workspaceScope, verified: true }, model = `${plan.engine}-model`;
    await api.post("/api/v1/execution/start", ref);
    await api.post("/api/v1/execution/events", { ...ref, seq: 1, event: { kind: "accepted", model, session } });
    await api.post("/api/v1/execution/events", { ...ref, seq: 2, event: { kind: "settled", state: "done", accepted: true, text: text(plan.botId), activity: { tools: 1, notes: [], errors: [], steps: [{ kind: "tool", name: "Read", state: "done" }] },
      error: null, model, session, attempt: 1, turns: 1, costUsd: null, usage: null, cliVersion: null, apiKeySource: null, rate: null } });
  }
}

/** 앱마다 대표적인 자료: 이어받은 세션, 깊은 폴더와 그림·PDF, 업무·일정·설계도, 긴 대화, 안건이 있는 방. round를 달리하면 다른 자료를 더한다. */
export async function fill(api: Api, round = 1) {
  const key = (name: string) => `${name}-${round}`, now = Date.now();
  const device = await api.post("/api/v1/devices/register", { name: "시험 PC", platform: "win32" });
  api.deviceId = device.device?.id ?? device.id;
  const root = { provider: "openai", agent: "codex", sessionId: key("session-root"), sessionName: "첫 작업", cwd: "C:/work/project", summary: "첫 요약\n\n- 변경: src/a.ts\n- 남은 일: 검증" };
  await api.post("/api/v1/sessions", root);
  for (let index = 1; index <= 12; index++) await api.post("/api/v1/sessions/update", { provider: "openai", providerSessionId: root.sessionId, summary: `${index}번째 갱신 「따옴표」 & <꺾쇠>`, status: index % 2 ? "working" : "blocked" });
  await api.post("/api/v1/sessions/continue", { parent: { provider: "openai", providerSessionId: root.sessionId }, provider: "anthropic", agent: "claude-code", sessionId: key("session-child"), sessionName: "이어받은 작업", cwd: "C:/work/project", summary: "이어서" });

  const image = await api.post("/api/v1/notes/images", { data: PNG }), pdf = await api.post("/api/v1/notes/files", { data: PDF });
  const folders = Array.from({ length: 8 }, (_, depth) => ({ id: key(`folder-${depth}`), kind: "folder", parentId: depth ? key(`folder-${depth - 1}`) : null, title: `폴더 ${depth}`, body: "", createdAt: now, updatedAt: now }));
  const note = (id: string, title: string, body: string, extra = {}) => ({ id: key(id), kind: "note", parentId: key("folder-7"), title, body, createdAt: now - 86_400_000 * 400, updatedAt: now, ...extra });
  await api.post("/api/v1/notes", { upserts: [...folders, note("note-long", "긴 글", `# 제목\n\n${"본문 문단입니다. ".repeat(4000)}\n\n![](${image.url})`), note("note-link", "연결", `[[긴 글]] 을 본다. relay:${key("note-long")}`),
    note("note-pdf", "설계.pdf", "", { file: { format: "pdf", blob: pdf.id, type: "application/pdf", size: pdf.size } }), note("note-code", "app.js", "console.log(1);\n", { file: { format: "text" } }), note("note-empty", "", "")], deletes: [] });
  const task = (id: string, extra = {}) => ({ id: key(id), title: `할 일 ${id}`, project: "relay", memo: "완료 조건: 통과", provider: "anthropic", status: "todo", board: true, position: null, notes: [key("note-link")], createdAt: now, updatedAt: now, ...extra });
  await api.post("/api/v1/tasks", { upserts: [task("task-a"), task("task-b", { status: "doing", provider: null }), task("task-c", { status: "done", board: false })], deletes: [] });
  const event = (id: string, extra: Record<string, unknown>) => ({ id: key(id), title: `일정 ${id}`, memo: "메모", color: "blue", attachments: [], createdAt: now, updatedAt: now, ...extra });
  await api.post("/api/v1/events", { upserts: [event("event-day", { allDay: true, start: "2026-11-09", end: "2026-11-11" }), event("event-time", { allDay: false, start: "2026-11-09T09:30", end: "2026-11-09T10:00", color: "red" })], deletes: [] });
  await api.post("/api/v1/calculator/history", { action: "add", item: { id: key("calc"), expression: "1 + 2", result: "3", createdAt: now } });
  await api.post("/api/v1/blueprints", { upserts: [{ id: `bp_sample_${round}`, slug: `sample-${round}`, title: "설계도", description: "", project: "relay", createdAt: now, updatedAt: now, graph: { version: 1,
    nodes: [{ id: "p1", type: "prompt", x: 0, y: 0, data: { kind: "goal", title: "목표", text: "배포 점검" } }, { id: "n1", type: "note", x: 0, y: 120, data: { noteId: key("note-link"), mode: "full" } },
      { id: "out", type: "output", x: 420, y: 60, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid" } }],
    edges: [{ id: "e1", source: "p1", sourcePort: "out", target: "out", targetPort: "directive", order: 0 }, { id: "e2", source: "n1", sourcePort: "out", target: "out", targetPort: "context", order: 0 }] } }], deletes: [] });

  await api.post("/api/v1/execution/register", { bots: BOTS.map((bot) => ({ ...bot, description: "", model: null, effort: null, level: "work", ask: false, enabled: true, engines, projects: [] })), schedules: [] });
  const workDir = `relay-device://${api.deviceId}/${"a".repeat(24)}`;
  const { space } = await api.post("/api/v1/chats/spaces", { id: `spc_sample_${round}`, name: "쇼핑몰", workDir, workDirName: "checkout", bots: BOTS.map((bot) => bot.id) });
  const { thread } = await api.post("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${BOTS[0].id}` }, text: "처음 질문" });
  await answer(api, () => "처음 답");
  for (let index = 1; index <= 5; index++) {
    await api.post(`/api/v1/chats/${thread.id}/messages`, { text: `${index}번째 질문` });
    await answer(api, () => `${index}번째 답\n\n\`\`\`ts\nconst a = ${index};\n\`\`\``);
  }
  const { room } = await api.post("/api/v1/chats/rooms", { id: `room_sample_${round}`, name: "결제 기능 검토", spaceId: space.id, hostBotId: BOTS[0].id, bots: [BOTS[1].id, BOTS[2].id] });
  const say = (text: string) => api.post(`/api/v1/chats/rooms/${room.id}/messages`, { requestId: requestId(), text, attachments: [] });
  const agenda = (await say("결제 실패 원인을 찾아 주세요.")).agendas[0].id as string;
  await answer(api, () => "원인을 찾았습니다.");
  await api.post(`/api/v1/chats/rooms/${room.id}/rules`, { kind: "guide", text: "금액은 원 단위로 적는다." });
  await api.post(`/api/v1/chats/rooms/${room.id}/agendas/${agenda}/close`, { result: "고쳤습니다." });
  await say("영수증도 봐 주세요.");
  await answer(api, () => "영수증도 확인했습니다.");
}

/** 읽는 길을 모두 걸어 경로마다 받은 것을 모은다. 그림과 파일은 해시로 남긴다. */
export async function crawl(api: Api): Promise<Map<string, unknown>> {
  const seen = new Map<string, unknown>();
  const read = async (route: string) => { const value = await api.get(route); seen.set(route, value); return value; };
  const each = async <T>(items: T[], run: (item: T) => Promise<unknown>) => { for (let at = 0; at < items.length; at += 4) await Promise.all(items.slice(at, at + 4).map(run)); };
  for (let offset = 0; ; offset += 100) {
    const page = await read(`/api/v1/sessions?limit=100&offset=${offset}`);
    await each(page.items as { id: string }[], async ({ id }) => {
      const base = `/api/v1/sessions/${id}`;
      await read(base); await read(`${base}/updates?limit=100`); await read(`${base}/children?limit=100`); await read(`${base}/chain`);
    });
    if (page.items.length < 100) break;
  }
  const notes = await read("/api/v1/notes"), files = new Set<string>();
  for (const item of notes.items as { body?: string; file?: { blob?: string } }[]) {
    for (const match of (item.body ?? "").matchAll(/\/api\/v1\/notes\/images\/[0-9a-f]{64}/g)) files.add(match[0]);
    if (item.file?.blob) files.add(`/api/v1/notes/files/${item.file.blob}`);
  }
  await each([...files], async (route) => { const out = await api.call("GET", route); seen.set(route, { status: out.status, type: out.type, sha256: createHash("sha256").update(out.bytes).digest("hex") }); });
  for (const route of ["/api/v1/tasks", "/api/v1/board", "/api/v1/events", "/api/v1/calculator/history", "/api/v1/notes/meta", "/api/v1/notes/cards", "/api/v1/deliveries", "/api/v1/inbox", "/api/v1/bots/profiles", "/api/v1/chats/rooms/links"]) await read(route);
  for (const item of (await read("/api/v1/blueprints")).items as { id: string }[]) await read(`/api/v1/blueprints/${item.id}`);
  await read("/api/v1/chats/spaces");
  await each((await read("/api/v1/chats/rooms")).items as { id: string }[], (item) => read(`/api/v1/chats/rooms/${item.id}`));
  await each((await read("/api/v1/chats")).items as { id: string }[], (item) => read(`/api/v1/chats/${item.id}`));
  return seen;
}

/** 읽을 때마다 달라지는 값. 자료가 아니다. */
const MOVING = new Set(["serverTime", "now", "lastSeenAt", "online", "exportedAt", "checkedAt"]);
/** 앞에 있던 값이 뒤에도 그대로인지. 새 필드가 더 있는 것은 괜찮다. 자료가 로그에 남지 않게 경로와 종류만 적는다. */
export function differences(before: unknown, after: unknown, at = ""): string[] {
  if (Array.isArray(before)) {
    if (!Array.isArray(after)) return [`${at}: 목록이 아닙니다`];
    if (before.length !== after.length) return [`${at}: ${before.length}건 → ${after.length}건`];
    return before.flatMap((item, index) => differences(item, after[index], `${at}[${index}]`));
  }
  if (before && typeof before === "object") {
    if (!after || typeof after !== "object" || Array.isArray(after)) return [`${at}: 사라졌습니다`];
    return Object.entries(before).flatMap(([key, value]) => MOVING.has(key) ? [] : differences(value, (after as Record<string, unknown>)[key], at ? `${at}.${key}` : key));
  }
  return Object.is(before, after) ? [] : [`${at}: 값이 다릅니다(${typeof before} → ${after === undefined ? "없음" : typeof after})`];
}
export function compare(before: Map<string, unknown>, after: Map<string, unknown>): string[] {
  return [...before].flatMap(([route, value]) => after.has(route) ? differences(value, after.get(route)).slice(0, 5).map((text) => `${route} · ${text}`) : [`${route} · 읽지 못했습니다`]);
}
