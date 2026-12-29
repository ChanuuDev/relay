import { useMobileApp } from "../../mobile/slots";
import { FindField } from "../../mobile/screens/tasks";
import { Overlay } from "./tool-dialog";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { Checkbox } from "../ui/checkbox";
import { OptionSelect } from "../ui/select";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Boxes,
  Cable,
  Bot,
  Download,
  Ellipsis,
  Layers,
  LoaderCircle,
  PackageOpen,
  History,
  Plus,
  Puzzle,
  RefreshCw,
  SearchX,
  SquareTerminal,
  X,
} from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_PROVIDERS, NATIVE_BOT_LEVEL_LABELS, type NativeBotEngine } from "@relay/core";
import type { Catalog, Op, Proposal } from "../../../bots/native/inventory";
import type { Effective } from "../../../bots/native/inventory-run";
import type { Kind, Origin, Tool } from "../../../bots/native/inventory-scan";
import type { InventoryRequest } from "../../../bots/native/inventory-api";
import { request, errorText, onPc, useNativeBots, type NativeBotView } from "../../lib/native-bots";
import { providerIcon } from "../../lib/planner";
import { openApp } from "../../lib/app-intent";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Window } from "../desktop/window";
import { WindowIcons } from "../desktop/window-title-bar";
import type { ExternalInput, Listing } from "../../../bots/native/inventory-external";

export function InventoryWindow() {
  return (
    <Window id="inventory" bodyClassName="inventory-body">
      <StandaloneInventory />
    </Window>
  );
}

function StandaloneInventory() {
  const generation = useNativeBots((s) => s.generation);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void useNativeBots
      .getState()
      .refresh()
      .finally(() => setReady(true));
  }, []);
  return ready ? (
    <Inventory key={generation} edit={(name) => void openApp("bots", { act: "skills", name: name ?? "" })} />
  ) : (
    <InventoryLoading label="실행 PC 확인 중…" />
  );
}

function LoadingStatus({ children }: { children: ReactNode }) {
  return <div role="status" className="iv-loading-status"><LoaderCircle aria-hidden="true" />{children}</div>;
}

