import { lowerText, queryTerms, tokenize, type LexicalIndex } from "./text.js";

// 숫자가 든 일반 문자열은 계속 낱말 색인에서 거른다. 단위가 분명한 값만 별도로 비교한다.
const QUANTITY = /(?<![\w.+-])([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|열(?=\s+도)|십(?=\s+도))[ \t]*(만[ \t]*)?(밀리초|시간|분|초|ms|퍼센트|%|°[cf]|℃|도|°|개|건|회|번|명|장|줄|열|포인트|픽셀|px|센티미터|미터|cm|mm|km|m|gb|mb|kb)(?![a-z0-9_])/giu;
const SCALE: Record<string, [unit: string, factor: number]> = {
  밀리초: ["ms", 1], 초: ["ms", 1000], 분: ["ms", 60000], 시간: ["ms", 3600000],
  미터: ["mm", 1000], m: ["mm", 1000], 센티미터: ["mm", 10], cm: ["mm", 10], km: ["mm", 1000000],
  픽셀: ["px", 1], 퍼센트: ["%", 1], 번: ["회", 1], "°": ["도", 1], "℃": ["°c", 1],
};
type Occurrence = { at: number; value: string };
export function quantityOnly(query: string): boolean {
  const rest = query.replace(QUANTITY, "").trim();
  return rest !== query && /^(씩|마다)?$/.test(rest);
}

/** 글자 그대로 찾을 때도 15°가 115°나 15°C의 일부로 걸리지 않게 한다. 두 인자는 소문자다. */
export function literalOffset(text: string, query: string): number {
  let at = text.indexOf(query);
  if (at < 0 || !quantityOnly(query)) return at;
  while (at >= 0) {
    const prev = text[at - 1] ?? "", next = text[at + query.length] ?? "";
    if (!/[\d.+-]/.test(prev) && !(query.endsWith("°") && /[cf]/i.test(next))) return at;
    at = text.indexOf(query, at + 1);
  }
  return -1;
}

function quantities(text: string): Occurrence[] {
  const out: Occurrence[] = [];
  for (const m of text.matchAll(QUANTITY)) {
    const unit = m[3]!;
    const n = Number(m[1]!.replace(/,/g, "").replace(/^[열십]$/, "10"));
    const [name, scale] = SCALE[unit] ?? [unit, 1];
    const amount = n * scale * (m[2] ? 10000 : 1);
    if (Number.isFinite(amount)) out.push({ at: m.index!, value: amount + name });
  }
  return out;
}

// 같은 개념의 표기는 한 번만 센다. 동의어 하나만으로 무관한 메모를 후보에 넣지 않는다.
const aliases = new Map<string, string[]>();
for (const group of [
  ["사진", "이미지", "그림"], ["키우기", "키우다", "확대", "줌", "zoom"], ["줄이기", "축소"],
  ["차트", "그래프", "chart"], ["개수", "갯수", "건수", "수량"], ["점", "포인트"],
  ["휴대폰", "스마트폰", "모바일", "핸드폰", "폰"], ["무인단말", "키오스크", "kiosk"],
  ["블루투스", "bluetooth", "ble"], ["와이파이", "wi-fi", "wifi"], ["컴퓨터", "pc"],
  ["회전", "돌리기", "돌려", "돌린", "돌림", "돌리"], ["간격", "주기", "마다", "씩"],
  ["문", "도어", "door"], ["열린", "열려", "열림"], ["닫힌", "닫혀", "닫힘"],
  ["동영상", "영상", "비디오"], ["목록", "리스트"], ["지속시간", "지속 시간", "있던 시간", "경과 시간"],
  ["호출", "부르기", "부르면"], ["알림", "통지", "알려줘", "알려주는"],
  ["이력", "내역", "기록"], ["표", "그리드", "테이블"], ["기간", "구간"],
  ["좌우", "양쪽", "좌·우", "왼쪽·오른쪽"], ["업로드", "전송", "보내기"],
  ["이동", "옮기기", "옮긴", "이사"], ["저장", "보관"], ["누락", "결측", "빠진"],
  ["중단", "끊김", "두절", "단절"], ["오류", "에러", "error"],
]) for (const word of group) aliases.set(word, group);

type Group = { word: string; forms: string[]; quantity?: boolean };
function groupsOf(query: string): Group[] {
  const groups: Group[] = [];
  const seen = new Set<string>();
  for (const { value } of quantities(query)) {
    if (!seen.has(value)) groups.push({ word: value, forms: [], quantity: true });
    seen.add(value);
  }
  const rest = query.replace(QUANTITY, " ").replace(/무인\s+단말/g, "무인단말");
  const raw = queryTerms(rest).raw;
  for (const single of rest.matchAll(/(?:^|\s)(문|점|폰|표)(?:이|을|는|가|에서)?(?=\s|$)/g)) raw.push(single[1]!);
  for (const term of raw) {
    const word = term.replace(/^([문점폰표])(?:이|을|는|가|에서)$/, "$1");
    const base = aliases.has(word) ? word : tokenize(word)[0] ?? word;
    if (seen.has(base) || base.length > 60) continue;
    const forms = new Set([base, term, ...(aliases.get(base) ?? [])]);
    const stem = base.replace(/(했는데|려는데|하려면|하려고|에서의|했지|할까|하면|하려|하는|한|된|할|해|하고|되는|같은|인데|인지|이라|하고자|했어|거나|으면|려면|어도|아서|어서|는데|으로|다가|가며|처럼|마다|하게|해서|까지|부터)$/, "");
    if (stem.length >= 2 && stem !== base) {
      forms.add(stem);
      for (const alt of aliases.get(stem) ?? []) forms.add(alt);
    }
    groups.push({ word: base, forms: [...forms] });
    for (const form of forms) seen.add(form);
  }
  return groups.slice(0, 20);
}

type Point = { at: number; group: number; strength: number };
export type PassageHit = { score: number; at: number; exact: boolean; count: number; quantity: boolean };
const measured = new WeakMap<object, Occurrence[]>();

/** 같은 창 안에서 서로 다른 검색어가 가까울수록 가산한다. 반복 횟수로 긴 메모가 앞서지 않게 한다. */
export function rankPassages(index: LexicalIndex, input: string): Map<string, PassageHit> {
  const query = lowerText(input).trim(), groups = groupsOf(query);
  const hits = new Map<string, PassageHit>();
  if (!groups.length) return hits;
  const points = new Map<string, Point[]>(), df = groups.map(() => 0);
  const hasQuantity = groups.some(group => group.quantity);
  for (const doc of index.docs.values()) {
    const found: Point[] = [];
    let values: Occurrence[] = [];
    if (hasQuantity) {
      values = measured.get(doc) ?? [...quantities(doc.lower), ...quantities(doc.lowerTitle).map(item => ({ ...item, at: -1 }))];
      measured.set(doc, values);
    }
    groups.forEach(({ word, forms, quantity }, group) => {
      const before = found.length;
      if (quantity) {
        for (const item of values) if (item.value === word) found.push({ at: item.at, group, strength: 1 });
      } else for (const form of forms) {
        let at = -1;
        while ((at = doc.lower.indexOf(form, at + 1)) !== -1 && found.length - before < 128) {
          if (form.length === 1 && form !== "씩" && /[가-힣]/.test(doc.lower[at - 1] ?? "")) continue;
          found.push({ at, group, strength: form === word ? 1 : 0.82 });
        }
      }
      if (found.length > before) df[group]!++;
    });
    if (found.length) points.set(doc.id, found);
  }
  const weights = groups.map((g, i) => (g.quantity ? 1.6 : 1) * (1 + Math.log((index.docs.size + 1) / (1 + df[i]!))));
  const total = weights.reduce((sum, w) => sum + w, 0);
  for (const [id, list] of points) {
    const text = index.docs.get(id)!.lower;
    const literal = literalOffset(text, query);
    list.sort((a, b) => a.at - b.at);
    const last = new Map<number, Point>();
    let best = 0, at = 0, count = 0, quantity = false;
    for (const point of list) {
      last.set(point.group, point);
      let sum = 0, first = point.at, amount = false;
      for (const [group, p] of last) {
        if (point.at - p.at > 180) { last.delete(group); continue; }
        first = Math.min(first, p.at);
        sum += weights[group]! * p.strength;
        if (groups[group]!.quantity) amount = true;
      }
      const score = sum / total * (1 - (point.at - first) / 720);
      if (score > best) { best = score; at = first; count = last.size; quantity = amount; }
    }
    const exact = literal >= 0 && !/[가-힣a-z0-9_]/.test(text[literal - 1] ?? "");
    hits.set(id, { score: best, at: exact ? literal : at, exact, count, quantity });
  }
  return hits;
}
