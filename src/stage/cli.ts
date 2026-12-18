import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { realPath } from "../environment";
import { invalid, RelayError } from "../errors";
import { Queue } from "../load/queue";
import { isTrialSwitch, launchEnv, TRIAL_SWITCHES, writeTrial, type TrialSettings } from "../staging";
import { placeShortcut, removeShortcut } from "./shortcut";
import { closeStage, needClosed, openStage, running } from "./run";
import { Stage } from "./store";

/* relay stage: 이 PC에서 시험 환경을 설치하고 여닫는다. 운영 Relay로 불러도 시험 자리만 바꾼다. */

const BOTS = { fake: "시험 봇(바깥으로 나가지 않음)", real: "시험 홈의 실제 에이전트", off: "끔" } as const;
const when = (value: string | null) => value ? new Date(value).toLocaleString("sv-SE").slice(0, 16) : "";

/** 시험 화면만 쓰는 브라우저 프로필로 연다. 평소 쓰는 브라우저의 로그인·쿠키·서비스 워커와 섞이지 않는다. */
function openBrowser(stage: Stage, generation: string, url: string): boolean {
  const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter((item): item is string => !!item);
  const browser = roots.flatMap((root) => [path.join(root, "Microsoft", "Edge", "Application", "msedge.exe"), path.join(root, "Google", "Chrome", "Application", "chrome.exe")]).find((file) => existsSync(file));
  if (!browser) return false;
  spawn(browser, [`--user-data-dir=${path.join(stage.profile(generation), "browser")}`, "--no-first-run", "--no-default-browser-check", url], { detached: true, stdio: "ignore", env: launchEnv({}) }).unref();
  return true;
}

