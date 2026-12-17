import { existsSync, readFileSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import type { Command } from "commander";
import { testRemoteConnection } from "@relay/core";
import { loadConfig, type Config } from "../../config";
import { environment } from "../../environment";
import { invalid, RelayError } from "../../errors";
import { fromEnv, PLACE } from "../cli";
import { STORAGE_PLACES, writeJson, type StoragePlace } from "../profile";
import { abort, centralOf, copyRows, cutover, epochOf, previousOf, rollback, rollbackCheck, takeSnapshot, verifyRows } from "./cutover";
import { jobFolder, newJobId, planMove, readJob, saveJob, type MoveJob } from "./job";

/*
 * `relay storage`의 옮기기 명령. 계획(plan) → 복사(copy) → 확인(verify) → 전환(cutover)을 사람이 하나씩 부른다.
 * 어느 단계든 원본을 고치지 않으며, 설정을 바꾸는 것은 전환과 되돌리기뿐이다.
 */

const AREA = { general: "일반 자료", chat: "채팅·봇" } as const;
const LABEL: Record<string, string> = {
  sessions: "세션", session_updates: "세션 이력", activity_log: "활동", notes: "메모·폴더", note_images: "그림·파일", note_meta: "메모 속성", note_cards: "의미 카드", embedding_models: "검색 모델", note_index: "검색 색인", note_chunks: "색인 조각",
  note_semantic_links: "의미 연결", note_link_dismissals: "숨긴 제안", calculations: "계산 기록", tasks: "업무", calendar_events: "일정", blueprints: "블루프린트", blueprint_deliveries: "전달", bot_profiles: "Webhook 봇", inbox_messages: "수신함",
  chat_spaces: "스페이스", chat_space_bots: "스페이스의 봇", chat_rooms: "대화방", chat_room_bots: "대화방의 봇", chat_room_agendas: "안건", chat_room_rules: "지침·결정사항", chat_room_messages: "대화방의 말", chat_room_calls: "봇끼리의 요청",
  native_bots: "내장 봇", chat_threads: "대화", chat_turns: "차례", chat_messages: "말", bot_runs: "실행 이력", chat_agent_sessions: "에이전트 세션", chat_handoffs: "인계", bot_schedules: "예약",
};
const HELD: Record<string, string> = { parent: "함께 있어야 할 기록을 옮길 수 없음", content: "파일 내용이 ID·크기와 다름", json: "JSON이 깨짐", time: "시각이 올바르지 않음", nul: "저장할 수 없는 문자(NUL)", unicode: "깨진 문자", number: "숫자가 범위를 벗어남" };
const SKIP: Record<string, string> = { different: "같은 ID의 다른 내용이 이미 있음", taken: "쓸 수 없는 ID", parent: "함께 있어야 할 기록이 빠짐", unique: "이름·순번이 이미 있는 것과 겹침" };
const STAGE: Record<MoveJob["stage"], string> = { planned: "원본을 떠 둠", copied: "복사함(아직 확인 전이거나 확인에서 걸림)", verified: "확인을 통과함", cutting: "전환하다 멈춤", done: "전환을 마침", "rolled-back": "되돌림", aborted: "그만둠" };

const tally = (items: { entity: string; reason: string }[], names: Record<string, string>) => {
  const counts = new Map<string, number>();
  for (const item of items) { const key = `${LABEL[item.entity] ?? item.entity}: ${names[item.reason] ?? item.reason}`; counts.set(key, (counts.get(key) ?? 0) + 1); }
  return [...counts].map(([key, count]) => `  - ${key} ${count}건`);
};
/** 이 작업에서 다음에 부를 명령. */
function nextStep(job: MoveJob): string | null {
  const blocked = Boolean(job.snapshot?.blockers.length);
  if (job.stage === "planned") return blocked ? `relay storage snapshot --plan ${job.id}` : `relay storage copy --job ${job.id}`;
  if (job.stage === "copied") return `relay storage verify --job ${job.id}`;
  if (job.stage === "verified" || job.stage === "cutting") return `relay storage cutover --job ${job.id} --expected-epoch ${job.previous.profile?.epoch ?? 0}`;
  return null;
}

/** 작업의 모습. 기록의 내용·주소·토큰은 담지 않는다. 옮기지 못하는 기록은 ID로만 가리킨다. */
export function describeJob(config: Config, job: MoveJob): [Record<string, unknown>, string] {
  const { snapshot, report } = job, entities = Object.entries(snapshot?.manifest.entities ?? {}).filter(([, total]) => total.count > 0);
  const next = nextStep(job);
  const lines = [
    `작업 ${job.id}: ${STAGE[job.stage]}`,
    ...job.domains.map((domain) => `${AREA[domain]}: ${PLACE[job.from[domain]]} → ${PLACE[job.to]}`),
    ...(snapshot ? [`원본: ${snapshot.at}에 떠 둠${snapshot.sqliteVersion === null ? "" : ` · relay.db v${snapshot.sqliteVersion}`} · ${(snapshot.bytes / 1024 / 1024).toFixed(1)}MB`, ...entities.map(([name, total]) => `  - ${LABEL[name] ?? name} ${total.count.toLocaleString("ko-KR")}건`), ...(entities.length ? [] : ["  - 옮길 기록이 없습니다."])] : []),
    ...(snapshot?.held.length ? [`옮길 수 없는 기록 ${snapshot.held.length}건(원본에는 그대로 남습니다)`, ...tally(snapshot.held, HELD)] : []),
    ...(snapshot?.blockers.length ? ["지금은 옮길 수 없습니다", ...snapshot.blockers.map((line) => `  - ${line}`)] : []),
    ...warnings(job).map((line) => `주의: ${line}`),
    ...(report ? [`확인 결과: ${report.ok ? "통과" : "걸림"} · 새로 넣음 ${sum(report, "inserted")} · 이미 있음 ${sum(report, "matched")} · 바꿈 ${sum(report, "replaced")} · 옮겨 갈 곳의 것을 그대로 둠 ${sum(report, "kept")} · 넣지 못함 ${report.skipped}`, ...report.problems.map((line) => `  - ${line}`), ...tally(report.skips, SKIP)] : []),
    ...(report && !report.ok && report.skips.some((item) => item.reason === "different") ? ["같은 ID의 다른 내용을 원본의 것으로 바꾸려면 --replace-different, 넣지 못하는 기록을 빼고 옮기려면 --accept-skips를 붙여 다시 확인하세요."]
      : (report && !report.ok && report.skipped) || (snapshot?.held.length && !job.options.acceptSkips) ? ["빠지는 기록이 있어도 괜찮으면 --accept-skips를 붙여 다시 확인하세요."] : []),
    ...(next ? [`다음: ${next}`] : []),
  ];
  return [{ schemaVersion: 1, job: { id: job.id, stage: job.stage, createdAt: job.createdAt, updatedAt: job.updatedAt, domains: job.domains, from: job.from, to: job.to, options: job.options, snapshot: snapshot && { digest: snapshot.digest, at: snapshot.at, entities: snapshot.manifest.entities, exceptions: snapshot.manifest.exceptions, held: snapshot.held, blockers: snapshot.blockers, bytes: snapshot.bytes, sqliteVersion: snapshot.sqliteVersion }, report, promoted: job.promoted, result: job.result && { profile: job.result.profile, at: job.result.at } }, warnings: warnings(job), expectedEpoch: epochOf(config), next }, lines.join("\n")];
}
const sum = (report: NonNullable<MoveJob["report"]>, key: "inserted" | "matched" | "replaced" | "kept") => report.entities.reduce((total, item) => total + item[key], 0);

function warnings(job: MoveJob): string[] {
  const lines: string[] = [];
  if (["done", "rolled-back", "aborted"].includes(job.stage)) return lines;
  if (job.domains.includes("general") && job.from.general === "central-postgres") lines.push("중앙 서버의 기록을 이 PC로 복사합니다. 중앙의 것은 지우지 않으며, 다른 PC가 거기에 쓰면 그때부터 두 곳의 기록이 갈라집니다.");
  if (job.domains.includes("chat") && job.to === "central-postgres") lines.push("대화 내용과 실행 이력이 중앙 서버에 저장됩니다. 파일·폴더의 경로와 봇의 설정은 이 PC에만 남습니다.");
  if (job.domains.includes("general") && job.to === "central-postgres" && job.snapshot?.manifest.entities.bot_profiles?.count) lines.push("Webhook 봇의 비밀 키는 중앙으로 보내지 않습니다. 옮긴 뒤 다시 입력하고 켜야 합니다.");
  if (job.domains.includes("chat") && job.snapshot?.manifest.entities.chat_threads?.count) lines.push("CLI의 세션 번호는 이 PC의 것이라 옮기지 않습니다. 옮긴 대화에서 다음 말을 하면 앞 대화의 발췌를 싣고 새 세션으로 이어 갑니다.");
  if (job.from.general === "legacy-sqlite" || job.from.chat === "legacy-sqlite") lines.push("전환하는 동안 화면 서버가 잠깐 꺼집니다. relay.db는 지우지 않고 그대로 둡니다.");
  return lines;
}

export const jobLine = (job: MoveJob) => `  ${job.id} · ${job.createdAt.slice(0, 16).replace("T", " ")} · ${job.domains.map((domain) => AREA[domain]).join("·")} → ${PLACE[job.to]} · ${STAGE[job.stage]}`;

/** 중앙 서버로 옮기는데 이 PC가 아직 등록돼 있지 않으면 등록하고 주소를 설정에 남긴다. 저장 모드는 바꾸지 않는다. */
async function connectCentral(config: Config, urlName?: string, tokenName?: string) {
  const known = centralOf(config.dataDirectory), url = fromEnv(urlName, "--server-url-env") ?? known?.url, token = fromEnv(tokenName, "--server-token-env") ?? known?.token;
  if (!url || !token) invalid("중앙 서버의 주소와 토큰이 필요합니다. 각각을 담은 환경 변수의 이름을 --server-url-env와 --server-token-env로 주세요.");
  if (known?.deviceId && known.url === url && known.token === token) return;
  if (config.mode === "remote" && !config.remote?.local) invalid("이미 다른 중앙 서버를 쓰고 있습니다. 앱의 설정에서 서버를 바꾼 뒤 다시 하세요.");
  const deviceName = known?.deviceName || hostname() || "PC", report = await testRemoteConnection({ url: url!, token: token!, deviceName, register: true }, { allowHttp: process.env.RELAY_ALLOW_HTTP === "1", platform: process.platform, environment: environment().kind });
  const deviceId = report.device?.id;
  if (!report.ok || !deviceId) throw new RelayError("REMOTE_UNREACHABLE", `중앙 서버에 연결하지 못했습니다: ${report.steps.filter((step) => step.state === "fail").map((step) => `${step.label} — ${step.detail}`).join(" · ")}`, 7, 502);
  const file = path.join(config.dataDirectory, "config.json"), raw = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> : { schemaVersion: 2, webHost: "127.0.0.1" };
  writeJson(file, { ...raw, remote: { ...(raw.remote as object | undefined ?? {}), url: report.url, token, deviceId, deviceName } });
}

export function migrateCommands(storage: Command) {
  const directory = (command: Command) => loadConfig(command.optsWithGlobals().dataDir, undefined, { lenient: true }).dataDirectory;
  const fresh = (dataDirectory: string) => loadConfig(dataDirectory, undefined, { lenient: true });
  const log = (line: string) => void process.stderr.write(`${line}\n`);
  const show = (command: Command, config: Config, job: MoveJob) => {
    const [value, text] = describeJob(config, job);
    process.stdout.write(command.optsWithGlobals().json ? `${JSON.stringify(value)}\n` : `${text}\n`);
  };

  storage.command("plan").description("기록을 옮기기 전에 원본을 읽어 건수와 걸리는 것을 확인합니다(원본과 설정은 그대로입니다)")
    .requiredOption("--to <위치>", "옮겨 갈 곳: pc-postgres | central-postgres")
    .option("--scope <범위>", "all(일반 자료와 채팅) | chat(채팅과 봇만)", "all")
    .option("--dry-run", "확인만 하고 작업을 남기지 않습니다")
    .option("--server-url-env <이름>", "중앙 서버의 주소를 담은 환경 변수 이름(아직 연결하지 않았을 때)")
    .option("--server-token-env <이름>", "중앙 서버의 토큰을 담은 환경 변수 이름")
    .action(async (options: { to: string; scope: string; dryRun?: boolean; serverUrlEnv?: string; serverTokenEnv?: string }, command: Command) => {
      const dataDirectory = directory(command), to = options.to as StoragePlace;
      if (!STORAGE_PLACES.includes(to)) invalid(`--to는 ${STORAGE_PLACES.join("·")} 가운데 하나여야 합니다.`);
      if (options.scope !== "all" && options.scope !== "chat") invalid("--scope는 all·chat 가운데 하나여야 합니다.");
      const scope = options.scope as "all" | "chat", move = planMove(fresh(dataDirectory), to, scope);
      if (to === "central-postgres" || move.next.general === "central-postgres") await connectCentral(fresh(dataDirectory), options.serverUrlEnv, options.serverTokenEnv);
      const config = fresh(dataDirectory), at = new Date().toISOString();
      const job: MoveJob = { schemaVersion: 1, id: newJobId(), createdAt: at, updatedAt: at, stage: "planned", scope, to, ...move, previous: previousOf(config), options: { replace: false, acceptSkips: false }, snapshot: null, server: null, promoted: false, report: null, result: null, web: null };
      try {
        job.snapshot = await takeSnapshot(config, job, log);
        if (!options.dryRun) saveJob(dataDirectory, job);
        show(command, config, job);
      } catch (error) { rmSync(jobFolder(dataDirectory, job.id), { recursive: true, force: true }); throw error; }
      finally { if (options.dryRun) rmSync(jobFolder(dataDirectory, job.id), { recursive: true, force: true }); }
    });

  storage.command("snapshot").description("원본을 지금 모습으로 다시 뜹니다").requiredOption("--plan <ID>", "옮기기 작업")
    .action(async (options: { plan: string }, command: Command) => {
      const config = fresh(directory(command)), job = editable(config.dataDirectory, options.plan);
      saveJob(config.dataDirectory, job, { snapshot: await takeSnapshot(config, job, log), stage: "planned", server: null, report: null });
      show(command, config, job);
    });

  storage.command("copy").description("떠 둔 기록을 옮겨 갈 곳의 임시 자리에 복사합니다. 화면에는 아직 보이지 않습니다").requiredOption("--job <ID>", "옮기기 작업")
    .option("--resume", "끊긴 자리부터 이어서 복사합니다(붙이지 않아도 받은 것은 건너뜁니다)")
    .action(async (options: { job: string }, command: Command) => {
      const config = fresh(directory(command)), job = editable(config.dataDirectory, options.job);
      if (job.snapshot?.blockers.length) throw new RelayError("TRANSFER_BLOCKED", `${job.snapshot.blockers.join(" ")} 그다음 relay storage snapshot --plan ${job.id}로 다시 뜨세요.`, 4, 409);
      const { sent, skipped } = await copyRows(config, job, log);
      log(`묶음 ${sent}개를 보냈습니다${skipped ? ` (이미 받은 ${skipped}개는 건너뜀)` : ""}.`);
      show(command, config, job);
    });

  storage.command("verify").description("복사한 기록을 실제로 넣어 보고 되돌려, 원본과 같은지와 무엇이 달라지는지 확인합니다").requiredOption("--job <ID>", "옮기기 작업")
    .option("--full", "모든 기록을 견줍니다(늘 그렇게 하므로 붙이지 않아도 됩니다)")
    .option("--accept-skips", "옮기지 못하는 기록을 빼고 옮기는 데 동의합니다")
    .option("--replace-different", "옮겨 갈 곳에 같은 ID의 다른 내용이 있으면 원본의 것으로 바꿉니다")
    .action(async (options: { job: string; acceptSkips?: boolean; replaceDifferent?: boolean }, command: Command) => {
      const config = fresh(directory(command)), job = editable(config.dataDirectory, options.job);
      const ok = await verifyRows(config, job, { replace: Boolean(options.replaceDifferent), acceptSkips: Boolean(options.acceptSkips) });
      show(command, config, job);
      if (!ok) process.exitCode = 4;
    });

  storage.command("cutover").description("원본의 쓰기를 멈추고 마지막 내용까지 옮긴 다음 저장 위치를 바꿉니다").requiredOption("--job <ID>", "옮기기 작업")
    .option("--expected-epoch <번호>", "지금의 세대(계획·상태에 나옵니다)").option("--abort", "전환하지 않고 그만둡니다. 원본은 그대로입니다")
    .action(async (options: { job: string; expectedEpoch?: string; abort?: boolean }, command: Command) => {
      const dataDirectory = directory(command);
      if (options.abort) return show(command, fresh(dataDirectory), await abort(dataDirectory, options.job, log));
      if (!options.expectedEpoch || !/^\d{1,15}$/.test(options.expectedEpoch)) invalid(`--expected-epoch에 지금 세대의 번호를 적으세요(지금 ${epochOf(fresh(dataDirectory))}).`);
      const job = await cutover(dataDirectory, options.job, Number(options.expectedEpoch), log);
      show(command, fresh(dataDirectory), job);
    });

  storage.command("rollback").description("전환하기 전의 저장소로 돌아갑니다. 전환한 뒤에 새로 쓴 기록이 있으면 멈춥니다").requiredOption("--job <ID>", "전환을 마친 작업")
    .option("--dry-run", "되돌릴 수 있는지만 확인합니다").option("--discard-new-writes", "전환한 뒤에 쓴 기록이 보이지 않아도 되돌립니다(새 저장소에는 남습니다)")
    .action(async (options: { job: string; dryRun?: boolean; discardNewWrites?: boolean }, command: Command) => {
      const dataDirectory = directory(command);
      if (options.dryRun) {
        const check = await rollbackCheck(dataDirectory, options.job);
        return void process.stdout.write(command.optsWithGlobals().json ? `${JSON.stringify(check)}\n` : `${check.possible ? "전환한 뒤에 새로 쓴 기록이 없습니다. 되돌릴 수 있습니다." : `전환한 뒤에 새로 쓴 기록이 있습니다: ${check.newWrites.map((name) => LABEL[name] ?? name).join(", ")}`}\n`);
      }
      const job = await rollback(dataDirectory, options.job, Boolean(options.discardNewWrites), log);
      show(command, fresh(dataDirectory), job);
    });
}

/** 아직 전환하지 않은 작업만 고친다. */
function editable(dataDirectory: string, id: string): MoveJob {
  const job = readJob(dataDirectory, id);
  if (job.stage === "cutting") throw new RelayError("TRANSFER_CLOSED", `전환하다 멈춘 작업입니다. relay storage cutover --job ${id}로 이어 가거나 --abort로 그만두세요.`, 4, 409);
  if (["done", "rolled-back", "aborted"].includes(job.stage)) throw new RelayError("TRANSFER_CLOSED", "이미 끝난 작업입니다. relay storage plan으로 새로 시작하세요.", 4, 409);
  return job;
}
