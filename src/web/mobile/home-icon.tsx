import { Activity, AudioLines, Blocks, BookOpen, Bot, Boxes, Calculator, CalendarDays, Columns3, FolderClosed, GitBranch, LayoutGrid, ListChecks, MessageCircleMore, MessagesSquare, Network, NotebookPen, PencilRuler, Settings, SquareTerminal, SquarePlay, type LucideIcon } from "lucide-react";
import type { AppId } from "../lib/app-config";

/** 홈 유리 타일의 선 그림. PC 독의 컬러 아이콘과 별도로 바꿀 수 있다. */
const symbols: Record<AppId | "all-apps", LucideIcon> = {
  inventory: Boxes,
  chat: MessageCircleMore, messenger: MessagesSquare, bots: Bot, notes: NotebookPen, tasks: ListChecks, blueprint: Network, calendar: CalendarDays,
  sessions: AudioLines, files: FolderClosed, git: GitBranch, board: Columns3, office: Blocks, "all-apps": LayoutGrid,
  command: SquareTerminal, viewer: BookOpen, sketch: PencilRuler, calculator: Calculator, activity: Activity, settings: Settings, youtube: SquarePlay,
};

export function HomeIcon({ id }: { id: AppId | "all-apps" }) {
  const Symbol = symbols[id];
  return <span className="mh-icon" aria-hidden="true"><Symbol strokeWidth={1.45} /></span>;
}