function InventoryLoading({ label }: { label: string }) {
  return (
    <div className="inventory iv-loading">
      <LoadingStatus>{label}</LoadingStatus>
      <div className="iv-grid" data-detail="false" aria-hidden="true">
        <div className="iv-scroll">
          {[64, 45, 72, 53, 60, 42, 68, 56].map((width) => (
            <div className="iv-row" key={width}>
              <div className="iv-name">
                <Skeleton className="size-8 shrink-0" />
                <Skeleton className="h-3" style={{ width: width + "%" }} />
              </div>
              <Skeleton className="h-3 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          ))}
        </div>
        <aside className="iv-scroll">
          <div className="iv-name"><Skeleton className="size-8" /><Skeleton className="h-4 w-1/2" /></div>
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="h-8 w-full rounded-full" />
        </aside>
      </div>
    </div>
  );
}

const call = <T,>(input: InventoryRequest, pc?: string) => request<T>(onPc("/api/v1/bots/native/inventory", pc), input);
const engineNames = { ...NATIVE_BOT_ENGINE_LABELS, pc: "이 PC", relay: "Relay" };
const sources: Origin[] = ["codex", "claude", "antigravity", "pc", "relay", "grok"];
const kindNames = { skill: "스킬", mcp: "MCP", cli: "CLI" };
type Data = {
  device?: string;
  deviceKey: string;
  bots: { id: string; name: string; engine: NativeBotEngine }[];
  revision: number;
  state: Catalog;
  pending: Proposal[];
  history: Proposal[];
  warnings: string[];
  projects: { id: string; name: string }[];
  accounts: { engine: NativeBotEngine; active: string; choices: { id: string; label: string }[] }[];
};
type Scan = { candidates: Tool[]; warnings: string[]; missing?: string[]; at?: number; accounts?: { id: string; label: string }[] };
type Draft = { checked: number; revision: number; operations: Op[] };
function draftFor(data: Data, bot?: NativeBotView) {
  return ["relay.inventory", data.deviceKey, bot?.id ?? "all"].join(".");
}
const includes = (t: Tool, text: string) =>
  [t.name, t.description, t.origin, (t.source ?? t).origin, engineNames[(t.source ?? t).engine]].join(" ").toLowerCase().includes(text.trim().toLowerCase());
const effective = (botId: string, engine: NativeBotEngine, pc?: string) => call<Effective>({ action: "effective", botId, engine }, pc);

export async function reviewSwitch(bot: NativeBotView | undefined, from: NativeBotEngine, to: NativeBotEngine, scope: string) {
  if (!bot || from === to) return true;
  try {
    const [before, after] = await Promise.all([effective(bot.id, from, bot.peer?.id), effective(bot.id, to, bot.peer?.id)]);
    if (after.blocked.length) {
      window.alert("전환할 수 없습니다.\n" + after.blocked.join("\n"));
      return false;
    }
    const live = (row: Effective["rows"][number]) => !["보류", "미사용", "차단", "제외"].includes(row.status);
    const kept = before.rows.filter((r) => live(r) && after.rows.some((n) => n.tool.id === r.tool.id && live(n)));
    const changes = [engineNames[from] + " → " + engineNames[to] + " · " + scope, "유지 " + kept.length + "개"];
    const add = (label: string, rows: Effective["rows"]) => {
      if (rows.length)
        changes.push(
          label +
            " " +
            rows.length +
            "개 · " +
            rows
              .slice(0, 8)
              .map((r) => r.tool.name)
              .join(", ") +
            (rows.length > 8 ? " 외" : "")
        );
    };
    add(
      "새로 상속",
      after.rows.filter((r) => live(r) && !kept.some((k) => k.tool.id === r.tool.id))
    );
    add(
      "상속 종료",
      before.rows.filter((r) => live(r) && !kept.includes(r))
    );
    add(
      "보류",
      after.rows.filter((r) => r.status === "보류")
    );
    changes.push(...after.warnings);
    if (scope === "봇 기본 설정" && bot.allowedTools.length) changes.push("기존 에이전트의 추가 허용 명령은 초기화됩니다.");
    if (!before.digest && !after.digest && scope === "이 대화만" && before.rows.length + after.rows.length === 0) return true;
    return window.confirm(changes.join("\n") + "\n전환하시겠습니까?");
  } catch (error) {
    window.alert(errorText(error));
    return false;
  }
}

function Name({ tool }: { tool: Tool }) {
  const Icon = { skill: Puzzle, mcp: Cable, cli: SquareTerminal }[tool.kind];
  return (
    <span className="iv-name" data-tooltip={tool.name}>
      <i data-kind={tool.kind}>
        <Icon />
      </i>
      <span>
        <b>{tool.name}</b>
        <small>{kindNames[tool.kind]}</small>
      </span>
    </span>
  );
}
function Source({ tool }: { tool: Tool }) {
  const t = tool.source ?? tool;
  return (
    <span className="iv-source">
      {t.engine !== "pc" && t.engine !== "relay" && <img src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[t.engine])} alt="" />}
      {t.origin.startsWith("GitHub ·") ? "GitHub" : t.origin.startsWith("npm ·") ? "npm" : engineNames[t.engine]}
    </span>
  );
}

function SelectAll({ ids, selected, change }: { ids: string[]; selected: Set<string>; change: (on: boolean) => void }) {
  const count = ids.filter((id) => selected.has(id)).length;
  return (
    <label className="iv-all">
      <Checkbox
        disabled={!ids.length}
        checked={count > 0 && count === ids.length}
        mixed={count > 0 && count < ids.length}
        onChange={(e) => change(e.target.checked)}
      />
      전체 선택{" "}
      <small>
        {count} / {ids.length}
      </small>
    </label>
  );
}

// Serialize writes against the catalogue revision and keep the last click for each switch.
function useLibrary(bot?: NativeBotView) {
  const queue = useRef(new Map<string, Op>());
  const draining = useRef(false);
  const [pending, setPending] = useState(new Map<string, Op>());
  const [data, setData] = useState<Data>(),
    [view, setView] = useState<Effective>(),
    [error, setError] = useState("");
  const [review, setReview] = useState<Proposal>(),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<Op[]>();
  const [draft, setDraft] = useState<Draft>();
  const checked = useRef(0);
  const seq = useRef(0);
  async function load() {
    const id = ++seq.current;
    setLoading(true);
    try {
      const [result, plan] = await Promise.all([call<Data>({ action: "list", copiesOnly: true }), bot ? effective(bot.id, bot.engine) : undefined]);
      if (seq.current === id) {
        setData(result);
        setView(plan);
        checked.current = Date.now();
        try {
          setDraft(JSON.parse(sessionStorage.getItem(draftFor(result, bot)) ?? "null") ?? undefined);
        } catch {
          setDraft(undefined);
        }
        setError("");
      }
    } catch (e) {
      if (seq.current === id) {
        const status = (e as { status?: number }).status;
        setError(
          status === 404 || status === 405
            ? "연결된 PC에서 Inventory를 찾지 못했습니다. 그 PC의 Relay를 3.7.0 이상으로 업데이트한 뒤 다시 시도하세요."
            : errorText(e)
        );
      }
    } finally {
      if (seq.current === id) setLoading(false);
    }
  }
  useEffect(() => {
    void load();
    window.addEventListener("online", load);
    return () => window.removeEventListener("online", load);
  }, [bot?.id, bot?.updatedAt]);
  async function work(fn: () => Promise<void>) {
    if (busy || draining.current) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const save = (operations: Op[], done?: () => void) => work(async () => {
    await call({ action: "save", baseRevision: data?.revision, operations });
    done?.();
    await load();
    setNotice("인벤토리에 저장했습니다.");
  });
  const key = (botId: string, tool: Tool) => botId + ":" + tool.id;
  function enabled(botId: string, tool: Tool) {
    const pendingOp = pending.get(key(botId, tool));
    if (pendingOp) return pendingOp.op === "enable";
    const engine = data?.bots.find(b => b.id === botId)?.engine;
    const matching = data?.state.rules.filter(r => r.botId === botId && r.tool.id === tool.id && (r.scope === "all" || r.scope === engine)) ?? [];
    return matching.some(r => r.action === "pin") && !matching.some(r => r.action === "exclude");
  }
  async function flip(botId: string, tool: Tool, on: boolean) {
    if (!data || !botId || busy) return;
    const id = key(botId, tool);
    const op: Op = { op: on ? "enable" : "disable", botId, targetId: tool.id, digest: tool.digest };
    queue.current.set(id, op);
    setPending(previous => new Map(previous).set(id, op));
    if (draining.current) return;
    draining.current = true;
    setNotice("");
    setError("");
    let baseRevision = data.revision;
    try {
      do {
        const operations = [...queue.current.values()];
        queue.current.clear();
        const saved = await call<{ revision: number }>({ action: "save", baseRevision, operations });
        baseRevision = saved.revision;
        if (!queue.current.size) await load();
      } while (queue.current.size);
    } catch (e) {
      await load();
      setError(errorText(e));
    } finally {
      queue.current.clear();
      draining.current = false;
      setPending(new Map());
    }
  }
  function clearDraft() {
    if (data)
      try {
        sessionStorage.removeItem(draftFor(data, bot));
      } catch {
        /* 메모리만 사용 */
      }
    setDraft(undefined);
  }
  const plan = (operations: Op[], retry = false) =>
    work(async () => {
      try {
        const p = await call<Proposal>({ action: "plan", baseRevision: data?.revision, operations });
        if (retry) clearDraft();
        setEditing(undefined);
        setReview(p);
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (
          !data ||
          (status !== 0 && ![502, 503, 504].includes(status ?? -1)) ||
          operations.some((op) => !["pin", "exclude", "inherit", "import"].includes(op.op) || op.value) ||
          (draft && !retry)
        )
          throw e;
        const saved = { checked: checked.current, revision: data.revision, operations };
        setDraft(saved);
        try {
          sessionStorage.setItem(draftFor(data, bot), JSON.stringify(saved));
        } catch {
          /* 메모리만 사용 */
        }
        throw new Error("실행 PC에 연결하지 못했습니다. 이 화면에 초안을 남겼습니다.");
      }
    });
  function panel(done: () => void) {
    const undo = (id: string) => work(async () => setReview(await call<Proposal>({ action: "rollback", id })));
    return (
      <>
        {draft && !review && (
          <div role="status">
            오프라인 초안 {draft.operations.length}건 · 마지막 확인 {new Date(draft.checked).toLocaleString()}
            {draft.revision !== data?.revision && " · 설정이 바뀌었습니다. 현재 설정으로 다시 검토하세요."}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => plan(draft.operations, true)}>
              다시 검토
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={clearDraft}>
              초안 삭제
            </Button>
          </div>
        )}
        {error && !review && (
          <div role="alert">
            {error}{" "}
            <Button size="sm" variant="outline" onClick={load}>
              다시 시도
            </Button>
          </div>
        )}
        {notice && (
          <div role="status">
            {notice}{" "}
            {data?.history[0] && (
              <Button size="sm" variant="outline" onClick={() => undo(data.history[0]!.id)}>
                이번 변경 되돌리기
              </Button>
            )}
          </div>
        )}
        {review && (
          <Overlay
            title="요청 확인"
            close={() => {
              if (!busy) {
                setReview(undefined);
                setEditing(undefined);
              }
            }}
          >
            <p>
              {review.actor === "owner" ? "직접 요청" : "AI 제안"} · {review.lines.length}건 · 다음 실행부터 적용합니다.
            </p>
            <div className="iv-scroll">
              {review.lines.map((line, i) => (
                <section key={i}>
                  {line}
                  {review.actor !== "owner" && review.operations.length === review.lines.length && (
                    <div>
                      <Checkbox
                        aria-label={line + " 포함"}
                        checked={!!(editing ?? review.operations)[i]}
                        onChange={(e) => {
                          const ops = (editing ?? review.operations).slice();
                          if (e.target.checked) ops[i] = review.operations[i]!;
                          else delete ops[i];
                          setEditing(ops);
                        }}
                      />
                      {review.operations[i]?.botId && (
                        <OptionSelect
                          label="대상 봇"
                          value={(editing ?? review.operations)[i]?.botId ?? review.operations[i]?.botId ?? ""}
                          onChange={(botId) => {
                            const ops = (editing ?? review.operations).slice();
                            ops[i] = { ...ops[i]!, botId };
                            setEditing(ops);
                          }}
                          options={(data?.bots ?? []).map((b) => ({ value: b.id, label: b.name }))}
                          disabled={!(editing ?? review.operations)[i]}
                        />
                      )}
                    </div>
                  )}
                </section>
              ))}
              {review.outcomes?.map((x, i) => (
                <p key={i}>{x}</p>
              ))}
            </div>
            <small>실행 중인 작업에는 이전 설정이 유지됩니다. 인증이나 설치가 필요한 도구는 보류됩니다.</small>
            {error && <p role="alert">{error}</p>}
            <footer>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  work(async () => {
                    await call({ action: "cancel", id: review.id });
                    setReview(undefined);
                    setEditing(undefined);
                    await load();
                  })
                }
              >
                요청 취소
              </Button>
              {editing ? (
                <Button size="sm" disabled={busy} onClick={() => plan(editing.filter(Boolean).map(op =>
                  op.op === "import" && op.candidateId ? { ...op, targetId: op.candidateId } : op))}>
                  선택한 항목 확인
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    work(async () => {
                      await call({ action: "apply", id: review.id });
                      setReview(undefined);
                      done();
                      await load();
                      setNotice("변경 " + review.lines.length + "건을 저장했습니다.");
                    })
                  }
                >
                  적용하기
                </Button>
              )}
            </footer>
          </Overlay>
        )}
      </>
    );
  }
  return { data, view, error, busy: busy || pending.size > 0, saving: busy, loading, panel, load, work, setReview, save, flip, enabled };
}

