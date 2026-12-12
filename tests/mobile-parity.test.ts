import { expect, test } from "bun:test";
import ts from "typescript";
import { Glob } from "bun";
import path from "node:path";
import { APP_IDS } from "../src/web/lib/app-config";
import { EXCLUDED, PARITY, type Parity } from "./mobile-parity";

/* 모바일에서 빠진 기능이 없는지 보는 문. 코드에서 스토어의 동작과 우클릭 메뉴의 항목을 모두 뽑아 대응표(mobile-parity.ts)와 견주고,
   대응표가 가리키는 모바일 시험이 정말 있는지 본다. 시험이 통과하는지는 Playwright가 본다. */

const root = path.join(import.meta.dir, "..");
const read = (pattern: string) => [...new Glob(pattern).scanSync({ cwd: root })].map((file) => file.replaceAll("\\", "/")).filter((file) => !/generated|(^|\/)zz-/.test(file)).sort();

/** zustand 스토어마다 동작(함수인 값)의 이름. `create<타입>()`의 타입에서 읽는다. */
async function actions() {
  const found = new Set<string>();
  for (const file of read("src/web/**/*.{ts,tsx}")) {
    const text = await Bun.file(path.join(root, file)).text();
    if (!text.includes("create<")) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const types = new Map<string, ts.TypeNode | ts.NodeArray<ts.TypeElement>>();
    source.forEachChild((node) => { if (ts.isInterfaceDeclaration(node)) types.set(node.name.text, node.members); else if (ts.isTypeAliasDeclaration(node)) types.set(node.name.text, node.type); });
    const members = (type?: ts.TypeNode | ts.NodeArray<ts.TypeElement>): ts.TypeElement[] => {
      if (!type) return [];
      if (!("kind" in type)) return [...type];
      if (ts.isTypeLiteralNode(type)) return [...type.members];
      if (ts.isIntersectionTypeNode(type)) return type.types.flatMap((one) => members(one));
      if (ts.isTypeReferenceNode(type)) return members(types.get(type.typeName.getText()));
      throw new Error(`${file}: 읽지 못하는 스토어 타입 ${type.getText()}`);
    };
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        let call: ts.Node = node.initializer;
        while (ts.isCallExpression(call) && ts.isCallExpression(call.expression)) call = call.expression;
        if (ts.isCallExpression(call) && call.expression.getText() === "create") for (const member of members(call.typeArguments?.[0])) {
          if (ts.isMethodSignature(member) || (ts.isPropertySignature(member) && member.type && ts.isFunctionTypeNode(member.type))) found.add(`${node.name.text}.${member.name!.getText()}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

/** 메뉴를 만드는 구성 요소마다 고를 수 있는 항목의 이름. */
async function menus() {
  const found = new Set<string>();
  for (const file of read("src/web/**/*.tsx")) {
    const text = await Bun.file(path.join(root, file)).text();
    for (const match of text.matchAll(/kind: "(?:item|radio)"(?: as const)?,\s*id: (?:"([^"]+)"|`([^`]+)`)/g)) found.add(`${path.basename(file, ".tsx")}:${match[1] ?? match[2]}`);
  }
  return found;
}

/** 모바일 시험: 제목의 앞머리(`ID: …`) → 그 ID를 가진 시험들의 제목과 본문. */
async function proofs() {
  const found = new Map<string, string>();
  for (const file of read("tests/mobile*.spec.ts")) {
    const text = await Bun.file(path.join(root, file)).text(), source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && node.expression.getText() === "test" && node.arguments.length >= 2) {
        const id = /^["`']([\w][\w\- ]*): /.exec(node.arguments[0]!.getText())?.[1];
        if (!id) throw new Error(`${file}: 시험 이름에 ID가 없습니다: ${node.arguments[0]!.getText()}`);
        found.set(id, `${found.get(id) ?? ""}\n${node.getText()}`);
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

const rows: Parity[] = Object.values(PARITY).flat();
const minus = (all: Iterable<string>, known: ReadonlySet<string>) => [...all].filter((item) => !known.has(item)).sort();

test("앱의 모든 동작과 메뉴 항목에 모바일에서 하는 길이 있거나, 없어도 되는 까닭이 있다", async () => {
  const code = new Set([...await actions(), ...await menus()]);
  expect(code.size).toBeGreaterThan(250);
  const covered = new Set([...rows.flatMap((row) => [...(row.call ?? []), ...(row.menu ?? [])]), ...Object.keys(EXCLUDED)]);
  expect({ 대응이_없음: minus(code, covered) }).toEqual({ 대응이_없음: [] });
  // 코드에서 사라진 이름이 표에 남아 있지 않다.
  expect({ 코드에_없음: minus(covered, code) }).toEqual({ 코드에_없음: [] });
  // 길이 있다고 적은 것을 빼지도 않는다.
  expect(rows.flatMap((row) => [...(row.call ?? []), ...(row.menu ?? [])]).filter((item) => item in EXCLUDED)).toEqual([]);
});

test("모든 앱의 기능마다 데스크톱과 모바일의 길, 조건과 결과, 시험이 빠짐없이 적혀 있다", () => {
  expect(Object.keys(PARITY).sort()).toEqual(["shell", ...APP_IDS].sort());
  for (const [app, list] of Object.entries(PARITY)) {
    expect(list.length).toBeGreaterThan(0);
    for (const row of list) {
      expect(row.id.startsWith(`${app}.`)).toBe(true);
      for (const value of [row.name, row.desktop, row.mobile, row.needs, row.ends]) expect(value.trim().length).toBeGreaterThan(0);
      expect(Object.keys(row.proof).length).toBeGreaterThan(0);
    }
  }
  expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  for (const reason of Object.values(EXCLUDED)) expect(reason.trim().length).toBeGreaterThan(3);
});

test("대응표가 가리키는 모바일 시험이 있고, 그 기능을 실제로 만진다", async () => {
  const known = await proofs(), wrong: string[] = [];
  for (const row of rows) for (const [id, text] of Object.entries(row.proof)) {
    const body = known.get(id);
    if (!body) wrong.push(`${row.id}: 시험 「${id}」이 없습니다`);
    else if (!body.includes(text)) wrong.push(`${row.id}: 시험 「${id}」에 「${text}」가 없습니다`);
  }
  expect(wrong).toEqual([]);
  // 모바일 시험은 모두 어느 기능의 증거다. 아무 기능도 가리키지 않는 시험이 남지 않는다.
  const used = new Set(rows.flatMap((row) => Object.keys(row.proof)));
  expect(minus(known.keys(), used)).toEqual([]);
});
