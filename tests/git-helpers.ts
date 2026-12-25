import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { api, finished } from "./chat-helpers";
import { env } from "./web-helpers";

/* Git 앱 시험의 공용 도구: 여러 종류의 변경이 든 저장소와, 창 안의 자리. */

export const win = '.window[data-window="git"]';
export const row = (page: Page, file: string) => page.locator(`${win} .git-row[data-file="${file}"]`);
export const picked = (page: Page) => page.locator(`${win} .git-row[aria-selected="true"]`);
export const count = (page: Page) => page.locator(`${win} .git-file-count`);
export const commitRow = (page: Page, subject: string) => page.locator(`${win} .git-commit-row`, { hasText: subject });
export const git = (root: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", ...args], { cwd: root, encoding: "utf8", windowsHide: true });
/**
 * 다른 프로그램에서 고치고 이 창으로 돌아온 것처럼 해, 고친 것이 보일 때까지 본다. 돌아오면 화면이 곧바로 다시 읽는다.
 * 그대로 보고만 있어도 다시 읽지만, 그 간격은 PC가 바쁠수록 길어진다(lib/git.ts). 그 길은 git.spec.ts의 「보는 동안 …」이 본다.
 */
export const backTo = (page: Page, seen: (soon: { timeout: number }) => Promise<void>) => expect(async () => {
  await page.evaluate(() => {
    for (const hidden of [true, false]) { Object.defineProperty(document, "hidden", { configurable: true, value: hidden }); document.dispatchEvent(new Event("visibilitychange")); }
    Reflect.deleteProperty(document, "hidden");
  });
  await seen({ timeout: 2_000 });
}).toPass({ timeout: 30_000 });
/** 빈 저장소를 만든다. 앱도 여기에 커밋하므로, 이 PC의 Git 설정(이름·줄바꿈·서명·훅)에 기대지 않게 저장소에 적어 둔다. */
function init(root: string) {
  git(root, "init", "-q", "-b", "main");
  appendFileSync(path.join(root, ".git/config"), "[user]\n\tname = Sample\n\temail = sample@example.invalid\n[core]\n\tautocrlf = false\n\thooksPath = .git/hooks\n[commit]\n\tgpgsign = false\n");
}

/** 한 가지 색으로 채운 그림 */
export function png(width: number, height: number) {
  const part = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part("IHDR", head), part("IDAT", deflateSync(Buffer.alloc((width * 3 + 1) * height, 90))), part("IEND", Buffer.alloc(0))]);
}
export const many = (edit = (line: string, _at: number) => line) => Array.from({ length: 600 }, (_, i) => edit(`const line${i} = ${i};`, i)).join("\n") + "\n";
export const edited = (line: string, at: number) => (at % 40 === 20 ? `${line} // 고침` : line);

/** 바뀐 파일 일곱 개와 그대로인 README.md가 든 저장소. 목록의 차례는 경로 순이다. */
export function sample() {
  const root = path.join(realpathSync(env.dir), "sample"), put = (file: string, data: string | Buffer) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), data); };
  put("README.md", "# 견본\n"); put("assets/logo.png", png(24, 16)); put("data/lines.txt", "하나\n둘\n"); put("data/table.bin", Buffer.from([0, 1, 2])); put("docs/old.md", "# 옮길 글\n\n" + "같은 줄\n".repeat(9)); put("src/a.ts", "const a = 1;\nconst b = 2;\n"); put("src/many.ts", many());
  init(root); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "처음");
  put("assets/logo.png", png(32, 16)); put("data/lines.txt", "하나\r\n둘\r\n"); put("data/table.bin", Buffer.from([0, 1, 2, 3, 4])); renameSync(path.join(root, "docs/old.md"), path.join(root, "docs/new.md")); put("src/a.ts", "const a = 1;\nconst b = 3;\n"); put("src/many.ts", many(edited)); put("새 글.txt", "첫 줄\n");
  return { root, put };
}

