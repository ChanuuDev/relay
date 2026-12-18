import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { environment, readDataMark } from "../environment";
import type { Candidate, Verification } from "../release/manifest";

export type Checks = { name: string; passed: boolean; against: string | null }[];
export function checksIn(folder: string, candidate: Candidate): Checks {
  const records = [...candidate.verification];
  for (const file of readdirSync(folder).filter(name => /^verification-[\w-]+\.json$/.test(name))) {
    const record = JSON.parse(readFileSync(path.join(folder, file), "utf8")) as Verification & { candidate: string };
    if (record.candidate === candidate.id && typeof record.passed === "boolean") records.push(record);
  }
  const latest = new Map<string, Checks[number]>();
  for (const { name, passed, against } of records.sort((a, b) => a.at.localeCompare(b.at))) latest.set(name, { name, passed, against });
  return [...latest.values()];
}
export function stageStatus(directory: string) {
  const { mark } = environment();
  if (!mark) return {};
  const data = readDataMark(directory);
  let checks: Checks = [];
  try {
    const summary = JSON.parse(readFileSync(path.join(mark.root, "releases", mark.candidate, "staged.json"), "utf8"));
    if (summary.id === mark.candidate && Array.isArray(summary.checks)) checks = summary.checks;
  } catch { /* 예전 시험 후보에는 확인 기록이 없다. */ }
  return { stage: { candidate: mark.candidate, generation: data?.generation, takenAt: data?.takenAt, checks } };
}
