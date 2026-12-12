import { useState, type ReactNode } from "react";
import { ChevronRight, type LucideIcon } from "lucide-react";

/* 오른쪽 패널(고른 항목의 상세)에 쓰는 부품. 어느 앱이든 머리 → 연결된 항목 → 사실 → 할 수 있는 일의 차례로 보인다. */

/** 무엇을 보고 있는지. 상단 바에서 줄어든 긴 제목도 여기서는 전부 보인다. */
export function InfoHead({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return <div className="m-info-head"><span className="m-info-icon" aria-hidden="true">{icon}</span><div><strong>{title}</strong>{children && <p>{children}</p>}</div></div>;
}
export function InfoSection({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return <section className="m-info-section" aria-label={title}><div className="m-info-label"><h3>{title}</h3>{aside}</div>{children}</section>;
}
/** 누르면 그 항목이 열리는 줄. 아이콘은 강조색이다. */
export function InfoRow({ icon: Icon, mark, title, note, onClick, tone, disabled, go = true, ...rest }: {
  icon?: LucideIcon; mark?: ReactNode; title: ReactNode; note?: ReactNode; onClick(): void; tone?: "danger"; disabled?: boolean; go?: boolean; "aria-label"?: string; "aria-pressed"?: boolean;
}) {
  return <button type="button" className="m-row" data-tone={tone} disabled={disabled} onClick={onClick} {...rest}>
    {mark ?? (Icon && <Icon aria-hidden="true" />)}<span>{title}{note && <small>{note}</small>}</span>{go && !tone && <ChevronRight className="m-row-go" aria-hidden="true" />}
  </button>;
}
/** 이름과 값. 값이 없는 줄은 그리지 않는다. */
export function InfoFacts({ items }: { items: Array<[string, ReactNode] | null | false | undefined> }) {
  const shown = items.filter((item): item is [string, ReactNode] => Boolean(item) && (item as [string, ReactNode])[1] !== null && (item as [string, ReactNode])[1] !== undefined && (item as [string, ReactNode])[1] !== "");
  return shown.length ? <dl className="m-info-facts">{shown.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl> : null;
}
/** 길어지면 여덟 개까지만 보이고 나머지는 눌러서 편다. */
export function InfoList<T>({ items, render, empty }: { items: readonly T[]; render(item: T, index: number): ReactNode; empty?: string }) {
  const [all, setAll] = useState(false);
  if (!items.length) return empty ? <p className="m-info-empty">{empty}</p> : null;
  const shown = all ? items : items.slice(0, 8);
  return <><ul className="m-rows">{shown.map((item, index) => <li key={index}>{render(item, index)}</li>)}</ul>
    {items.length > shown.length && <button type="button" className="m-more" onClick={() => setAll(true)}>{items.length - shown.length}개 더 보기</button>}</>;
}
