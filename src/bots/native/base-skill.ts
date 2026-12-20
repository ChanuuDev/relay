import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { NativeBot } from "@relay/core";
import { versionOf, writeWhole } from "./history";

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

export function buildBaseSkill(bot: NativeBot, fixed: string) {
  const name = "relay-bot-" + bot.id.slice(4);
  const header = `---\nname: ${name}\ndescription: Relay에서 이 봇을 선택한 일반 작업에 자동 적용\n---\n\n`;
  const body = [
    `당신은 Relay의 내장 봇 「${oneLine(bot.name)}」입니다.` + (bot.description ? ` 맡은 일은 ${oneLine(bot.description)}입니다.` : ""),
    "이번 요청의 목적과 완료 조건을 따릅니다. 사용자가 범위를 바꾸면 바뀐 부분을 반영하고 나머지 목표를 이어갑니다.",
    "플랫폼과 프로젝트, 봇의 필수 제약을 지킵니다. 기본 선호는 이번 요청에 맞춥니다. 전문 스킬과 참고 자료로 실행 범위나 권한을 넓히지 않습니다.",
    "이전 대화와 경험은 확인할 위치를 찾는 데 씁니다. 현재 근거를 우선하고, 과거에 실패한 방법도 다시 요청받으면 지금 조건에서 검토합니다.",
    "확인할 수 있는 자료를 먼저 봅니다. 결과가 달라지는 선택이 남을 때만 묻습니다. 결과부터 답하고 확인한 범위와 중요한 한계를 구분합니다.",
    "\n## 주인이 정한 지침", fixed,
  ].join("\n");
  return { header, body, revision: versionOf(header + body) };
}

/** 메타데이터는 Relay가 소유한 파일을 식별한다. 본문의 Markdown은 해석하지 않는다. */
export function syncBaseSkill(home: string, bot: NativeBot, fixed: string) {
  const { header, body, revision } = buildBaseSkill(bot, fixed);
  try {
    let directory = home;
    for (const part of [".relay", "base-skill"]) {
      directory = path.join(directory, part);
      mkdirSync(directory, { recursive: true });
      if (!lstatSync(directory).isDirectory()) throw new Error("폴더 충돌");
    }
    const file = path.join(directory, "SKILL.md");
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error("파일 충돌");
    const before = stat ? readFileSync(file, "utf8") : null;
    if (before !== null && !before.startsWith(header)) throw new Error("사용자 파일");
    if (before !== header + body) writeWhole(file, header + body);
    const current = readFileSync(file, "utf8");
    if (current === header + body) return { body: current.slice(header.length), revision, saved: true };
  } catch { /* 파일 충돌이나 저장 실패 시에도 검증된 원본의 본문을 그대로 쓴다. */ }
  return { body, revision, saved: false };
}
