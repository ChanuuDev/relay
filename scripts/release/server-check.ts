import { readFileSync, writeFileSync } from "node:fs";
import { Api, compare, crawl, fill } from "./sample";

/* 운영 서버 안의 일회용 컨테이너에서 도는 쪽(deploy/verify-upgrade.sh가 부른다). 실제 자료를 다루므로 값은 출력하지 않고 건수와 종류만 적는다.
   read <파일>          API가 보여 주는 것을 모두 읽어 파일에 둔다
   fill                 새 자료를 몇 건 저장한다
   same <앞> <뒤>       앞에 있던 것이 뒤에도 그대로인지 본다
   back <쓴 뒤> <되돌린 뒤>  되돌린 옛 버전이 보여 주는 것이 새 버전의 것과 같은지, 못 읽는 것은 없는지 본다 */

const [action = "", ...files] = process.argv.slice(2);
const api = () => new Api(process.env.CHECK_URL!, process.env.CHECK_TOKEN!);
const load = (file: string) => new Map(JSON.parse(readFileSync(file, "utf8")) as [string, unknown][]);
/** ID와 주소의 값은 지우고 어느 자리인지만 남긴다. */
const plain = (text: string) => text.replace(/[0-9a-f]{64}|(?:[a-z]+_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\/(?:sessions|blueprints|chats|rooms)\/[^/ ?]+/g, (found) => (found.startsWith("/") ? `${found.slice(0, found.lastIndexOf("/"))}/<ID>` : "<ID>"));
/** 어떤 자리를 몇 곳 읽었는지 */
function tally(seen: Map<string, unknown>) {
  const counts = new Map<string, number>();
  for (const route of seen.keys()) { const kind = route.split("?")[0]!.split("/")[3]!; counts.set(kind, (counts.get(kind) ?? 0) + 1); }
  return [...counts].map(([kind, count]) => `${kind} ${count}`).join(" · ");
}
function judge(problems: string[]) {
  const kinds = new Map<string, number>();
  for (const problem of problems) { const text = plain(problem).replace(/\[\d+\]/g, "[]"); kinds.set(text, (kinds.get(text) ?? 0) + 1); }
  for (const [text, count] of [...kinds].slice(0, 40)) console.log(`  ✗ ${text}${count > 1 ? ` (${count}곳)` : ""}`);
  console.log(`  달라진 곳 ${problems.length}건`);
  process.exit(problems.length ? 1 : 0);
}

if (action === "read") { const seen = await crawl(api()); writeFileSync(files[0]!, JSON.stringify([...seen])); console.log(`  ${seen.size}곳을 읽었습니다: ${tally(seen)}`); }
else if (action === "fill") { await fill(api(), Number(files[0] ?? 2)); console.log("  새 자료를 저장했습니다."); }
else if (action === "same") judge(compare(load(files[0]!), load(files[1]!)));
else if (action === "back") { const written = load(files[0]!), back = load(files[1]!); judge(compare(back, written).concat([...written.keys()].filter((route) => !back.has(route)).map((route) => `${route} · 읽지 못했습니다`))); }
else process.exit(2);