type Library = ReturnType<typeof useLibrary>;
function ToolSwitch({ lib, botId, tool, label }: { lib: Library; botId: string; tool: Tool; label?: string }) {
  const checked = lib.enabled(botId, tool);
  const archived = lib.data?.state.items.find(i => i.id === tool.id)?.archived;
  return (
    <label className="planner-switch">
      <input type="checkbox" role="switch" checked={checked} aria-label={label ?? tool.name + " 사용"}
        disabled={!botId || lib.saving || (!checked && (archived || !!tool.reason))}
        onChange={(event) => void lib.flip(botId, tool, event.target.checked)} />
      <span aria-hidden="true" />
    </label>
  );
}

export function BotTools({ bot, manage, legacy }: { bot: NativeBotView; manage?: () => void; legacy: ReactNode }) {
  const lib = useLibrary(bot);
  const [q, setQ] = useState("");
  const [old, setOld] = useState(false);
  const [filter, setFilter] = useState("전체");
  if (old) return <>
    <Button size="sm" variant="outline" className="iv-back" onClick={() => setOld(false)}>← 이 봇의 도구</Button>
    {legacy}
  </>;
  const rows = lib.view?.rows ?? [];
  const items = lib.data?.state.items ?? [];
  const isDefault = filter === "기본 도구";
  const tools = isDefault
    ? rows.filter(r => r.status === "기본" || r.rule?.action === "exclude").map(r => r.tool)
    : items.map(i => i.versions.at(-1)!).filter(t => filter === "전체" || lib.enabled(bot.id, t));
  const visible = tools.filter(t => includes(t, q));
  return (
    <div className="inventory" id="botset-panel-skills" role="tabpanel" aria-labelledby="botset-tab-skills">
      <header>
        <div>
          <h2>이 봇의 도구</h2>
          <small>{bot.name} · {engineNames[bot.engine]} · {NATIVE_BOT_LEVEL_LABELS[bot.level]} · {lib.data?.device ?? "실행 PC"}</small>
        </div>
        <Button size="sm" variant="outline" onClick={manage}><Boxes />Inventory 열기</Button>
      </header>
      <nav>
        <div className="planner-segment" role="group" aria-label="도구 상태">
          {["전체", "사용 중", "기본 도구"].map(x => (
            <button type="button" key={x} aria-pressed={filter === x} onClick={() => setFilter(x)}>{x}</button>
          ))}
        </div>
        <Input className="material-control" type="search" placeholder="이름 검색" value={q} onChange={e => setQ(e.target.value)} />
      </nav>
      {lib.panel(() => {})}
      <div className="iv-scroll">
        {isDefault && lib.view?.warnings.map(w => <p key={w} role="alert">{w}</p>)}
        <small>{isDefault ? "에이전트가 제공하는 기본 도구입니다. 제외하면 이 봇의 실행에만 적용됩니다." : "켜 둔 인벤토리 사본은 다음 실행부터 에이전트를 바꿔도 사용할 수 있습니다."}</small>
        {lib.view && !visible.length && <p>{!items.length && !isDefault ? "인벤토리에서 도구를 먼저 가져오세요." : "표시할 도구가 없습니다."}</p>}
        {!lib.view && lib.loading && <LoadingStatus>도구 확인 중…</LoadingStatus>}
        {visible.map(t => {
          const row = rows.find(r => r.tool.id === t.id);
          const excluded = row?.rule?.action === "exclude";
          return (
            <div className="iv-setting" key={t.id}>
              <Name tool={t} />
              <small>{row?.reason || t.reason || (isDefault ? row?.status : t.description)}</small>
              {isDefault ? (
                <Button size="sm" variant="outline" disabled={lib.busy}
                  onClick={() => lib.save([{ op: excluded ? "inherit" : "exclude", targetId: t.id, scope: row?.rule?.scope ?? bot.engine, botId: bot.id }])}>
                  {excluded ? "제외 취소" : "제외"}
                </Button>
              ) : <ToolSwitch lib={lib} botId={bot.id} tool={t} />}
            </div>
          );
        })}
      </div>
      <footer>
        <Button size="sm" variant="ghost" onClick={() => setOld(true)}>기존 스킬 배정 관리 ({bot.skills?.length ?? 0})</Button>
        <small role="status">{lib.busy ? "저장 중…" : "사용 중 " + items.filter(i => lib.enabled(bot.id, i.versions.at(-1)!)).length + "개"}</small>
      </footer>
    </div>
  );
}

