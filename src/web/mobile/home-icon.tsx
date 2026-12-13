import type { CSSProperties } from "react";
import { Activity, Building2, Calculator, CalendarDays, Columns3, File, FolderOpen, LayoutGrid, ListChecks, MessagesSquare,
  NotebookPen, PanelsTopLeft, Play, Settings, SquareTerminal, Workflow, type LucideIcon } from "lucide-react";
import type { AppId } from "../lib/app-config";

type Tile = AppId | "all-apps";

// 그림과 유리 색은 여기서, 공통 재질과 크기는 home.css의 .mh-icon에서 바꾼다.
const icons: Record<Tile, [LucideIcon, string]> = {
  chat: [MessagesSquare, "#b569ff"], notes: [NotebookPen, "#23d2ae"], tasks: [ListChecks, "#ff893b"],
  blueprint: [Workflow, "#4ca1ff"], calendar: [CalendarDays, "#fb6576"], sessions: [PanelsTopLeft, "#668bff"],
  files: [FolderOpen, "#ffbd46"], board: [Columns3, "#4dd6e7"], office: [Building2, "#9484ff"],
  "all-apps": [LayoutGrid, "#8599bd"], activity: [Activity, "#27c286"], command: [SquareTerminal, "#626f92"],
  viewer: [File, "#3ba5db"], calculator: [Calculator, "#ef9d42"], settings: [Settings, "#778ca9"], youtube: [Play, "#f34950"],
};

export function HomeIcon({ id }: { id: Tile }) {
  const [Glyph, tint] = icons[id];
  return <span className="mh-icon" aria-hidden="true" style={{ "--tile": tint } as CSSProperties}><Glyph strokeWidth={1.8} /></span>;
}