/** 갈라졌다 합친 브랜치, 이름을 바꾼 파일, 태그가 든 저장소. 그 위에 다른 파일을 고친 커밋이 rest개 있고, 작업 폴더는 깨끗하다. */
export function past(rest = 40) {
  const root = path.join(realpathSync(env.dir), "past"), start = Math.floor(Date.now() / 1000) - 40 * 86_400, stream: string[] = [];
  let mark = 0;
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`, put = (file: string, text: string) => `M 100644 inline ${file}\n${data(text)}`;
  const commit = (branch: string, message: string, parents: number[], ...edits: string[]) => {
    mark += 1;
    stream.push(`commit refs/heads/${branch}\nmark :${mark}\ncommitter ${branch === "main" ? "김하나" : "이두리"} <sample@example.invalid> ${start + mark * 3600} +0900\n${data(message)}${parents.map((parent, at) => `${at ? "merge" : "from"} :${parent}\n`).join("")}${edits.join("")}\n`);
    return mark;
  };
  const search = (edit = "") => Array.from({ length: 24 }, (_, i) => `export const find${i} = ${i};${i === 5 ? edit : ""}`).join("\n") + "\n";
  const first = commit("main", "처음", [], put("README.md", "# 견본\n"), put("src/search.ts", search())), side = commit("feature/search", "찾기에 강조를 추가", [first], put("src/search.ts", search(" // 강조")));
  const main = commit("main", "설명을 고침", [first], put("README.md", "# 견본\n\n설명\n")), merged = commit("main", "찾기 브랜치를 합침\n\n강조한 글자를 보인다.\n", [main, side], put("src/search.ts", search(" // 강조")));
  let last = commit("main", "찾기 파일의 이름을 바꿈", [merged], "R src/search.ts src/find.ts\n");
  for (let i = 1; i <= rest; i++) last = commit("main", `목록을 다듬음 ${i}`, [last], put("src/list.ts", `export const list = ${i};\n`));
  stream.push(`reset refs/tags/v1.0.0\nfrom :${merged}\n\n`, "done\n");
  mkdirSync(root); init(root);
  execFileSync("git", ["fast-import", "--quiet", "--done"], { cwd: root, input: stream.join(""), windowsHide: true });
  git(root, "reset", "-q", "--hard", "main");
  return { root, put: (file: string, text: string) => writeFileSync(path.join(root, file), text), total: mark };
}

/** 원격과 이어진 저장소. 내 커밋 하나와 원격의 커밋 둘이 따로 쌓였고, 작업 폴더는 깨끗하다. other는 같은 원격에 보내는 다른 사본이고, save는 파일 하나를 고쳐 커밋한다. */
export function remote() {
  const base = path.join(realpathSync(env.dir), "remote"), [root, bare, other] = ["sample", "origin.git", "other"].map((name) => path.join(base, name)) as [string, string, string];
  const put = (file: string, text: string, at = root) => { mkdirSync(path.dirname(path.join(at, file)), { recursive: true }); writeFileSync(path.join(at, file), text); };
  const save = (file: string, text: string, subject: string, at = root) => { put(file, text, at); git(at, "add", "-A"); git(at, "commit", "-q", "-m", subject); return git(at, "rev-parse", "HEAD").trim(); };
  for (const at of [root, bare, other]) mkdirSync(at, { recursive: true });
  git(bare, "init", "-q", "--bare", "-b", "main"); init(root); init(other);
  put("src/a.ts", "const a = 1;\nconst b = 2;\nconst c = 3;\n"); save("README.md", "# 견본\n", "처음"); git(root, "branch", "feature/login"); git(root, "branch", "정리");
  git(root, "remote", "add", "origin", bare); git(root, "push", "-q", "-u", "origin", "main", "feature/login");
  git(other, "remote", "add", "origin", bare); git(other, "fetch", "-q"); git(other, "switch", "-q", "main");
  save("docs/one.md", "하나\n", "원격의 커밋 하나", other); save("docs/two.md", "둘\n", "원격의 커밋 둘", other); git(other, "push", "-q");
  save("mine.md", "내 것\n", "내 커밋"); git(root, "fetch", "-q");
  return { root, bare, other, put, save };
}

/** 충돌을 시험하는 글. 앞의 충돌은 서로 다른 낱말이라 저절로 합쳐지고, 뒤의 충돌은 사람이 골라야 한다. only와 own은 한쪽만 고친다. */
export const fee = ({ free = 100, base = 10, far = 1, only = 1, own = 1 } = {}) => [`const free = ${free}, base = ${base};`, ...Array.from({ length: 12 }, (_, i) => `const gap${i} = ${i};`), `const far = ${far};`, ...Array.from({ length: 12 }, (_, i) => `const rest${i} = ${i};`), `const only = ${only};`, "const between = 0;", "const more = 0;", `const own = ${own};`].join("\n") + "\n";
/** CP949로 적은 「가나」 뒤에 한 글자를 더한 줄과, 그대로인 「다라」 */
export const legacy = (...more: number[]) => Buffer.from([0xb0, 0xa1, 0xb3, 0xaa, ...more, 0x0a, 0xb4, 0xd9, 0xb6, 0xf3, 0x0a]);

/** main과 feature/shipping이 같은 곳을 다르게 고친 저장소. 충돌은 넷이다: 그림, CP949인 글, 내가 지운 파일, 두 곳에서 부딪히는 src/fee.ts. torn이면 합치다 멈춰 있다. */
export function split(torn = false) {
  const root = path.join(realpathSync(env.dir), "split"), put = (file: string, data: string | Buffer) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), data); };
  const save = (subject: string) => { git(root, "add", "-A"); git(root, "commit", "-q", "-m", subject); return git(root, "rev-parse", "HEAD").trim(); };
  mkdirSync(root); init(root);
  put("assets/logo.png", png(16, 16)); put("data/legacy.txt", legacy()); put("docs/old.md", "# 옛 안내\n\n사흘 걸립니다.\n"); put("src/fee.ts", fee()); put("README.md", "# 견본\n"); save("처음");
  git(root, "switch", "-q", "-c", "feature/shipping");
  put("assets/logo.png", png(40, 24)); put("data/legacy.txt", legacy(0xb4, 0xd9)); put("docs/old.md", "# 옛 안내\n\n이틀 걸립니다.\n"); put("docs/new.md", "# 새 안내\n"); put("src/fee.ts", fee({ free: 200, far: 3, only: 2 })); const theirs = save("무료 기준을 올림");
  git(root, "switch", "-q", "main");
  put("assets/logo.png", png(32, 32)); put("data/legacy.txt", legacy(0xb6, 0xf3)); git(root, "rm", "-q", "docs/old.md"); put("src/fee.ts", fee({ base: 20, far: 2, own: 2 })); const mine = save("기본 요금을 올림");
  if (torn) try { git(root, "merge", "feature/shipping"); } catch { /* 충돌하면 1로 끝난다. */ }
  return { root, put, mine, theirs };
}

/** 차례를 도는 가짜 에이전트(`#edit`)에게 고칠 것을 놓아 준다(null이면 지운다). 시작할 때의 모습을 다 남긴 뒤에 고치게 한다. data는 그 봇이 도는 Relay의 자료 폴더, also는 그때 함께 할 일이다. */
export async function editInTurn(root: string, files: Record<string, string | null>, { data = env.dir, also }: { data?: string; also?: () => void } = {}) {
  const turns = path.join(data, "bots", ".turns"), order = path.join(root, ".git/fake-edit.json");
  const begun = (run: string) => { try { return (JSON.parse(readFileSync(path.join(turns, run, "turn.json"), "utf8")) as { endedAt?: number }).endedAt === undefined; } catch { return false; } };
  await expect.poll(() => existsSync(turns) && readdirSync(turns).some(begun), { timeout: 30_000 }).toBe(true);
  also?.();
  writeFileSync(`${order}.tmp`, JSON.stringify(files)); renameSync(`${order}.tmp`, order);
}
/** 저장소를 프로젝트 폴더로 둔 가짜 봇이 차례 하나를 도는 동안 파일을 고치게 하고, 채팅 창이 그 대화를 열게 한다(useFakeAgents). 대화의 번호를 돌려준다. */
export async function botTurn(page: Page, root: string, files: Record<string, string | null>, also?: () => void) {
  const { bot } = await api("/api/v1/bots/native", { name: "개발 봇", level: "work", projectPaths: [root] });
  let id = "";
  // 봇이 저장소에 등록될 때까지 되풀이한다.
  await expect(async () => { id = (await api("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${bot.id}` }, text: "#edit 고쳐 줘" })).thread.id; }).toPass({ timeout: 20_000 });
  await editInTurn(root, files, { also });
  await finished(page, id);
  await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  return id;
}

/** 저장소를 고른 채 연다. 콘솔 오류를 모아 돌려준다. */
export async function open(page: Page, root: string | null, at = "/?window=git") {
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.addInitScript((root) => { if (root && !localStorage.getItem("relay-git-v1")) localStorage.setItem("relay-git-v1", JSON.stringify({ repo: { path: root, name: "sample" } })); }, root);
  await page.goto(env.url + at);
  return errors;
}
