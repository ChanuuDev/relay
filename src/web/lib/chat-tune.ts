import type { NativeBotEffort, NativeBotModels, NativeBotView } from "@relay/core";
import type { ChatTune } from "./chat";
import { effortsOf } from "./native-bots";

type Base = Pick<NativeBotView, "model" | "effort">;
export const effectiveEffort = (bot: Base, tune: ChatTune) =>
  tune.effort ?? (!tune.model || tune.model === bot.model ? bot.effort : null);

export type TuneChoice = "model" | "effort" | "persistent";
type Choice = { pick: TuneChoice; task?: string } | { error: string } | { tune: ChatTune; task?: string };

/** 모델 목록의 지원 여부와 사용자가 고른 강도를 구분한다. 기본 모델을 추측해 바꾸지 않는다. */
export function commandTune(name: TuneChoice, argument: string, bot: Base, tune: ChatTune, listed: NativeBotModels | undefined, previous?: NativeBotEffort | null): Choice {
  const current = tune.model ?? bot.model;
  const supported = effortsOf(listed, current);
  if (name === "persistent") {
    const active = effectiveEffort(bot, tune) === "persistent";
    const toggle = argument.toLowerCase();
    if (toggle === "off" || (!toggle && active)) {
      if (!active) return { tune };
      const base = effectiveEffort(bot, { ...tune, effort: null });
      const restore = previous && previous !== "persistent" && supported.includes(previous) ? previous
        : base !== "persistent" ? null : supported.find(item => item === "medium") ?? supported.find(item => item !== "persistent");
      if (restore === undefined) return { error: "다른 추론 강도를 지원하는 모델을 골라 주세요." };
      return { tune: { model: tune.model, effort: restore } };
    }
    const task = toggle === "on" ? "" : argument;
    if (!supported.includes("persistent")) {
      if (!listed?.models.some(model => model.efforts.includes("persistent"))) return { error: "현재 Codex 모델 목록에서 지속 모드를 지원하는 모델을 찾지 못했습니다." };
      return { pick: "persistent", task };
    }
    return { tune: { model: tune.model, effort: "persistent" }, task };
  }
  if (!argument) return { pick: name };
  let model = tune.model, level = argument;
  if (name === "model") {
    const args = argument.split(/\s+/);
    const id = args[0]!.startsWith("--") ? undefined : args.shift();
    if (id) {
      model = id === "default" ? null : id;
      if (model && !listed?.models.some(item => item.id === model)) return { error: "모델 목록에 없는 이름입니다. /model에서 모델을 골라 주세요." };
    }
    if (!args.length) return { tune: { model, effort: null } };
    const flag = /^--reasoning(?:=|\s+)(\S+)$/.exec(args.join(" "));
    if (!flag) return { error: "/model 모델명 --reasoning=강도 형식으로 입력해 주세요." };
    level = flag[1]!;
  }
  if (level === "default") return { tune: { model, effort: null } };
  const effort = effortsOf(listed, model ?? bot.model).find(item => item === level);
  return effort ? { tune: { model, effort } } : { error: "이 모델에서 쓸 수 없는 추론 강도입니다. /effort에서 골라 주세요." };
}
