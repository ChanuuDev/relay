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
  ChevronRight,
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
  Sparkles,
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
  bots: { id: string; name: string }[];
  revision: number;
  state: Catalog;
  legacy: Tool[];
  pending: Proposal[];
  history: Proposal[];
  warnings: string[];
  projects: { id: string; name: string }[];
  accounts: { engine: NativeBotEngine; active: string; choices: { id: string; label: string }[] }[];
};
type Scan = { candidates: Tool[]; warnings: string[]; missing?: string[]; at?: number };
type Draft = { checked: number; revision: number; operations: Op[] };
function draftFor(data: Data, bot?: NativeBotView) {
  return ["relay.inventory", data.deviceKey, bot?.id ?? "all"].join(".");
}
const includes = (t: Tool, text: string) =>
  [t.name, t.description, t.origin, engineNames[t.engine]].join(" ").toLowerCase().includes(text.trim().toLowerCase());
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
function Source({ tool: t }: { tool: Tool }) {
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

function useLibrary(bot?: NativeBotView) {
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
      const [result, plan] = await Promise.all([call<Data>({ action: "list" }), bot ? effective(bot.id, bot.engine) : undefined]);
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
    if (busy) return;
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
            title="변경안 검토"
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
                변경안 폐기
              </Button>
              {editing ? (
                <Button size="sm" disabled={busy} onClick={() => plan(editing.filter(Boolean))}>
                  수정안 다시 검토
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
                  변경안 적용
                </Button>
              )}
            </footer>
          </Overlay>
        )}
      </>
    );
  }
  return { data, view, error, busy, loading, panel, load, plan, work, setReview, setError };
}

