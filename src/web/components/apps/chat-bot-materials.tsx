import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarDays, Check, EyeOff, FileText, Folder, ListTodo, PencilLine, Plus, Trash2, Workflow, X, type LucideIcon } from "lucide-react";
import { blueprintLabel, hasMaterial, hiddenNoteIds, MATERIAL_KIND_LABELS, MATERIAL_KINDS, type MaterialAccessResponse, type MaterialKind, type MaterialRef, type MaterialRulePatch, type NativeBotView } from "@relay/core";
import { Button } from "../ui/button";
import { useBlueprints } from "../../lib/blueprint";
import { readMaterials, saveMaterials, useMaterialNames } from "../../lib/materials";
import { errorText, isMissing } from "../../lib/native-bots";
import { labelOf, pathOf, useNotes } from "../../lib/notes";
import { eventLabel, taskLabel, usePlanner } from "../../lib/planner";
import { PickerDialog } from "./planner-common";

const ICONS: Record<MaterialKind, LucideIcon> = { folder: Folder, note: FileText, task: ListTodo, event: CalendarDays, blueprint: Workflow };
const KIND_TABS: Record<MaterialKind, string> = { folder: "폴더", note: "메모", task: "Task", event: "일정", blueprint: "블루프린트" };

/** 봇 설정의 「자료」 탭: 이 봇(또는 모든 봇)에게 보이지 않을 메모·Task·일정·블루프린트와, 있는 자료를 고치고 지울 권한. 고르면 바로 저장한다. */
export function MaterialsPanel({ bot }: { bot: NativeBotView }) {
  const [data, setData] = useState<MaterialAccessResponse | null>(null);
  const [supported, setSupported] = useState(true);
  const [everyone, setEveryone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const nameOf = useMaterialNames();
  useEffect(() => {
    let alive = true;
    setData(null); setProblem(null); setEveryone(false);
    readMaterials(bot.id).then((value) => { if (alive) { setData(value); setSupported(true); } }, (error) => { if (alive) { if (isMissing(error)) setSupported(false); else setProblem(errorText(error)); } });
    return () => { alive = false; };
  }, [bot.id]);

  async function save(patch: MaterialRulePatch) {
    if (busy) return;
    setBusy(true); setProblem(null);
    try { const saved = await saveMaterials(everyone ? null : bot.id, patch); setData((now) => ({ ...saved, bot: saved.bot ?? now?.bot })); }
    catch (error) { setProblem(errorText(error)); }
    finally { setBusy(false); }
  }

  const all = data?.all, rule = everyone ? all : data?.bot;
  /** 모든 봇에서 함께 제외한 것. 이 봇의 화면에서는 보이기만 한다. */
  const shared = !everyone && all ? all.excluded : [];
  const right = (key: "edit" | "remove", label: string, hint: string, Icon: LucideIcon) => {
    const locked = !everyone && all !== undefined && !all[key], on = Boolean(rule?.[key]) && !locked;
    return <li className="botset-place" data-right={key} data-placed={on || undefined}>
      <Icon aria-hidden="true" />
      <span className="botset-place-text"><strong>{label}</strong><small>{locked ? "모든 봇에서 꺼 두었습니다" : hint}</small></span>
      <label className="planner-switch"><input type="checkbox" role="switch" checked={on} disabled={busy || locked} aria-label={label} onChange={(event) => void save({ [key]: event.target.checked })} /><span aria-hidden="true" /></label>
    </li>;
  };
  const row = (item: MaterialRef, own: boolean) => {
    const Icon = ICONS[item.kind], found = nameOf(item), title = found.title ?? "지워진 자료";
    return <li key={`${own ? "own" : "all"}:${item.kind}:${item.id}`} className="botset-place botset-material" data-kind={item.kind} data-missing={found.title === null || undefined}>
      <Icon aria-hidden="true" />
      <span className="botset-place-text"><strong>{found.open ? <button type="button" onClick={found.open}>{title}</button> : title}</strong><small>{found.meta}</small></span>
      {own ? <Button type="button" variant="ghost" size="icon-xs" disabled={busy} aria-label={`${title} 다시 보이기`} title="다시 보이기" onClick={() => void save({ drop: [item] })}><X aria-hidden="true" /></Button>
        : <span className="botset-material-tag">모든 봇</span>}
    </li>;
  };

  return <div className="botset-body" id="botset-panel-materials" role="tabpanel" aria-labelledby="botset-tab-materials">
    <div className="botset-scroll">
      {!supported ? <p className="botset-line-empty">이 PC의 Relay가 자료 접근 설정을 지원하지 않습니다. Relay를 새로 설치해 주세요.</p> : <>
        <div className="botset-scope botset-material-scope">
          <div className="planner-segment" role="radiogroup" aria-label="적용할 봇">
            <button type="button" role="radio" aria-checked={!everyone} onClick={() => setEveryone(false)}>이 봇만</button>
            <button type="button" role="radio" aria-checked={everyone} onClick={() => setEveryone(true)}>모든 봇</button>
          </div>
          <p>{everyone ? "여기서 제외하거나 끈 것은 모든 Relay 봇에 함께 적용됩니다." : "기본은 모두 볼 수 있습니다. 이 봇에게 보이지 않을 것만 고르면 됩니다."}</p>
        </div>
        {!rule ? problem === null && <p className="botset-line-empty">불러오는 중…</p> : <>
          <section className="botset-card botset-places" aria-labelledby="botset-materials-label">
            <div className="botset-section-head botset-material-head"><h3 id="botset-materials-label">제외한 자료{rule.excluded.length + shared.length > 0 ? ` ${rule.excluded.length + shared.length}` : ""}</h3>
              <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => setPicking(true)}><Plus aria-hidden="true" />자료 제외</Button></div>
            {rule.excluded.length + shared.length > 0 ? <ul className="botset-line-list" aria-label="제외한 자료">{rule.excluded.map((item) => row(item, true))}{shared.map((item) => row(item, false))}</ul>
              : <p className="botset-line-empty">제외한 자료가 없습니다. {everyone ? "봇들이" : "이 봇이"} 메모·Task·일정·블루프린트를 모두 볼 수 있습니다.</p>}
            <p className="botset-places-note">제외한 자료는 봇의 검색·목록·보드·그래프에 나오지 않고, 말에 붙이거나 블루프린트로 전달해도 건네지 않습니다. 폴더를 제외하면 그 아래의 메모도 모두 제외됩니다.</p>
          </section>
          <section className="botset-card botset-places" aria-labelledby="botset-rights-label">
            <div className="botset-section-head"><h3 id="botset-rights-label">바꾸는 권한</h3></div>
            <ul className="botset-line-list" aria-label="바꾸는 권한">
              {right("edit", "있는 자료 고치기", "메모·Task·업무 보드·일정", PencilLine)}
              {right("remove", "있는 자료 지우기", "메모·폴더·Task·일정", Trash2)}
            </ul>
            <p className="botset-places-note">꺼도 새 자료는 만들 수 있습니다. 정한 것은 봇이 부르는 다음 <code>relay</code> 명령부터 적용되고, 봇 스스로 바꿀 수 없습니다. 전체 액세스 봇이 Relay를 거치지 않고 이 PC의 파일을 직접 여는 것까지 막지는 못합니다.</p>
          </section>
        </>}
      </>}
      {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>
    <MaterialPicker open={picking} excluded={[...(rule?.excluded ?? []), ...shared]} who={everyone ? "모든 봇" : bot.name} onPick={(item) => void save({ add: [item] })} onClose={() => setPicking(false)} />
  </div>;
}

type Choice = { ref: MaterialRef; title: string; meta: string };

/** 제외할 자료 고르기. 누르면 바로 제외하고, 이어서 더 고를 수 있다. */
function MaterialPicker({ open, excluded, who, onPick, onClose }: { open: boolean; excluded: readonly MaterialRef[]; who: string; onPick: (ref: MaterialRef) => void; onClose: () => void }) {
  const notes = useNotes((state) => state.items), tasks = usePlanner((state) => state.tasks), events = usePlanner((state) => state.events), blueprints = useBlueprints((state) => state.blueprints);
  const [kind, setKind] = useState<MaterialKind>("folder");
  const [query, setQuery] = useState("");
  useEffect(() => { if (open) setQuery(""); }, [open, kind]);
  const list = useMemo((): Choice[] => {
    if (!open) return [];
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean), hit = (text: string) => words.every((word) => text.toLowerCase().includes(word));
    const path = (parentId: string | null) => pathOf(notes, parentId).map((item) => item.name).join(" / ");
    const choice = (id: string, title: string, meta: string): Choice => ({ ref: { kind, id }, title, meta });
    if (kind === "folder" || kind === "note") return Object.values(notes).filter((item) => item.kind === kind && hit(`${labelOf(item)}\n${path(item.parentId)}`))
      .sort((a, b) => (a.kind === "note" && b.kind === "note" ? b.updatedAt - a.updatedAt : labelOf(a).localeCompare(labelOf(b), "ko"))).slice(0, 200).map((item) => choice(item.id, labelOf(item), path(item.parentId)));
    if (kind === "task") return Object.values(tasks).filter((item) => hit(`${item.title}\n${item.project}`)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200).map((item) => choice(item.id, taskLabel(item), item.project));
    if (kind === "event") return Object.values(events).filter((item) => hit(item.title)).sort((a, b) => (a.start < b.start ? 1 : -1)).slice(0, 200).map((item) => choice(item.id, eventLabel(item), item.start.slice(0, 10)));
    return Object.values(blueprints).filter((item) => hit(`${item.title}\n${item.project}`)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200).map((item) => choice(item.id, blueprintLabel(item), item.project));
  }, [open, kind, query, notes, tasks, events, blueprints]);
  /** 제외한 폴더 아래의 것도 이미 제외돼 있다. */
  const under = useMemo(() => (open ? hiddenNoteIds(Object.values(notes), excluded) : new Set<string>()), [open, notes, excluded]);
  const Icon = ICONS[kind];
  return <PickerDialog open={open} title={`${who}에게서 제외할 자료`} placeholder={`${MATERIAL_KIND_LABELS[kind]} 검색`} onClose={onClose} query={query} setQuery={setQuery}
    head={<div className="planner-segment botset-material-kinds" role="radiogroup" aria-label="자료 종류">
      {MATERIAL_KINDS.map((item) => <button key={item} type="button" role="radio" aria-checked={kind === item} onClick={() => setKind(item)}>{KIND_TABS[item]}</button>)}
    </div>}>
    {list.length ? list.map(({ ref, title, meta }) => {
      const own = hasMaterial(excluded, ref), gone = own || under.has(ref.id);
      return <button key={ref.id} type="button" role="option" aria-selected={gone} className="planner-picker-item" disabled={gone} data-id={ref.id} onClick={() => onPick(ref)}>
        <Icon aria-hidden="true" />
        <span className="planner-picker-text"><span className="planner-picker-label">{title}</span>{(meta || gone) && <span className="planner-picker-meta">{[meta, gone ? (own ? "제외함" : "제외한 폴더 안에 있음") : ""].filter(Boolean).join(" · ")}</span>}</span>
        {gone ? <Check aria-hidden="true" className="planner-picker-check" /> : <EyeOff aria-hidden="true" className="planner-picker-check" />}
      </button>;
    }) : <p className="planner-picker-empty">{query.trim() ? "찾는 자료가 없습니다." : `${MATERIAL_KIND_LABELS[kind]}이 없습니다.`}</p>}
  </PickerDialog>;
}