function Install({ data, close, done }: { data: Data; close: () => void; done: () => Promise<void> }) {
  const [kind, setKind] = useState<Kind>("skill"),
    [query, setQuery] = useState(""),
    [results, setResults] = useState<Listing[]>(),
    [choice, setChoice] = useState<Listing>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const submit = async (input: ExternalInput) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const reply = await request<{ results?: Listing[] }>("/api/v1/bots/native/inventory", { action: "external", external: input });
      if (input.choice) await done();
      else setResults(reply.results);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Overlay
      title="외부 도구 설치"
      close={() => {
        if (!busy) close();
      }}
    >
      {choice ? (
        <>
          <h3>{choice.name}</h3>
          <p>
            {kindNames[kind]} · {kind === "skill" ? "GitHub" : "npm"} · {choice.source}
            {choice.folder ? "/" + choice.folder : ""}
            <br />
            {choice.version}
          </p>
          <p>{data.device}의 Inventory에 설치합니다. 봇에는 따로 배정하세요. 신뢰하는 출처인지 확인하세요.</p>
          <small>
            {kind === "skill"
              ? "스킬에 포함된 스크립트는 배정 후 실행될 수 있습니다."
              : "설치 스크립트는 실행하지 않습니다. 배정 후에는 실행 PC에서 패키지 코드가 실행될 수 있습니다. Node.js와 npm이 필요합니다."}
          </small>
          <footer>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setChoice(undefined)}>
              뒤로
            </Button>
            <Button size="sm" disabled={busy} onClick={() => submit({ kind, query, choice, baseRevision: data.revision })}>
              {busy ? "설치 중…" : "이 PC에 설치"}
            </Button>
          </footer>
        </>
      ) : (
        <>
          <nav>
            {(["skill", "mcp", "cli"] as const).map((k) => (
              <Button
                size="sm"
                variant="ghost"
                key={k}
                disabled={busy}
                aria-pressed={kind === k}
                onClick={() => {
                  setKind(k);
                  setQuery("");
                  setResults(undefined);
                  setError("");
                }}
              >
                {kindNames[k]}
              </Button>
            ))}
          </nav>
          <small>
            {kind === "skill" ? "GitHub 공개 저장소 이름 또는 SKILL.md가 있는 폴더 주소" : "npm 패키지 이름 또는 npmjs.com 주소"}
          </small>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit({ kind, query });
            }}
          >
            <Input
              className="material-control"
              type="search"
              aria-label="검색어 또는 주소"
              placeholder="검색어 또는 주소"
              disabled={busy}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setResults(undefined);
              }}
            />
            <Button size="sm" variant="outline" disabled={busy || !query.trim()}>
              {busy ? "검색 중…" : "검색"}
            </Button>
          </form>
          <div className="iv-scroll">
            {results?.length === 0 && <p>설치 가능한 항목을 찾지 못했습니다.</p>}
            {results?.map((r) => (
              <Button
                size="sm"
                variant="outline"
                className="iv-package"
                key={r.source + "/" + r.folder}
                disabled={busy}
                onClick={() => {
                  setError("");
                  if (r.version) setChoice(r);
                  else {
                    setQuery(r.source);
                    void submit({ kind, query: r.source });
                  }
                }}
              >
                <b>{r.name}</b>
                <small>{r.folder || (r.version ? r.version.slice(0, 12) : "스킬 목록 보기")}</small>
              </Button>
            ))}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </Overlay>
  );
}

