import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { MAX_NATIVE_BOT_MEMORY, nativeBotMemoryName, type NativeBot } from "@relay/core";
import { versionOf } from "./history";
import { allowedProject, roomPlace, type MemoryPlace } from "./memory-place";
import type { BotRunScope } from "./store";

type Source = Pick<MemoryPlace, "kind" | "directory" | "id">;
type Doc = { stamp: string; text: string; version: string };
type Hint = { score: number; source: Source; name: string; excerpt: string; version: string; key: string };
export type References = Record<string, string>;
export const sourceKey = (id: string, name: string) => versionOf(JSON.stringify([id, name]));
const cache = new Map<string, Doc>();
const secret = /(?:password|passwd|secret|bearer|private key|api[ _-]?key|access[ _-]?token|비밀번호|비밀키|인증키|토큰|[\w.+-]+@[\w.-]+\.\w+|01[016789][ -]?\d{3,4}[ -]?\d{4}|[A-Za-z0-9_+-]{32,})/i;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const stop = /^(?:다시|수정|해줘|확인|진행|이번|원인|문제|여기|저게|그거|바꿔|다른|해주세요|있어요|있습니다|어떻게|해봐|그대로|please|the|this|that|fix|check)$/i;
function terms(text: string) {
  const words = text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) ?? [];
  return [...new Set(words.map(w => w.replace(/(?<=[가-힣]{2})(에는|에도|에서|으로|부터|은|는|이|가|을|를|에|도|만|의)$/u, "")).filter(w => !stop.test(w)))].slice(0, 32);
}

function document(file: string, verify = false): Doc {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_NATIVE_BOT_MEMORY * 4) throw new Error("기억 파일을 확인할 수 없습니다.");
  const stamp = [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join("/");
  const old = cache.get(file);
  if (!verify && old?.stamp === stamp) return old;
  const text = readFileSync(file, "utf8");
  const doc = { stamp, text, version: versionOf(text) };
  if (cache.size >= 128) cache.delete(cache.keys().next().value!);
  cache.set(file, doc);
  return doc;
}

export function sourcesOf(root: string, bot: NativeBot, scope: BotRunScope) {
  const sources: Source[] = [];
  if (!scope.memory) return sources;
  sources.push({ kind: "bot", id: "bot", directory: path.join(root, bot.id, "memory") });
  if (scope.workDir || bot.projectPaths.length === 1) sources.push(allowedProject(root, bot, scope.workDir));
  const room = roomPlace(root, bot.id, scope);
  if (room) sources.push(room);
  return sources;
}

const labels = { bot: "봇", project: "프로젝트", room: "대화방" };
/** 파일명과 문장은 엔진 입력에서만 사용한다. 세션에는 식별값과 버전만 남긴다. */
export function selectMemoryHints(sources: Source[], request: string, recent: string, prior: References = {}, previousTopic: string[] = [], previousRoom?: References) {
  const words = terms(request);
  const follow = !words.length || /저게|그거|아까|이전|그 부분|그 방법|같은|또 다른/.test(request);
  const topic = follow ? previousTopic : words.map(versionOf);
  const older = follow && !previousTopic.length ? terms(recent.slice(-900)).map(versionOf) : previousTopic;
  const candidates: Hint[] = [], errors = new Set<string>(), notices: string[] = [];
  const room: References = {};
  const refs = { ...prior }, pending = new Set(Object.keys(prior)), current: References = {};
  const counts = { bot: 0, project: 0, room: 0 };
  for (const source of sources) {
    const failed = () => errors.add(labels[source.kind]);
    let names: string[];
    try {
      names = readdirSync(source.directory).filter(n => /\.md$/i.test(n)).sort();
    } catch (e) { if (!missing(e)) failed(); continue; }
    let index: Doc | undefined;
    const links = new Map<string, string>();
    if (names.includes("MEMORY.md")) {
      try {
        index = document(path.join(source.directory, "MEMORY.md"));
        for (const line of index.text.split(/\r?\n/)) {
          const link = /\[[^\]]+\]\((?:\.\/)?([^/\\)]+\.md)\)/i.exec(line);
          if (link) links.set(link[1]!, line);
        }
      } catch { failed(); }
    }
    for (const name of names) {
      const key = sourceKey(source.id, name);
      try {
        if (nativeBotMemoryName(name) !== name) continue;
        const doc = document(path.join(source.directory, name), key in prior);
        const description = links.get(name) ?? "";
        const version = description ? versionOf(doc.version + index!.version) : doc.version;
        current[key] = version;
        if (source.kind === "room") {
          room[key] = version;
          if (previousRoom && previousRoom[key] !== version && !prior[key] && !secret.test(name) && notices.length < 5) {
            notices.push(JSON.stringify({ 대화방: `바뀐 것: ${name}` }));
          }
        }
        pending.delete(key);
        if (prior[key] === version) continue;
        if (prior[key]) {
          notices.push(`기록 ${key}이 바뀌었습니다. 이전 결론을 현재 자료로 다시 확인합니다.`);
          delete refs[key];
        }
        if (secret.test(name)) continue;
        const lines = doc.text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !secret.test(line));
        const hits = (text: string) => {
          const lower = text.toLowerCase();
          const n = words.filter(w => lower.includes(w)).length;
          return n * 4 + (follow && older.length && terms(lower).some(w => older.includes(versionOf(w))) ? 2 : 0);
        };
        let score = hits(name.replace(/\.md$/i, "")), excerpt = "";
        for (const line of [...lines, description]) {
          if (!line || secret.test(line) || (name === "MEMORY.md" && /\]\(.*\.md\)/.test(line))) continue;
          const weight = hits(line);
          if (weight > score || (weight === score && !excerpt)) { score = weight; excerpt = line; }
        }
        if (!score) continue;
        if (!excerpt || Array.from(excerpt).length > 160) excerpt = "전체 문맥은 relay self memory show 명령으로 확인합니다.";
        candidates.push({ source, key, name, version, score, excerpt });
      } catch { failed(); }
    }
  }
  if (!errors.size) for (const key of pending) {
    notices.push(`기록 ${key}이 삭제됐습니다. 이전 결론을 다시 쓰려면 현재 자료에서 독립적으로 확인합니다.`);
    delete refs[key];
  }
  const lines: string[] = [], seen = new Set<string>();
  for (const { source, key, name, version, excerpt } of candidates.sort((a,b) => b.score - a.score)) {
    if (lines.length >= 5) break;
    if (seen.has(excerpt)) continue;
    const line = JSON.stringify({ 범위: labels[source.kind], 출처: name, 번호: key, 버전: version, 기록: excerpt });
    if ([...lines, line].join("\n").length > 1200) continue;
    try {
      const doc = document(path.join(source.directory, name), true);
      if (doc.version !== version && versionOf(doc.version + document(path.join(source.directory, "MEMORY.md"), true).version) !== version) throw new Error();
    } catch { errors.add(labels[source.kind]); continue; }
    lines.push(line);
    seen.add(excerpt);
    counts[source.kind]++;
    refs[key] = version;
  }
  if (errors.size) notices.push(`${[...errors].join("·")} 기억 일부를 읽지 못했습니다. 해당 자료를 요청받으면 누락을 알립니다.`);
  return { refs, room: errors.size ? { ...previousRoom, ...room } : room, topic, counts, notices, lines, current, errors: [...errors] };
}