export function registerStage(program: Command) {
  const stage = program.command("stage").description("시험 환경: 후보를 운영과 따로 설치해 함께 띄운다 (운영 Relay는 바뀌지 않음)");
  const say = (command: Command, value: Record<string, unknown>, text: string) => void process.stdout.write(command.optsWithGlobals().json ? `${JSON.stringify({ schemaVersion: 1, ...value })}\n` : `${text}\n`);

  stage.command("install <folder>").description("후보 폴더(manage.ts pull이 받은 폴더나 dist/candidates/<빌드>)를 시험 자리에 둔다").option("--use", "바로 이 후보로 바꾼다")
    .action(async (folder: string, o: { use?: boolean }, c: Command) => {
      const at = new Stage(), item = await at.install(folder), first = !at.need().candidate;
      let link: string | null = null;
      if (o.use || first) { await needClosed(at, at.need()); at.use(item.id); link = await placeShortcut(at, item.id); }
      const chosen = at.need().candidate === item.id;
      say(c, { candidate: item, active: chosen, shortcut: link }, `시험 자리에 두었습니다: ${item.id} (Relay ${item.version}${item.kind === "build" ? " · 임시 빌드" : ""}${item.desktop ? "" : " · 앱 없음"})\n${chosen ? `열기: relay stage open${link ? " 또는 시작 메뉴의 「Relay Staging」" : ""}` : `이 후보로 바꾸기: relay stage use ${item.id}`}`);
    });
  stage.command("use <candidate>").description("시험 환경이 쓸 후보를 바꾼다").action(async (id: string, _o, c: Command) => {
    const at = new Stage(), state = at.need(), item = at.findCandidate(id);
    await needClosed(at, state); at.use(item.id);
    const link = await placeShortcut(at, item.id);
    say(c, { candidate: item, shortcut: link }, `시험 후보를 바꿨습니다: ${item.id}`);
  });
  stage.command("open").description("시험 앱을 연다").option("--web", "앱 없이 시험 서버만 띄운다").option("--browser", "시험 전용 브라우저 프로필로 연다(--web 포함)")
    .action(async (o: { web?: boolean; browser?: boolean }, c: Command) => {
      const at = new Stage(), opened = await openStage(at, { web: o.web || o.browser });
      const shown = o.browser ? openBrowser(at, opened.generation, opened.url) : false;
      say(c, { ...opened, browser: shown }, `${opened.already ? "이미 열려 있습니다" : "시험 환경을 열었습니다"}: ${opened.url}\n후보 ${opened.candidate} · 자료 ${opened.generation}${o.browser && !shown ? "\nEdge나 Chrome을 찾지 못했습니다. 주소를 직접 여세요." : ""}\n닫기: relay stage close`);
    });
  stage.command("close").description("시험 앱과 시험 서버를 닫는다").option("--force", "저장하지 않은 시험 편집과 시험 봇 작업을 버리고 닫는다")
    .action(async (o: { force?: boolean }, c: Command) => { const { closed } = await closeStage(new Stage(), o); say(c, { closed }, closed ? "시험 환경을 닫았습니다." : "돌고 있는 시험 환경이 없습니다."); });
  stage.command("status").description("시험 환경의 후보·자료·켠 기능").action(async (_o, c: Command) => {
    const at = new Stage(), state = at.state();
    // 개발 작업이 쉬거나 멈춘 까닭은 쓰고 있는 Relay가 아니라 여기에만 보인다.
    const queue = new Queue(), turns = queue.list(), stopped = queue.stopped(); queue.close();
    const load = { turns: turns.map(({ label, running, since }) => ({ label, running: !!running, since })), stopped };
    const work = [...(turns.length ? ["개발 작업", ...turns.map((turn) => `  ${turn.running ? "도는 중" : "기다림"}: ${turn.label}`)] : []), ...(stopped.length ? ["부하 때문에 멈춘 작업", ...stopped.map((item) => `  ${item.label} · ${item.count}번 · ${item.reason}`)] : [])];
    if (!state) return say(c, { root: at.root, installed: false, load }, [`시험 환경이 없습니다.\n자리: ${at.root}\n만들기: relay stage install <후보 폴더>`, ...work].join("\n"));
    const now = await running(at, state), candidates = at.candidates(), generations = at.generations();
    const trial = state.generation ? at.trial(state.generation) : null, port = state.generation ? at.port(state.generation) : null;
    const on = now.server !== null || now.desktop.length > 0;
    say(c, { installed: true, root: at.root, id: state.id, candidate: state.candidate, generation: state.generation, previous: state.previous, port, running: now, trial, candidates, generations, load }, [
      `시험 환경 ${on ? `열림 · ${now.desktop.length ? "앱" : "서버만"}${now.version ? ` · Relay ${now.version}` : ""}${port ? ` · http://127.0.0.1:${port}` : ""}` : "닫힘"}`,
      `자리: ${at.root}`, "",
      "후보", ...(candidates.length ? candidates.map((item) => `${item.id === state.candidate ? "* " : "  "}${item.id} · Relay ${item.version} · ${when(item.installedAt)}${item.checks?.length ? " · " + item.checks.map(check => check.name + (check.passed ? " 통과" : " 실패") + (check.against ? " (" + check.against + ")" : "")).join(", ") : " · 검증 기록 없음"}${item.kind === "build" ? " · 임시 빌드" : ""}`) : ["  없음"]),
      "자료", ...(generations.length ? generations.map((item) => `${item.active ? "* " : "  "}${item.generation}${item.snapshot ? ` · 운영 자료 ${when(item.takenAt)} 기준` : " · 빈 자료로 시작"}${item.generation === state.previous ? " · 앞의 세대" : ""}`) : ["  없음(처음 열 때 만듭니다)"]),
      ...(trial ? ["켠 기능", `  봇: ${BOTS[trial.bots]}`, ...(trial.on.length ? trial.on.map((name) => `  ${TRIAL_SWITCHES[name]}`) : ["  그 밖에 켠 것이 없습니다"]), ...trial.folders.map((folder) => `  폴더 ${folder}`)] : []),
      ...work,
    ].join("\n"));
  });
  stage.command("import <file>").description("정제본을 새 세대에 검증·복원한 뒤 선택 (RELAY_SNAPSHOT_KEY 필요)")
    .action(async (file: string, _o, c: Command) => {
      const result = await (await import("./restore")).importSnapshot(new Stage(), file);
      say(c, result, `시험 자료 ${result.generation} · ${when(result.takenAt)} 기준 · 별도 파일 확인 필요 ${result.report.missingFiles}건`);
    });
  stage.command("populate", { hidden: true }).action(async () => { await (await import("./restore")).populate(); });
  stage.command("data [action] [generation]").description("시험 자료 세대: new(빈 세대) · use <세대> · back(앞의 세대로) · remove <세대>")
    .action(async (action: string | undefined, generation: string | undefined, _o, c: Command) => {
      const at = new Stage(), state = at.need();
      if (action === undefined) return say(c, { active: state.generation, generations: at.generations() }, at.generations().map((item) => `${item.active ? "* " : "  "}${item.generation} · ${when(item.createdAt)}`).join("\n") || "자료 세대가 없습니다. 처음 열 때 만듭니다.");
      if (!["new", "use", "back", "remove"].includes(action)) invalid("new, use, back, remove 가운데 하나를 주세요.");
      if ((action === "use" || action === "remove") && !generation) invalid("세대 이름을 주세요.");
      if (action === "remove") { if ((await running(at, state)).generation === generation) await needClosed(at, state); at.removeGeneration(generation!); return say(c, { removed: generation }, `지웠습니다: ${generation}`); }
      await needClosed(at, state);
      const next = action === "new" ? at.createGeneration(generation).generation : action === "back" ? state.previous ?? invalid("돌아갈 앞의 세대가 없습니다.") : generation!;
      at.activate(next);
      say(c, { active: next }, `시험 자료를 바꿨습니다: ${next}${action === "new" ? " (빈 자료)" : ""}`);
    });
  stage.command("allow [items...]").description(`시험 환경에서 켤 기능: ${Object.keys(TRIAL_SWITCHES).join(" · ")} · bots=fake|real|off`)
    .option("--off <names...>", "끌 기능").option("--folder <path>", "파일 앱과 시험 봇이 열 수 있는 폴더를 더한다").option("--no-folders", "허락한 폴더를 모두 거둔다")
    .action((items: string[], o: { off?: string[]; folder?: string; folders: boolean }, c: Command) => {
      const at = new Stage(), state = at.need();
      const generation = state.generation ?? at.activate(at.createGeneration().generation).generation!;
      const next: TrialSettings = structuredClone(at.trial(generation)), on = new Set(next.on);
      const name = (value: string) => isTrialSwitch(value) ? value : invalid(`켤 수 있는 기능이 아닙니다: ${value} (${Object.keys(TRIAL_SWITCHES).join(", ")}, bots=fake|real|off)`);
      for (const item of items) {
        const bots = /^bots=(fake|real|off)$/.exec(item)?.[1] as TrialSettings["bots"] | undefined;
        if (bots) next.bots = bots; else on.add(name(item));
      }
      for (const item of o.off ?? []) on.delete(name(item));
      next.on = [...on];
      if (!o.folders) next.folders = [];
      if (o.folder !== undefined) {
        if (!path.isAbsolute(o.folder) || !existsSync(o.folder)) invalid("있는 폴더의 절대경로를 주세요.");
        next.folders = [...new Set([...next.folders, realPath(o.folder)])];
      }
      writeTrial(at.data(generation), next);
      const service = next.on.some((item) => item === "push" || item === "external");
      say(c, { generation, trial: next }, [`봇: ${BOTS[next.bots]}`, `켠 기능: ${next.on.map((item) => TRIAL_SWITCHES[item]).join(", ") || "없음"}`, ...(next.folders.length ? [`폴더: ${next.folders.join(", ")}`] : []), ...(service ? ["푸시와 바깥 호출은 시험 환경을 닫았다 열어야 모두 적용됩니다."] : [])].join("\n"));
    });
  stage.command("remove [target]").description("후보를 지운다. --all이면 시험 환경 전체를 지운다(운영은 그대로)").option("--all", "후보·자료·시험 홈·바로가기를 모두 지운다")
    .action(async (target: string | undefined, o: { all?: boolean }, c: Command) => {
      const at = new Stage(), state = at.need();
      if (!o.all && !target) invalid("지울 후보 ID나 --all을 주세요.");
      if (o.all && target) invalid("후보 ID와 --all은 함께 쓰지 않습니다.");
      await needClosed(at, state);
      if (!o.all) { const item = at.findCandidate(target!); at.removeCandidate(item.id); return say(c, { removed: item.id }, `지웠습니다: ${item.id}`); }
      if (process.execPath.toLowerCase().startsWith(at.root.toLowerCase())) throw new RelayError("STAGE_REFUSED", "지울 자리 안의 relay로는 지울 수 없습니다. 평소 쓰는 relay로 부르세요.", 2, 409);
      removeShortcut(); at.removeAll();
      say(c, { removed: "all" }, "시험 환경을 지웠습니다. 운영 Relay는 그대로입니다.");
    });
}