export function Inventory({ edit, windowId = "inventory" }: { windowId?: "bots" | "inventory"; edit: (name?: string) => void }) {
  const lib = useLibrary(),
    { data } = lib;
  const bots = data?.bots ?? [];
  const [target, setTarget] = useState("");
  const [removing, setRemoving] = useState<Tool>();
  const bot = bots.find(b => b.id === target) ?? bots[0];
  const [outcomes, setOutcomes] = useState<Effective["rows"]>([]);
  useEffect(() => {
    let live = true;
    setOutcomes([]);
    if (bot && data?.state.rules.some(r => r.botId === bot.id)) {
      call<Effective>({ action: "effective", botId: bot.id, copiesOnly: true }).then(v => {
        if (live) setOutcomes(v.rows.filter(r => r.rule));
      }).catch(e => {
        if (live) setOutcomes(data.state.rules.filter(r => r.botId === bot.id).map(r => ({ tool: r.tool, status: "보류", reason: errorText(e) })));
      });
    }
    return () => { live = false; };
  }, [bot?.id, bot?.engine, data]);
  const mobile = useMobileApp();
  const [mode, setMode] = useState<"도구 관리" | "가져오기" | "여러 봇에서 켜기" | "변경 이력" | "묶음 관리">();
  const [install, setInstall] = useState(false);
  const [kind, setKind] = useState<Kind | "">(""),
    [q, setQ] = useState(""),
    [source, setSource] = useState(""),
    [selected, setSelected] = useState(""),
    [version, setVersion] = useState("");
  const [targets, setTargets] = useState<string[]>([]);
  const [engine, setEngine] = useState<Origin>("codex"),
    [project, setProject] = useState(""),
    [account, setAccount] = useState("");
  const [scan, setScan] = useState<Scan>(),
    [search, setSearch] = useState(""),
    [picked, setPicked] = useState<Tool[]>([]);
  const [manual, setManual] = useState<Kind | "">(""),
    [name, setName] = useState(""),
    [value, setValue] = useState("");
  const [group, setGroup] = useState("");
  const trigger = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setMode(undefined);
    setTargets([]);
    setGroup("");
    setValue("");
    setName("");
    setPicked([]);
  };
  useEffect(() => {
    if (mode !== "가져오기" || manual) return;
    let live = true;
    setScan(undefined);
    call<Scan>({ action: "scan", engine, project, account })
      .then((v) => {
        if (live) setScan(v);
      })
      .catch((e) => {
        if (live) setScan({ warnings: [errorText(e)], candidates: [] });
      });
    return () => {
      live = false;
    };
  }, [mode, manual, engine, project, account]);
  if (!data) return lib.loading
    ? <InventoryLoading label="도구 목록 불러오는 중…" />
    : <div className="inventory">{lib.panel(close)}</div>;
  const { items, rules, groups } = data.state;
  const tools = items.map(i => i.versions.at(-1)!);
  const filtered = tools.filter(
    (t) => (!kind || kind === t.kind) && (!source || source === (t.source ?? t).engine || t.origin.startsWith(source + " ·")) && includes(t, q)
  );
  const itemFor = (id: string) => items.find((i) => i.id === id);
  const current = filtered.find((t) => t.id === selected),
    detail = current ?? filtered[0],
    item = detail && itemFor(detail.id);
  const tool = item?.versions.find((v) => v.digest === version) ?? detail;
  const assigned = (t: Tool) => rules.filter((r) => r.tool.id === t.id);
  const users = (t: Tool) => bots.filter(b => lib.enabled(b.id, t));
  const issue = (t: Tool) => outcomes.find(r => r.tool.id === t.id && ["보류", "차단"].includes(r.status));
  const state = (t: Tool) =>
    itemFor(t.id)?.archived ? "보관 중지" : t.reason ? "확인 필요" : issue(t)?.status ?? (bot && lib.enabled(bot.id, t) ? "사용 중" : "꺼짐");
  const saved = () => {
    close();
    setVersion("");
    setSelected("");
    setKind("");
    setSource("");
    setQ("");
  };
  const accounts = scan?.accounts ?? data.accounts.find(a => a.engine === engine)?.choices ?? [];
  const closeDetail = () => {
    setSelected("");
    setVersion("");
    trigger.current?.focus();
  };
  const origins = [
    ...sources.map((value) => {
      const count = picked.filter((t) => t.engine === value).length;
      return { value, label: engineNames[value] + (count ? " " + count : "") };
    }),
    { value: "manual", label: "직접 등록" },
  ];
  const pickOrigin = (value: string) => {
    if (value === "manual") return setManual("skill");
    setAccount("");
    setEngine(value as Origin);
    setManual("");
  };
  const visible = scan?.candidates.filter((t) => includes(t, search)) ?? [];
  const knownItem = (t: Tool) => items.find(i => i.id === t.id || i.versions.some(v => v.source?.id === t.id));
  const canCopy = (t: Tool) => !(t.reason && !t.files) && !knownItem(t)?.archived && !knownItem(t)?.versions.some(v => v.digest === t.digest);
  const available = items.filter((i) => !i.archived).map((i) => i.versions.at(-1)!);
  const selectedIds = new Set(picked.map((t) => t.id));
  const selectTools = (list: Tool[]) => {
    const ids = list.map((t) => t.id);
    const shown = new Set(ids);
    return (
      <SelectAll
        ids={ids}
        selected={selectedIds}
        change={(on) => setPicked((all) => [...all.filter((t) => !shown.has(t.id)), ...(on ? list : [])])}
      />
    );
  };
  const toggle = (t: Tool) => setPicked((all) => (all.some((x) => x.id === t.id) ? all.filter((x) => x.id !== t.id) : [...all, t]));
  const submitImport = () => {
    const ops: Op[] = picked.map(t => ({ op: "import", targetId: t.id, digest: t.digest, account: t.account, engine: t.engine }));
    void lib.save(ops, saved);
  };
  const assign = () => {
    const ops: Op[] = targets.flatMap(botId => picked.map(t => ({ op: "enable" as const, targetId: t.id, botId, digest: t.digest })));
    void lib.save(ops, close);
  };
  const startImport = () => {
    setPicked([]);
    setManual("");
    setSearch("");
    setAccount("");
    setProject("");
    setMode("가져오기");
  };
  const sourceSelect = (
    <OptionSelect
      label="출처"
      value={source}
      onChange={setSource}
      options={[
        { value: "", label: "모든 출처" },
        { value: "GitHub", label: "GitHub" },
        { value: "npm", label: "npm" },
        ...sources.map((s) => ({ value: s, label: engineNames[s] })),
      ]}
    />
  );
  const kinds = ["", "skill", "mcp", "cli"] as const;
  const showList = mobile && !current;
  const empty = !tools.length;
  const resetFilters = (
    <Button
      size="sm"
      variant="outline"
      onClick={() => {
        setQ("");
        setSource("");
        setKind("");
      }}
    >
      필터 초기화
    </Button>
  );
  const installButton = (
    <Button size="sm" variant="outline" onClick={() => setInstall(true)}>
      <Plus />설치
    </Button>
  );
  const importButton = (
    <Button size="sm" onClick={startImport}>
      <Download />가져오기
    </Button>
  );
  const historyLabel = data.pending.length ? `변경 이력 · 검토 ${data.pending.length}개` : "변경 이력";
  return (
    <div
      className={mobile ? "inventory iv-ready m-inventory m-doc" : "inventory iv-ready"}
      onKeyDown={(e) => {
        if (e.key === "Escape" && current && !mode && !lib.busy) {
          e.stopPropagation();
          closeDetail();
        }
      }}
    >
      {showList && (
        <div className="mi-head">
          <h2>
            보관한 도구 <span>{filtered.length}개</span>
          </h2>
          <Button variant="ghost" size="icon" aria-label="새로고침" disabled={lib.loading} onClick={lib.load}>
            <RefreshCw className={lib.loading ? "iv-refreshing" : undefined} />
          </Button>
          <Button variant="outline" size="icon" aria-label="도구 관리" onClick={() => setMode("도구 관리")}>
            <Ellipsis />
            {data.pending.length > 0 && <span className="mi-count">{data.pending.length}</span>}
          </Button>
        </div>
      )}
      {!mobile && (
        <WindowIcons id={windowId}>
          <Button size="icon-sm" variant="ghost" aria-label="새로고침" title="새로고침" disabled={lib.loading} onClick={lib.load}>
            <RefreshCw className={lib.loading ? "iv-refreshing" : undefined} />
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label={historyLabel} title={historyLabel} onClick={() => setMode("변경 이력")}>
            <History />
          </Button>
          {!empty && <>
            <Button size="icon-sm" variant="ghost" aria-label="설치" title="설치" onClick={() => setInstall(true)}><Plus /></Button>
            <Button size="icon-sm" variant="ghost" aria-label="가져오기" title="가져오기" onClick={startImport}><Download /></Button>
          </>}
        </WindowIcons>
      )}
      {(!mobile || showList) && !empty && (
        <div className="iv-target">
          <Bot aria-hidden="true" />
          {bot ? <>
            <label htmlFor={windowId + "-target"}>사용할 봇</label>
            <OptionSelect id={windowId + "-target"} label="사용할 봇" value={bot.id}
              options={bots.map(b => ({ value: b.id, label: b.name }))} onChange={setTarget} />
            <small role="status" className="iv-count">{lib.busy ? "저장 중…" : tools.filter(t => lib.enabled(bot.id, t)).length + "개 켜짐"}</small>
          </> : <>
            <span>도구를 사용할 봇이 없습니다.</span>
            <Button size="sm" variant="outline" onClick={() => void openApp("bots")}>Bots 열기</Button>
          </>}
        </div>
      )}
      {!mobile && !empty && (
        <nav className="iv-filters" aria-label="도구 필터">
          <div className="planner-segment" role="group" aria-label="도구 종류">
            {kinds.map((k) => (
              <button type="button" key={k} aria-pressed={k === kind} onClick={() => setKind(k)}>
                {k ? kindNames[k] : "전체"} {tools.filter((t) => !k || t.kind === k).length}
              </button>
            ))}
          </div>
          <Input
            className="material-control"
            type="search"
            aria-label="이름 검색"
            placeholder="이름 검색"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {sourceSelect}
        </nav>
      )}
      {lib.panel(() => {
        close();
        setPicked([]);
        setVersion("");
      })}
      <div className="iv-grid" data-detail={!!current} aria-busy={lib.loading}>
        <div className={mobile ? "iv-scroll m-page" : "iv-scroll"}>
          {mobile && tools.length > 0 && (
            <>
              <div className="mi-find">
                <FindField value={q} label="이름 검색" onChange={setQ} />
                {sourceSelect}
              </div>
              <div className="m-switch" role="tablist" aria-label="도구 종류">
                {kinds.map((k) => (
                  <button type="button" role="tab" key={k} aria-selected={kind === k} onClick={() => setKind(k)}>
                    {k ? kindNames[k] : "전체"}
                  </button>
                ))}
              </div>
            </>
          )}
          {!mobile && !!filtered.length && <div className="iv-entry iv-label">
            <div className="iv-row"><span>도구 이름</span><span>가져온 곳</span><span>상태</span></div><span>사용</span>
          </div>}
          {!!filtered.length && <div className={mobile ? "m-card mi-items" : "iv-entries"}>
            {filtered.map(t => {
              const status = state(t);
              return (
                <div className="iv-entry" key={t.id} data-current={!mobile && detail === t}>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="iv-row"
                    aria-current={mobile ? undefined : detail === t}
                    onClick={e => {
                      trigger.current = e.currentTarget;
                      setSelected(t.id);
                      setVersion("");
                    }}
                  >
                    <Name tool={t} />
                    {mobile ? (
                      <span className="mi-source">
                        {kindNames[t.kind]} · {status === "꺼짐" || status === "사용 중" ? <Source tool={t} /> : status}
                      </span>
                    ) : (
                      <>
                        <Source tool={t} />
                        <span data-state={status}>{status}</span>
                      </>
                    )}
                  </Button>
                  <ToolSwitch lib={lib} botId={bot?.id ?? ""} tool={t} />
                </div>
              );
            })}
          </div>}
          {!filtered.length && (mobile ? (
            <div className="m-blank">
              <span className="m-start-mark"><PackageOpen aria-hidden="true" /></span>
              <h3>{empty ? "첫 도구 추가" : "검색 결과가 없습니다"}</h3>
              {empty ? <p>스킬과 MCP 설정을 복사하거나 CLI를 등록하세요. 사용할 봇은 나중에 고를 수 있습니다.</p> : resetFilters}
            </div>
          ) : (
            <Empty className="m-auto flex-none p-4 md:p-4">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  {empty ? <PackageOpen aria-hidden="true" /> : <SearchX aria-hidden="true" />}
                </EmptyMedia>
                <EmptyTitle role="heading" aria-level={2}>
                  {empty ? "아직 보관한 도구가 없습니다." : "검색 결과가 없습니다."}
                </EmptyTitle>
                <EmptyDescription>
                  {empty ? "스킬과 MCP 설정을 복사하거나 CLI를 등록하세요. 사용할 봇은 나중에 고를 수 있습니다." : "이름이나 필터를 바꿔 다시 찾아보세요."}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent className="flex-row flex-wrap justify-center gap-2">
                {empty ? <>{importButton}{installButton}</> : resetFilters}
              </EmptyContent>
            </Empty>
          ))}
        </div>
        {tool && (
          <aside key={tool.id} className="iv-scroll">
            <header>
              <Name tool={tool} />
              <Button size="icon-sm" variant="ghost" onClick={closeDetail} className="iv-dismiss" aria-label="상세 닫기">
                <X />
              </Button>
            </header>
            <p>{tool.description || "설명이 없습니다."}</p>
            <Source tool={tool} />
            <small>
              {(tool.source ?? tool).origin} · {state(tool)}
            </small>
            {(tool.reason || issue(tool)) && <p role="alert">{tool.reason ?? issue(tool)?.reason}</p>}
            {item && !tool.origin.startsWith("npm ·") && !tool.origin.startsWith("GitHub ·") && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setPicked([]);
                  setSearch(tool.name);
                  const from = tool.source ?? tool;
                  setEngine(from.engine);
                  setAccount(from.account ?? "");
                  setProject(from.project ?? "");
                  setManual(tool.origin === "직접 등록" ? tool.kind : "");
                  setName(tool.name);
                  setMode("가져오기");
                }}
              >
                {tool.origin === "직접 등록" ? "새 버전 등록" : "새 버전 가져오기"}
              </Button>
            )}
            <section>
              {item ? (
                <OptionSelect
                  label="보관 버전"
                  value={tool.digest}
                  onChange={setVersion}
                  options={item.versions.map((v, i) => ({ value: v.digest, label: "v" + (i + 1) + " · " + v.digest.slice(0, 8) }))}
                />
              ) : (
                "기존 자료"
              )}
              {tool.files && <small>파일 {tool.files}개</small>}
              {tool.dependencies?.map((d) => (
                <small key={d}>{d}</small>
              ))}
            </section>
            <section>
              <h3>사용할 봇 · {users(tool).length}개 켜짐</h3>
              {bots.map(b => {
                const pin = assigned(tool).find(r => r.botId === b.id && r.action === "pin" && (r.scope === "all" || r.scope === b.engine));
                return (
                  <div key={b.id} className="iv-control">
                    <div>
                      <Button size="sm" variant="ghost" className="iv-bot-link"
                        onClick={() => void openApp("bots", { act: "bot", id: b.id, tab: "skills" })}>{b.name}</Button>
                      {pin && <small>{pin.scope === "all" ? "모든 에이전트" : engineNames[pin.scope]} · v{(item?.versions.findIndex(v => v.digest === pin.tool.digest) ?? -1) + 1}</small>}
                      {pin && pin.tool.digest !== tool.digest && <Button size="xs" variant="outline" disabled={lib.busy || !!item?.archived}
                        onClick={() => void lib.flip(b.id, tool, true)}>선택한 버전 사용</Button>}
                    </div>
                    <ToolSwitch lib={lib} botId={b.id} tool={tool} label={b.name + "에서 " + tool.name + " 사용"} />
                  </div>
                );
              })}
              {assigned(tool).filter(r => r.action === "exclude" || r.scope !== "all" || !bots.some(b => b.id === r.botId)).map(r => (
                <div key={r.botId + r.scope} className="iv-control">
                  <small>{bots.find(b => b.id === r.botId)?.name ?? "삭제된 봇"} · {r.scope === "all" ? "공통" : engineNames[r.scope]} · {r.action === "pin" ? "기존 배정" : "제외"}</small>
                  <Button size="xs" variant="outline" disabled={lib.busy}
                    onClick={() => lib.save([{ op: "inherit", botId: r.botId, targetId: tool.id, scope: r.scope }])}>규칙 해제</Button>
                </div>
              ))}
            </section>
            {bots.length > 1 && <Button size="sm" variant="outline" disabled={!!item?.archived || !!tool.reason}
              onClick={() => { setPicked([tool]); setMode("여러 봇에서 켜기"); }}>여러 봇에서 켜기</Button>}
            {item && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={lib.busy} onClick={() => lib.save([{ op: item.archived ? "restore" : "archive", targetId: item.id }])}
                >
                  {item.archived ? "보관 재개" : "보관 중지"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={assigned(tool).length > 0 || lib.busy}
                  onClick={() => setRemoving(tool)}
                >
                  삭제
                </Button>
                {assigned(tool).length > 0 && <small>삭제하려면 모든 봇에서 끄고 기존 규칙을 해제하세요.</small>}
              </>
            )}
          </aside>
        )}
      </div>
      {showList && (
        <div className="m-note-actions">
          <Button variant="outline" onClick={() => setInstall(true)}>
            <Plus />
            설치
          </Button>
          <Button onClick={startImport}>
            <Download />
            가져오기
          </Button>
        </div>
      )}
      {!mobile && (
        <footer className="iv-foot">
          <Button size="xs" variant="ghost" onClick={() => edit()}>
            스킬 보관함 열기
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setPicked([]);
              setMode("묶음 관리");
            }}
          >
            묶음 관리
          </Button>
          {data.pending.length > 0 && <Button size="xs" variant="ghost" onClick={() => setMode("변경 이력")}>검토 대기 {data.pending.length}개</Button>}
          <small>{data.device} · 다음 실행부터 적용 · 개인 설정은 유지됩니다.</small>
        </footer>
      )}
      <ConfirmDialog open={!!removing} title={(removing?.name ?? "") + " 도구를 삭제할까요?"}
        description="인벤토리에서만 삭제됩니다. 원본과 복구용 사본은 유지됩니다." confirmLabel="삭제"
        onConfirm={() => removing && lib.save([{ op: "delete", targetId: removing.id }], closeDetail)}
        onClose={() => setRemoving(undefined)} onCloseFocus={() => trigger.current?.focus()} />
      {install && (
        <Install
          data={data}
          close={() => setInstall(false)}
          done={async () => {
            setInstall(false);
            setSource("");
            setKind("");
            setQ("");
            setSelected("");
            await lib.load();
          }}
        />
      )}
      {mode && (
        <Overlay title={mode} close={close}>
          {mode === "도구 관리" && (
            <div className="mi-menu">
              <Button variant="ghost" onClick={() => setMode("변경 이력")}>
                <History />
                변경 이력{data.pending.length ? " · 검토 " + data.pending.length : ""}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setPicked([]);
                  setMode("묶음 관리");
                }}
              >
                <Layers />
                묶음 관리
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  close();
                  edit();
                }}
              >
                <Puzzle />
                스킬 보관함 열기
              </Button>
              {data.pending.length > 0 && <Button size="xs" variant="ghost" onClick={() => setMode("변경 이력")}>검토 대기 {data.pending.length}개</Button>}
              <small>{data.device} · 다음 실행부터 적용 · 개인 설정은 유지됩니다.</small>
            </div>
          )}
          {mode === "가져오기" && (
            <>
              <small>선택한 도구를 이 PC의 인벤토리에 복사합니다. 원본은 그대로 유지됩니다.</small>
              <nav className="iv-origins">
                <OptionSelect label="가져올 출처" value={manual ? "manual" : engine} options={origins} onChange={pickOrigin} />
                {origins.map(({ value, label }) => (
                  <Button
                    size="sm"
                    variant="ghost"
                    key={value}
                    aria-pressed={manual ? value === "manual" : value === engine}
                    onClick={() => pickOrigin(value)}
                  >
                    {label}
                  </Button>
                ))}
              </nav>
              {manual ? (
                <>
                  <OptionSelect
                    label="종류"
                    value={manual}
                    onChange={(v) => {
                      setManual(v as Kind);
                      setValue("");
                    }}
                    options={[
                      { value: "skill", label: "스킬 폴더" },
                      { value: "mcp", label: "MCP" },
                      { value: "cli", label: "CLI" },
                    ]}
                  />
                  <Input
                    className="material-control"
                    aria-label="이름"
                    placeholder="이름"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <Textarea
                    aria-label="정의"
                    placeholder={
                      manual === "mcp"
                        ? '인증값을 뺀 서버 JSON  {"command":"node","args":["server.js"]}'
                        : manual === "skill"
                        ? "SKILL.md가 있는 폴더의 절대 경로"
                        : "실행 파일 경로 또는 명령"
                    }
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                  <footer>
                    {manual === "skill" && (
                      <Button size="sm" variant="outline" onClick={() => edit()}>
                        SKILL.md 작성
                      </Button>
                    )}
                    <Button
                      size="sm"
                      disabled={!name || !value || lib.busy}
                      onClick={() => lib.save([{ op: "manual", kind: manual, name, value }], saved)}
                    >
                      인벤토리에 등록
                    </Button>
                  </footer>
                </>
              ) : (
                <>
                  <nav className="iv-filters">
                    {!mobile && <small>{data.device}</small>}
                    <OptionSelect
                      label="범위"
                      value={project}
                      onChange={setProject}
                      options={[{ value: "", label: "개인 설정" }, ...data.projects.map((p) => ({ value: p.id, label: p.name }))]}
                    />
                    {engine !== "pc" && engine !== "relay" && (
                      <OptionSelect
                        label="계정"
                        value={account}
                        onChange={setAccount}
                        disabled={!scan}
                        options={[{ value: "", label: "활성 계정" }, ...accounts.map(a => ({ value: a.id, label: a.label }))]}
                      />
                    )}
                    {mobile ? (
                      <FindField label="도구 검색" value={search} onChange={setSearch} />
                    ) : (
                      <Input
                        className="material-control"
                        type="search"
                        aria-label="도구 검색"
                        placeholder="도구 검색"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                      />
                    )}
                  </nav>
                  {scan && selectTools(visible.filter(canCopy))}
                  <div className="iv-scroll iv-candidates">
                    <div className="iv-checked">
                      {mobile && <small>{data.device}</small>}
                      {scan?.at && <small>마지막 확인 {new Date(scan.at).toLocaleString()}</small>}
                    </div>
                    {scan?.missing?.map((m, i) => (
                      <p key={i}>{m} · 보관한 버전 유지</p>
                    ))}
                    {scan?.warnings.map((w) => (
                      <p key={w} role="alert">
                        {w}
                      </p>
                    ))}
                    {!scan
                      ? <LoadingStatus>가져올 도구 확인 중…</LoadingStatus>
                      : !scan.candidates.length
                      ? "도구가 없습니다. 설치 위치와 계정을 확인하세요."
                      : !visible.length
                      ? "검색 결과가 없습니다."
                      : visible.map((t) => {
                          const known = knownItem(t),
                            same = known?.versions.some((v) => v.digest === t.digest);
                          return (
                            <label key={t.id}>
                              <Checkbox disabled={!canCopy(t)} checked={selectedIds.has(t.id)} onChange={() => toggle(t)} />
                              <Name tool={t} />
                              <small>
                                {mobile && kindNames[t.kind] + " · "}
                                {t.origin} ·{" "}
                                {t.reason ?? (known?.archived ? "보관 중지" : same
                                  ? "이미 보관"
                                  : known
                                  ? "새 버전"
                                  : tools.some((x) => x.name === t.name && x.kind === t.kind)
                                  ? "동명 · 별도 보관"
                                  : t.disabled ? "원본 꺼짐 · 복사 가능" : "새 항목")}
                              </small>
                            </label>
                          );
                        })}
                  </div>
                  <footer className="iv-import-actions">
                    <small>{picked.length}개 선택</small>
                    <Button size="sm" disabled={!picked.length || lib.busy} onClick={submitImport}>
                      {lib.busy ? "복사 중…" : "인벤토리에 복사"}
                    </Button>
                  </footer>
                </>
              )}
            </>
          )}
          {mode === "여러 봇에서 켜기" && (
            <>
              <p>{group || picked.map(t => t.name).join(", ")}</p>
              <SelectAll
                ids={bots.map((b) => b.id)}
                selected={new Set(targets)}
                change={(on) => setTargets(on ? bots.map((b) => b.id) : [])}
              />
              <div className="iv-scroll">
                {bots.map((b) => (
                  <label key={b.id}>
                    <Checkbox
                      checked={targets.includes(b.id)}
                      onChange={(e) => setTargets(e.target.checked ? [...targets, b.id] : targets.filter((id) => id !== b.id))}
                    />
                    {b.name}
                    <small>{engineNames[b.engine]}</small>
                  </label>
                ))}
              </div>
              <footer>
                <Button size="sm" disabled={!targets.length || !picked.length || lib.busy} onClick={assign}>
                  선택한 봇에서 켜기
                </Button>
              </footer>
            </>
          )}
          {mode === "묶음 관리" && (
            <>
              <nav>
                {groups.map((g) => (
                  <Button
                    size="sm"
                    variant="outline"
                    key={g.name}
                    onClick={() => {
                      setGroup(g.name);
                      setPicked(available.filter(t => g.ids.includes(t.id)));
                      setMode("여러 봇에서 켜기");
                    }}
                  >
                    {g.name} 켜기
                  </Button>
                ))}
              </nav>
              <Input
                className="material-control"
                placeholder="새 묶음 이름 또는 바꿀 묶음 이름"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              {selectTools(available)}
              <div className="iv-scroll">
                {available.map((t) => (
                  <label key={t.id}>
                    <Checkbox checked={selectedIds.has(t.id)} onChange={() => toggle(t)} />
                    <Name tool={t} />
                  </label>
                ))}
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={!name || !picked.length}
                onClick={() => lib.save([{ op: "group", name, ids: picked.map((t) => t.id) }], close)}
              >
                묶음 저장
              </Button>
            </>
          )}
          {mode === "변경 이력" && (
            <div className="iv-scroll">
              <h3>검토 대기 {data.pending.length}</h3>
              {data.pending.map((p) => (
                <section key={p.id}>
                  <Button size="sm" variant="outline" onClick={() => { close(); lib.setReview(p); }}>
                    {p.actor === "owner" ? "직접 요청" : "AI 제안"} · {p.lines.length}건 검토
                  </Button>
                  <small>{p.lines[0]}</small>
                </section>
              ))}
              {data.history.map((h, i) => (
                <section key={h.id}>
                  <h3>{new Date(h.at).toLocaleString()}{h.approval === "chat" ? " · 채팅 승인" : h.approval === "delegated" ? " · 위임 등록" : ""}</h3>
                  {h.lines.map((l, j) => (
                    <p key={j}>{l}</p>
                  ))}
                  {!i && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => lib.work(async () => { lib.setReview(await call<Proposal>({ action: "rollback", id: h.id })); close(); })}
                    >
                      되돌리기
                    </Button>
                  )}
                </section>
              ))}
            </div>
          )}
          {lib.error && <p role="alert">{lib.error}</p>}
        </Overlay>
      )}
    </div>
  );
}
