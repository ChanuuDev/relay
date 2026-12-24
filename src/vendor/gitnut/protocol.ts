// gitnut의 packages/commons/src/protocol.ts에서 그래프와 변경 합치기가 쓰는 타입만 옮겼다.

export type RefKind = "head" | "local" | "remote" | "tag";

export interface RefInfo {
  /** Short name: `main`, `origin/main`, `v1.0`, `HEAD`. */
  name: string;
  /** Full name: `refs/heads/main`, `HEAD`. */
  full: string;
  kind: RefKind;
  /** Commit index in the snapshot. */
  commit: number;
  /** Paths of worktrees that have this branch checked out. */
  worktrees: string[];
}

export type ChangeStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "copied"
  | "typechange"
  | "conflicted"
  | "untracked";

export interface FileSide {
  ref: string;
  path: string;
}

export interface FileChange {
  /** Path after the change (or the deleted path). */
  path: string;
  /** Set for renames and copies. */
  oldPath?: string;
  status: ChangeStatus;
  before: FileSide | null;
  after: FileSide | null;
  /** Set for local changes: true when the change is staged in the index. */
  staged?: boolean;
}
