import { Text } from "@codemirror/state";
import { BASE, computeMergeChanges, countUnresolved, getLines, initialStates, isConflict, isResolved, MergeCommand, restoreStates, type ChangeState } from "../../vendor/ide-diff/viewer/merge/model";

/* 세 쪽을 합치는 규칙. 세 칸으로 펼친 화면(들여온 뷰어)과 세로로 쌓은 카드(git-merge-cards.tsx)가 같은 모델과 같은 초안을 써서, 한쪽에서 풀던 것을 다른 쪽에서 이어 푼다.
   CodeMirror를 쓰므로 /diff.js에 든다(diff-entry.ts). 다른 곳에서는 타입만 가져온다. */

export type MergeTexts = { mine: string; base: string; theirs: string };
/** 풀던 내용: 지금까지의 결과와, 달라진 곳마다 결과의 어느 줄이고 어느 쪽까지 정했는지 */
export type MergeDraft = { result: string; states: ChangeState[] };
/** 아직 정하지 않은 곳의 수. simple은 충돌 가운데 자동으로 합칠 수 있는 것이다. */
export type MergeLeft = { changes: number; conflicts: number; simple: number };
/** 충돌 하나를 푸는 방법. 글이면 그대로 적고, again이면 풀지 않은 것으로 되돌린다. */
export type MergeWay = "mine" | "theirs" | "both" | "auto" | "again" | readonly string[];
/** 한꺼번에 하는 일. rest는 충돌이 아닌 변경을, simple은 자동으로 합칠 수 있는 충돌까지 받는다. */
export type MergeSweep = "rest" | "simple";
/** 충돌 하나. 글은 줄로 나눠 준다. */
export type MergeSpot = {
  index: number;
  /** 결과에서 지금 이 자리의 첫 줄(1부터) */
  line: number;
  /** 결과에서 바로 앞과 뒤의 몇 줄 */
  before: string[]; after: string[];
  mine: string[]; base: string[]; theirs: string[]; now: string[];
  done: boolean;
  /** 서로 다른 낱말을 고쳐 자동으로 합칠 수 있다 */
  simple: boolean;
};
export type MergeBoard = ReturnType<typeof openMerge>;

const AROUND = 3, textOf = (text: string) => Text.of(text.split("\n"));

/** 세 쪽을 견줘 합칠 준비를 한다. 너무 많이 달라 견주지 못하면 던진다. 글의 줄바꿈은 모두 LF다. */
export function openMerge({ mine, base, theirs }: MergeTexts) {
  const changes = computeMergeChanges(mine, base, theirs, "DEFAULT"), texts = { left: textOf(mine), base: textOf(base), right: textOf(theirs) };
  const on = ({ result, states }: MergeDraft) => new MergeCommand(texts, changes, textOf(result), states), kept = ({ doc, states }: MergeCommand): MergeDraft => ({ result: doc.toString(), states });
  const edit = (draft: MergeDraft, change: (command: MergeCommand) => void) => { const command = on(draft); change(command); return kept(command); };
  return {
    /** 처음의 모습. 충돌이 아닌 변경은 모두 받아 둔다. git이 작업 파일에 이미 합쳐 둔 것과 같다. */
    start: () => edit({ result: base, states: initialStates(changes) }, (command) => command.applyNonConflictedChanges(BASE)),
    /** 편집기에서 다 고친 글을 이어받는다. 충돌 표시를 지우고 저장한 것이므로 모두 정한 것으로 본다. */
    take: (result: string): MergeDraft => ({ result, states: restoreStates(changes, texts, textOf(result)).map((state) => ({ ...state, resolved: [true, true] })) }),
    /** 남겨 둔 초안을 그대로 이어 쓸 수 있는지 */
    fits: ({ result, states }: MergeDraft) => { const { lines } = textOf(result); return states.length === changes.length && states.every(({ start, end }, i) => start <= end && end <= lines && start >= (states[i - 1]?.end ?? 0)); },
    left: (draft: MergeDraft): MergeLeft => { const command = on(draft); return { ...countUnresolved(changes, command.states), simple: changes.filter((change, i) => isConflict(change) && command.canResolveChangeAutomatically(i, BASE)).length }; },
    spots: (draft: MergeDraft): MergeSpot[] => {
      const command = on(draft), { doc, states } = command;
      return changes.flatMap((change, index) => {
        const { start, end } = states[index]!, [left, middle, right] = [0, 1, 2].map((side) => getLines([texts.left, texts.base, texts.right][side]!, change.startLine[side as 0]!, change.endLine[side as 0]!));
        return isConflict(change) ? [{ index, line: start + 1, before: getLines(doc, Math.max(0, start - AROUND), start), after: getLines(doc, end, end + AROUND), mine: left!, base: middle!, theirs: right!, now: getLines(doc, start, end), done: isResolved(states[index]!), simple: command.canResolveChangeAutomatically(index, BASE) }] : [];
      });
    },
    settle: (draft: MergeDraft, index: number, way: MergeWay) => edit(draft, (command) => {
      // 앞서 고른 것이 남지 않게 늘 원래 글에서 시작한다.
      command.resetResolvedChange(index, true);
      if (way === "auto") command.resolveChangeAutomatically(index, BASE);
      else if (way === "both") { command.replaceChange(index, 0, false); command.replaceChange(index, 1, false); }
      else if (way === "mine" || way === "theirs") command.replaceChange(index, way === "mine" ? 0 : 1, true);
      else if (way !== "again") { command.replaceChangeLines(index, way); command.markChangeResolved(index); }
    }),
    sweep: (draft: MergeDraft, what: MergeSweep) => edit(draft, (command) => { if (what === "rest") command.applyNonConflictedChanges(BASE); else command.applyResolvableConflictedChanges(); }),
  };
}
