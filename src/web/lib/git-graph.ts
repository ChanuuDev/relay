import type { GitLog } from "@relay/core";
import { buildGraph, graphColor, graphPaintMetrics, paintGraphRow, type LaidOutGraph, type RefInfo } from "../../vendor/gitnut";

/* 커밋 그래프. 서버가 준 이력(자식이 먼저)을 그래프 엔진의 번호로 바꾸고, 보이는 줄만 캔버스에 칠한다. */

export type { LaidOutGraph } from "../../vendor/gitnut";
/** 그래프 칸의 모양. lanes는 보일 줄기의 최대 수로, 더 많으면 오른쪽이 잘린다. */
export type GraphShape = { rowHeight: number; lanes: number; /** 줄기 사이의 폭. 정하지 않으면 줄 높이에 맞춘다(휴대폰은 줄이 높아 따로 정한다) */ lane?: number };
const sizesOf = ({ rowHeight, lane }: GraphShape) => ({ rowHeight, ...(lane ? { laneWidth: lane, nodeRadius: lane * .3, lineThickness: 1.5, selectedLineThickness: 2.5 } : {}) });
const FULL = { branch: ["refs/heads/", "local"], remote: ["refs/remotes/", "remote"], tag: ["refs/tags/", "tag"] } as const;

/** 아직 읽지 않은 부모에는 끝 번호 뒤의 번호를 준다. 그래프 엔진이 그 선을 화살표로 끊어 그린다. */
export function graphOf(log: Pick<GitLog, "commits" | "refs" | "head">, visible?: ReadonlySet<string>): LaidOutGraph {
  const count = log.commits.length, index = new Map(log.commits.map((commit, at) => [commit.id, at]));
  let unread = count;
  const numberOf = (id: string) => { let at = index.get(id); if (at === undefined) index.set(id, (at = unread++)); return at; };
  const parents = log.commits.map((commit) => commit.parents.map(numberOf)), refs: RefInfo[] = [];
  const add = (id: string, ref: Omit<RefInfo, "commit" | "worktrees">) => { const at = index.get(id); if (at !== undefined && at < count) refs.push({ ...ref, commit: at, worktrees: [] }); };
  if (log.head) add(log.head, { name: "HEAD", full: "HEAD", kind: "head" });
  for (const ref of log.refs) add(ref.commit, { name: ref.name, full: FULL[ref.kind][0] + ref.name, kind: FULL[ref.kind][1] });
  return buildGraph({
    parents, times: log.commits.map((commit) => commit.time), refs,
    ...(visible ? { visible: new Set(log.commits.flatMap((commit, at) => (visible.has(commit.id) ? [at] : []))) } : {}),
  });
}

/** 보이는 줄에 필요한 그래프 칸의 폭(px). 구를 때 폭이 들쭉날쭉하지 않게 화면은 지금까지의 가장 큰 값을 쓴다. */
export function graphWidth(graph: LaidOutGraph, first: number, last: number, shape: GraphShape): number {
  let lanes = 1;
  for (let row = first; row < Math.min(last, graph.rowCount); row++) lanes = Math.max(lanes, graph.maxPosition(row) + 1);
  return Math.ceil(Math.min(shape.lanes, lanes) * graphPaintMetrics({ ...sizesOf(shape), colors: () => "" }).elementWidth) + 8;
}

/** [first, last) 줄을 캔버스 하나에 칠한다. 캔버스의 CSS 크기도 여기서 맞춘다. */
export function paintGraph(canvas: HTMLCanvasElement, graph: LaidOutGraph, first: number, last: number,
  { width, dark, background, shape, dpr = window.devicePixelRatio }: { width: number; dark: boolean; /** 줄의 바탕색(실제 색 값) */ background: string; shape: GraphShape; dpr?: number }) {
  const { rowHeight } = shape, end = Math.min(last, graph.rowCount), height = Math.max(0, end - first) * rowHeight;
  canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  for (let row = first; row < end; row++) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, (row - first) * rowHeight * dpr);
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, width, rowHeight); ctx.clip();
    paintGraphRow(ctx, graph.printElements(row), { ...sizesOf(shape), colors: (id) => graphColor(id, dark), dpr, background, markColor: dark ? "#ffffff" : "#000000" });
    ctx.restore();
  }
}
