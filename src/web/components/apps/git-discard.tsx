import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2, Undo2 } from "lucide-react";
import type { GitPick } from "@relay/core";
import { barePath } from "../../lib/files";
import { nameOf, type GitFile, type GitStatus } from "../../lib/git";
import { act, announce, restore } from "../../lib/git-run";
import { forget, loosen } from "../../lib/git-work";
import { ConfirmDialog } from "../desktop/confirm-dialog";

/* 커밋하지 않은 변경 되돌리기. 작업한 내용을 지우는 일이라 늘 묻고, 한 뒤에는 되살릴 길을 알린다. */

/** lines가 있으면 파일 하나에서 그 줄만 되돌린다. */
export type DiscardAsk = { files: readonly GitFile[]; lines?: Required<Pick<GitPick, "stamp" | "lines">> };
/** 하위 모듈과 저장소 안의 다른 저장소는 되돌리지 않는다. */
export const discardable = (files: readonly GitFile[]) => files.filter((file) => file.special === undefined);

/** back은 창을 닫은 뒤 초점을 돌려줄 곳이다. lines면 파일 하나의 비교에서 부른 것이다. */
export function useDiscard(repo: string, { repo: { head }, bots }: GitStatus, back: (lines: boolean) => void): { ask: (what: DiscardAsk) => void; node: ReactNode } {
  const client = useQueryClient(), [asked, setAsked] = useState<DiscardAsk | null>(null), last = useRef<DiscardAsk | null>(null);
  // 창이 사라지는 동안에도 묻던 말이 남게 한다.
  if (asked) last.current = asked;
  const { files = [], lines } = last.current ?? {}, count = files.length.toLocaleString(), one = files.length === 1 ? files[0]! : null;
  // 새 파일은 돌아갈 내용이 없어 파일이 사라진다. 그것뿐이면 지운다고 묻는다.
  const made = ({ change }: GitFile) => head === null || change === "untracked" || change === "added", fresh = !lines && files.length > 0 && files.every(made), thrown = barePath(repo).includes("\\") ? "휴지통으로 옮깁니다" : "지웁니다";
  const title = lines ? "이 변경을 되돌릴까요?" : fresh ? `새 파일${one ? "을" : ` ${count}개를`} 지울까요?` : one ? `${nameOf(one.file)}의 변경을 되돌릴까요?` : `파일 ${count}개의 변경을 되돌릴까요?`;
  const about = lines ? `${nameOf(one!.file)}에서 이 변경만 커밋된 내용으로 돌아갑니다.` : fresh ? `커밋한 적이 없는 파일이라 ${thrown}.`
    : one?.oldFile ? `옛 이름(${nameOf(one.oldFile)})과 커밋된 내용으로 돌아갑니다.` : `커밋된 내용으로 돌아갑니다.${files.some(made) ? ` 새로 만든 파일은 ${thrown}.` : ""}`;
  const discard = () => act(client, repo, { do: "discard", files: files.map(({ file, oldFile, stamp }) => ({ file, ...(oldFile ? { oldFile } : {}), stamp, ...lines })) }, (run) => {
    // 되돌린 파일이 나중에 다시 바뀌면 처음 보는 변경으로 다룬다. 변경 하나만 되돌렸으면 줄 번호가 달라져 골라 둔 줄을 쓸 수 없다. 여기서 풀어야 따로 뜨는 알림이 「되살리기」를 덮지 않는다.
    const freed = lines !== undefined && loosen(repo, one!.file);
    if (!lines) forget(repo, files);
    announce(run, freed ? "변경을 되돌리고, 커밋하려고 고른 줄을 풀었습니다." : fresh ? `새 파일${one ? "을" : ` ${count}개를`} 지웠습니다.` : one ? "변경을 되돌렸습니다." : `파일 ${count}개를 되돌렸습니다.`, { label: "되살리기", run: () => restore(client, repo, run.discard!) });
  });
  return {
    ask: setAsked,
    node: <ConfirmDialog open={asked !== null} icon={fresh ? <Trash2 /> : <Undo2 />} title={title} confirmLabel={fresh ? "지우기" : "되돌리기"} onConfirm={discard} onClose={() => setAsked(null)} onCloseFocus={() => back(lines !== undefined)} description={<>
      {!lines && (fresh || !one) && <ul className="git-ask-files">{files.slice(0, 5).map(({ file }) => <li key={file}>{file}</li>)}{files.length > 5 && <li>외 {(files.length - 5).toLocaleString()}개</li>}</ul>}
      <p>{about} Relay를 끄기 전에는 되살릴 수 있습니다.</p>
      {bots.length > 0 && <p className="git-ask-bots">지금 이 폴더에서 일하는 봇이 있습니다: {bots.join(", ")}. 봇이 고치던 내용도 함께 사라집니다.</p>}
    </>} />,
  };
}
