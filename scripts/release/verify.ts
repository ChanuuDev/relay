import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { currentRelease, type Verification } from "../../src/release/manifest";
import { loadIndex } from "./index-file";

/* 후보를 확인한 기록 하나를 적는다. 무엇을 기준으로 확인했는지(그때의 운영 릴리스와 스냅샷)를 함께 남겨, 운영이 바뀌면 다시 확인하게 한다.
   bun scripts/release/verify.ts --candidate <후보 ID> --name upgrade|clients|staging|reproduce --result pass|fail [--snapshot <ID>] [--note <글>] [--index <파일>] --out <파일> */

const { values } = parseArgs({ options: { candidate: { type: "string" }, name: { type: "string" }, result: { type: "string" }, snapshot: { type: "string" }, note: { type: "string" }, index: { type: "string" }, out: { type: "string" } } });
if (!values.candidate || !["upgrade", "clients", "staging", "reproduce"].includes(values.name ?? "") || !["pass", "fail"].includes(values.result ?? "") || !values.out) throw new Error("--candidate, --name, --result, --out을 확인하세요.");
const record: Verification & { candidate: string } = { candidate: values.candidate, name: values.name!, passed: values.result === "pass", against: currentRelease(await loadIndex(values.index))?.id ?? null,
  snapshot: values.snapshot ?? null, at: new Date().toISOString(), ...(values.note ? { note: values.note } : {}) };
writeFileSync(values.out, `${JSON.stringify(record, null, 2)}\n`);
console.log(`${record.name}: ${record.passed ? "통과" : "실패"} · 기준 ${record.against ?? "없음"}`);