export function BotTools({ bot, manage, legacy }: { bot: NativeBotView; manage?: () => void; legacy: ReactNode }) {
  const lib = useLibrary(bot),
    { view, data } = lib;
  const [filter, setFilter] = useState("전체"),
    [q, setQ] = useState(""),
    [edits, setEdits] = useState<Record<string, Op>>({});
  const [old, setOld] = useState(false);
  if (old)
    return (
      <>
        <Button size="sm" variant="outline" className="iv-back" onClick={() => setOld(false)}>
          ← 이 봇의 도구
        </Button>
        {legacy}
      </>
    );
  const rows = view?.rows ?? [],
    changed = Object.values(edits);
  const shown = rows.filter(
    (r) =>
      includes(r.tool, q) &&
      (filter === "전체" || (filter === "직접 바꾼 항목" ? r.rule || edits[r.tool.id] : ["보류", "차단"].includes(r.status)))
  );
  return (
    <div className="inventory" id="botset-panel-skills" role="tabpanel" aria-labelledby="botset-tab-skills">
      <header>
        <div>
          <h2>이 봇의 도구</h2>
          <small>
            {engineNames[bot.engine]} · {bot.model || "기본 모델"} · {NATIVE_BOT_LEVEL_LABELS[bot.level]} · {data?.device ?? "실행 PC"}
          </small>
        </div>
        <Button size="sm" variant="outline" onClick={manage}>
          <Boxes />
          Inventory 열기
        </Button>
      </header>
      <nav>
        <div className="planner-segment" role="group" aria-label="도구 상태">
          {["전체", "직접 바꾼 항목", "확인 필요"].map((x) => (
            <button type="button" key={x} aria-pressed={filter === x} onClick={() => setFilter(x)}>
              {x}
            </button>
          ))}
        </div>
        <Input className="material-control" type="search" placeholder="이름 검색" value={q} onChange={(e) => setQ(e.target.value)} />
      </nav>
      {lib.panel(() => setEdits({}))}
      <div className="iv-scroll">
        {view?.warnings.map((w) => (
          <p key={w} role="alert">
            {w}
          </p>
        ))}
        <Button size="sm" variant="outline" onClick={() => setOld(true)}>
          기존 스킬 배정 관리 ({bot.skills?.length ?? 0})
        </Button>
        {view && !shown.length && <p>표시할 도구가 없습니다.</p>}
        {!view && lib.loading && <LoadingStatus>도구 확인 중…</LoadingStatus>}
        {shown.map(({ tool: t, rule, status, reason }) => {
          const item = data?.state.items.find((i) => i.id === t.id);
          const value = edits[t.id]?.op ?? rule?.action ?? "inherit";
          return (
            <div className="iv-row iv-rule" key={t.id}>
              <Name tool={t} />
              <Source tool={t} />
              <OptionSelect
                label={t.name + " 선택"}
                value={value}
                onChange={(choice) => {
                  const op = choice as Op["op"],
                    next = { ...edits };
                  if (op === (rule?.action ?? "inherit")) delete next[t.id];
                  else next[t.id] = { op, botId: bot.id, targetId: t.id, scope: rule?.scope ?? "all" };
                  setEdits(next);
                }}
                options={[
                  { value: "inherit", label: "기본 따르기" },
                  {
                    value: "pin",
                    disabled: item?.archived,
                    label: !item ? "보관 후 고정" : status === "기본" || status === "사본 고정" ? "사본 고정" : "추가",
                  },
                  { value: "exclude", label: "제외" },
                ]}
                className={value === "exclude" ? "text-destructive" : undefined}
              />
              <span data-state={status}>
                {edits[t.id] ? "변경 예정" : status}
                <small>{reason}</small>
              </span>
            </div>
          );
        })}
      </div>
      <footer>
        <small>
          {["기본", "추가", "사본 고정", "제외", "보류", "차단"]
            .map((x) => x + " " + rows.filter((r) => r.status === x).length)
            .join(" · ")}
        </small>
        <Button size="sm" variant="outline" disabled={!changed.length} onClick={() => setEdits({})}>
          되돌리기
        </Button>
        <Button
          size="sm"
          disabled={!changed.length || lib.busy}
          onClick={() =>
            lib.plan(
              changed.flatMap((op) =>
                op.op === "pin" && !data?.state.items.some((i) => i.id === op.targetId)
                  ? [{ op: "import" as const, targetId: op.targetId }, op]
                  : [op]
              )
            )
          }
        >
          변경 저장
        </Button>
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
    { data } = lib,
    bots = useNativeBots((s) => s.items);
  const mobile = useMobileApp();
  const [mode, setMode] = useState<"도구 관리" | "가져오기" | "봇에 배정" | "AI로 구성" | "변경 이력" | "묶음 관리">();
  const [install, setInstall] = useState(false);
  const [kind, setKind] = useState<Kind | "">(""),
    [q, setQ] = useState(""),
    [source, setSource] = useState(""),
    [selected, setSelected] = useState(""),
    [version, setVersion] = useState("");
  const [targets, setTargets] = useState<string[]>([]),
    [required, setRequired] = useState(false),
    [scope, setScope] = useState<"all" | NativeBotEngine>("all");
  const [engine, setEngine] = useState<Origin>("codex"),
    [project, setProject] = useState(""),
    [account, setAccount] = useState("");
  const [scan, setScan] = useState<Scan>(),
    [search, setSearch] = useState(""),
    [picked, setPicked] = useState<Tool[]>([]);
  const [manual, setManual] = useState<Kind | "">(""),
    [name, setName] = useState(""),
    [value, setValue] = useState("");
  const [assistant, setAssistant] = useState(""),
    [prompt, setPrompt] = useState(""),
    [group, setGroup] = useState("");
  const trigger = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setMode(undefined);
    setTargets([]);
    setGroup("");
    setValue("");
    setName("");
    setRequired(false);
    setScope("all");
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
  const tools = [...items.map((i) => i.versions.at(-1)!), ...data.legacy.filter((t) => !items.some((i) => i.id === t.id))];
  const filtered = tools.filter(
    (t) => (!kind || kind === t.kind) && (!source || source === t.engine || t.origin.startsWith(source + " ·")) && includes(t, q)
  );
  const itemFor = (id: string) => items.find((i) => i.id === id);
  const current = filtered.find((t) => t.id === selected),
    detail = current ?? filtered[0],
    item = detail && itemFor(detail.id);
  const tool = item?.versions.find((v) => v.digest === version) ?? detail;
  const assigned = (t: Tool) => rules.filter((r) => r.tool.id === t.id);
  const users = (t: Tool) => bots.filter((b) => t.bots?.includes(b.id) || assigned(t).some((r) => r.botId === b.id && r.action === "pin"));
  const state = (t: Tool) =>
    itemFor(t.id)?.archived
      ? "보관 중지"
      : t.reason
      ? "검토 필요"
      : t.kind === "mcp"
      ? "연결 확인"
      : t.engine === "relay"
      ? "기존 설정"
      : "보관됨";
  const profile = data.accounts.find((a) => a.engine === engine);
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
  const send = () => {
    const bot = bots.find((b) => b.id === assistant);
    if (!bot) return;
    void openApp("chat", {
      bot: bot.id, name: bot.name, agent: engineNames[bot.engine],
      request: "인벤토리에 " + prompt.trim()
    });
    close();
  };
  const submitImport = (assign: boolean) => {
    const ops: Op[] = picked.map((t) => ({ op: "import", targetId: t.id, digest: t.digest, account: t.account, engine: t.engine }));
    if (assign) {
      setMode("봇에 배정");
      return;
    }
    void lib.plan(ops);
  };
  const assign = () => {
    const ops: Op[] = [];
    if (group) for (const botId of targets) ops.push({ op: "bundle", name: group, botId, scope });
    else
      for (const t of picked) {
        if (!itemFor(t.id)?.versions.some((v) => v.digest === t.digest))
          ops.push({ op: "import", targetId: t.id, digest: t.digest, account: t.account, engine: t.engine });
        for (const botId of targets) ops.push({ op: "pin", targetId: t.id, botId, digest: t.digest, scope, required });
      }
    void lib.plan(ops);
  };
  const startImport = () => {
    setPicked([]);
    setManual("");
    setSearch("");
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
          <Button size="icon-sm" variant="ghost" aria-label="AI로 구성" title="AI로 구성" onClick={() => {
            if (!prompt && current) setPrompt(current.name + " ");
            setMode("AI로 구성");
          }}>
            <Sparkles />
          </Button>
          {!empty && <>
            <Button size="icon-sm" variant="ghost" aria-label="설치" title="설치" onClick={() => setInstall(true)}><Plus /></Button>
            <Button size="icon-sm" variant="ghost" aria-label="가져오기" title="가져오기" onClick={startImport}><Download /></Button>
          </>}
        </WindowIcons>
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
          {!mobile && !!filtered.length && <div className="iv-row iv-label">
            <span>도구 이름</span>
            <span>가져온 곳</span>
            <span>상태</span>
            <span>배정된 봇</span>
          </div>}
          {!!filtered.length && <div className={mobile ? "m-card mi-items" : undefined}>
            {filtered.map((t) => {
              const count = users(t).length;
              const status = state(t);
              return (
                <Button
                  size="sm"
                  variant="ghost"
                  className="iv-row"
                  key={t.id}
                  aria-current={mobile ? undefined : detail === t}
                  onClick={(e) => {
                    trigger.current = e.currentTarget;
                    setSelected(t.id);
                    setVersion("");
                  }}
                >
                  <Name tool={t} />
                  {mobile ? (
                    <>
                      <span className="mi-source">
                        <Source tool={t} /> · {kindNames[t.kind]}
                      </span>
                      <span className="mi-status" data-state={status}>
                        {(!count || status !== "보관됨") && <span>{status}</span>}
                        {count > 0 && <span>봇 {count}개</span>}
                      </span>
                      <ChevronRight className="m-row-go" aria-hidden="true" />
                    </>
                  ) : (
                    <>
                      <Source tool={t} />
                      <span data-state={status}>{status}</span>
                      <span>봇 {count}개</span>
                    </>
                  )}
                </Button>
              );
            })}
          </div>}
          {!filtered.length && (mobile ? (
            <div className="m-blank">
              <span className="m-start-mark"><PackageOpen aria-hidden="true" /></span>
              <h3>{empty ? "첫 도구 추가" : "검색 결과가 없습니다"}</h3>
              {empty ? <p>에이전트에서 도구를 가져오거나 새 스킬, MCP, CLI를 설치하세요.</p> : resetFilters}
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
                  {empty ? "에이전트에서 도구를 가져오거나 새 도구를 설치하세요." : "이름이나 필터를 바꿔 다시 찾아보세요."}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent className="flex-row flex-wrap justify-center gap-2">
                {empty ? <>{importButton}{installButton}</> : resetFilters}
              </EmptyContent>
            </Empty>
          ))}
        </div>
        {tool && (
          <aside className="iv-scroll">
            <header>
              <Name tool={tool} />
              <Button size="icon-sm" variant="ghost" onClick={closeDetail} className="iv-dismiss" aria-label="상세 닫기">
                <X />
              </Button>
            </header>
            <p>{tool.description || "설명이 없습니다."}</p>
            <Source tool={tool} />
            <small>
              {tool.origin} · {state(tool)}
            </small>
            {tool.reason && <p role="alert">{tool.reason} · 원본에서 연결을 확인하고 다시 가져오세요.</p>}
            {item && !tool.origin.startsWith("npm ·") && !tool.origin.startsWith("GitHub ·") && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setPicked([]);
                  setSearch(tool.name);
                  setEngine(tool.engine);
                  setAccount(tool.account ?? "");
                  setProject(tool.project ?? "");
                  setManual(tool.origin === "직접 등록" ? tool.kind : "");
                  setName(tool.name);
                  setMode("가져오기");
                }}
              >
                {tool.origin === "직접 등록" ? "다시 연결" : "원본 다시 확인"}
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
              <h3>배정된 봇 {users(tool).length}</h3>
              <div className="iv-actions">
                {users(tool).map((b) => (
                  <Button
                    size="sm"
                    variant="outline"
                    key={b.id}
                    onClick={() => void openApp("bots", { act: "bot", id: b.id, tab: "skills" })}
                  >
                    {b.name} · {engineNames[b.engine]}
                  </Button>
                ))}
              </div>
              {assigned(tool).map((r) => {
                const on = r.action === "pin";
                const bot = bots.find((b) => b.id === r.botId);
                const change = (op: "pin" | "inherit" | "exclude") =>
                  lib.plan([{ op, botId: r.botId, targetId: tool.id, scope: r.scope, digest: r.tool.digest, required: r.required }]);
                return (
                  <div key={r.botId + r.scope} className="iv-control">
                    <small>
                      {mobile && on && bot && assigned(tool).length === 1 && users(tool).length === 1
                        ? ""
                        : (bot?.name ?? "삭제된 봇") + " · "}
                      {r.scope === "all" ? "공통" : engineNames[r.scope]} · {on ? "켜짐" : "꺼짐"}
                    </small>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={lib.busy || (!on && item?.archived)}
                      onClick={() => change(on ? "exclude" : item?.versions.some((v) => v.digest === r.tool.digest) ? "pin" : "inherit")}
                    >
                      {on ? "끄기" : "켜기"}
                    </Button>
                    <Button size="sm" variant="outline" disabled={lib.busy} onClick={() => change("inherit")}>
                      배정 해제
                    </Button>
                  </div>
                );
              })}
            </section>
            <Button
              size="sm"
              disabled={item?.archived}
              onClick={() => {
                setPicked([tool]);
                setMode("봇에 배정");
              }}
            >
              <Plus />
              봇에 배정
            </Button>
            {tool.engine === "relay" && tool.kind === "skill" && (
              <Button size="sm" variant="outline" onClick={() => edit(tool.name)}>
                원본 편집
              </Button>
            )}
            {item && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => lib.plan([{ op: item.archived ? "restore" : "archive", targetId: item.id }])}
                >
                  {item.archived ? "보관 재개" : "보관 중지"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={assigned(tool).length > 0}
                  onClick={() => lib.plan([{ op: "delete", targetId: item.id }])}
                >
                  삭제
                </Button>
                <small>목록에서 삭제해도 원본과 복구용 사본은 유지됩니다.</small>
                {assigned(tool).length > 0 && <small>삭제하려면 먼저 봇별 배정을 해제하세요.</small>}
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
          <small>{data.device} · 직접 배정 기준</small>
        </footer>
      )}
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
              <Button variant="ghost" onClick={() => setMode("AI로 구성")}>
                <Sparkles />
                AI로 구성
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
          <small>{data.device} · 직접 배정 기준</small>
            </div>
          )}
          {mode === "가져오기" && (
            <>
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
                      onClick={() => lib.plan([{ op: "manual", kind: manual, name, value }])}
                    >
                      등록 검토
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
                    {profile && (
                      <OptionSelect
                        label="계정"
                        value={account}
                        onChange={setAccount}
                        options={[{ value: "", label: "활성 계정" }, ...profile.choices.map((a) => ({ value: a.id, label: a.label }))]}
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
                  {scan && selectTools(visible)}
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
                          const known = itemFor(t.id),
                            same = known?.versions.some((v) => v.digest === t.digest);
                          return (
                            <label key={t.id}>
                              <Checkbox checked={selectedIds.has(t.id)} onChange={() => toggle(t)} />
                              <Name tool={t} />
                              <small>
                                {mobile && kindNames[t.kind] + " · "}
                                {t.origin} ·{" "}
                                {same
                                  ? "이미 보관"
                                  : known
                                  ? "새 버전"
                                  : tools.some((x) => x.name === t.name && x.kind === t.kind)
                                  ? "동명 · 별도 보관"
                                  : t.reason ?? "새 항목"}
                              </small>
                            </label>
                          );
                        })}
                  </div>
                  <footer className="iv-import-actions">
                    <small>{picked.length}개 선택</small>
                    <Button size="sm" variant="outline" disabled={!picked.length} onClick={() => submitImport(true)}>
                      보관 후 봇 선택
                    </Button>
                    <Button size="sm" disabled={!picked.length || lib.busy} onClick={() => submitImport(false)}>
                      보관만
                    </Button>
                  </footer>
                </>
              )}
            </>
          )}
          {mode === "봇에 배정" && (
            <>
              <p>{group || picked.map((t) => t.name).join(", ")}</p>
              <OptionSelect
                label="배정 범위"
                value={scope}
                onChange={(v) => setScope(v as typeof scope)}
                options={[
                  { value: "all", label: "모든 에이전트" },
                  ...Object.entries(NATIVE_BOT_ENGINE_LABELS).map(([value, label]) => ({ value, label })),
                ]}
              />
              {!group && (
                <label>
                  <Checkbox checked={required} onChange={(e) => setRequired(e.target.checked)} />
                  필수 도구로 지정 · 사용할 수 없으면 실행 중단
                </label>
              )}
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
                    <small>
                      {engineNames[b.engine]} · {NATIVE_BOT_LEVEL_LABELS[b.level]}
                      {b.running ? " · 실행 중" : ""}
                    </small>
                  </label>
                ))}
              </div>
              <footer>
                <Button size="sm" disabled={!targets.length || lib.busy} onClick={assign}>
                  배정 검토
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
                      setMode("봇에 배정");
                    }}
                  >
                    {g.name} 배정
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
                onClick={() => lib.plan([{ op: "group", name, ids: picked.map((t) => t.id) }])}
              >
                묶음 저장
              </Button>
            </>
          )}
          {mode === "AI로 구성" && (
            <>
              <OptionSelect
                label="변경안을 작성할 봇"
                value={assistant}
                onChange={setAssistant}
                options={[
                  { value: "", label: "변경안을 작성할 봇 선택" },
                  ...bots.filter((b) => b.enabled).map((b) => ({ value: b.id, label: b.name + " · " + engineNames[b.engine] })),
                ]}
              />
              <Textarea
                value={prompt}
                placeholder="Claude의 디자인 스킬을 기획 봇에 추가해 줘."
                onChange={(e) => setPrompt(e.target.value)}
              />
              <Button size="sm" disabled={!assistant || !prompt.trim()} onClick={send}>
                Chat에서 요청 확인
              </Button>
            </>
          )}
          {mode === "변경 이력" && (
            <div className="iv-scroll">
              <h3>검토 대기 {data.pending.length}</h3>
              {data.pending.map((p) => (
                <section key={p.id}>
                  <Button size="sm" variant="outline" onClick={() => lib.setReview(p)}>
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
                      onClick={() => lib.work(async () => lib.setReview(await call<Proposal>({ action: "rollback", id: h.id })))}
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
