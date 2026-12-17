import type { Command } from "commander";
import { blueprintLabel, MATERIAL_KIND_LABELS, MATERIAL_KINDS, mergeMaterials, openMaterials, parseMaterialRef, resolveBlueprint, resolveTask, type MaterialKind, type MaterialRef, type MaterialRule, type MaterialRulePatch, type NativeBot } from "@relay/core";
import { loadBlueprints } from "../../blueprint/blueprint-cli";
import { loadConfig, type Config } from "../../config";
import { invalid, RelayError } from "../../errors";
import { MemoIndex } from "../../notes/memo";
import { readNotes } from "../../notes/source";
import { eventLabel, resolveEvent, withEvents } from "../../planner/event-cli";
import { label as taskLabel, withTasks } from "../../planner/task-cli";
import { withNativeBots, type NativeBots } from "./index";
import { allMaterials, botMaterials, setMaterials } from "./materials";
import { turnBotId } from "./turn";

// `relay bot access`: 봇이 볼 수 있는 Relay 자료와 고치기·지우기 권한을 주인이 정한다. 봇의 차례 안에서는 보지도 고치지도 못한다.

type Tools = { asciiJson: (value: unknown) => string; resolveBot: (bots: NativeBots, query: string) => NativeBot };
type Named = MaterialRef & { title: string | null };

const collect = (value: string, list: string[]) => [...list, value];
const onOff = (value: string | undefined, name: string): boolean | undefined => {
  if (value === undefined) return undefined;
  if (value !== "on" && value !== "off") invalid(`${name}: on이나 off를 적어 주세요.`);
  return value === "on";
};

/** 종류마다 한 번만 읽어 ID를 실제 자료로 찾는다. */
function finder(config: Config) {
  const once = <T>(read: () => Promise<T>) => { let made: Promise<T> | null = null; return () => (made ??= read()); };
  const notes = once(async () => { const list = await readNotes(config); return new MemoIndex(list.items, list.revision, ""); });
  const tasks = once(async () => (await withTasks(config, false, (access) => access.tasks())).items);
  const events = once(async () => (await withEvents(config, false, (access) => access.events())).items);
  const blueprints = once(async () => (await loadBlueprints(config)).items);
  return async (kind: MaterialKind, id: string): Promise<Named> => {
    if (kind === "task") { const item = resolveTask(await tasks(), id); return { kind, id: item.id, title: taskLabel(item) }; }
    if (kind === "event") { const item = resolveEvent(await events(), id); return { kind, id: item.id, title: eventLabel(item) }; }
    if (kind === "blueprint") { const item = resolveBlueprint(await blueprints(), id); return { kind, id: item.id, title: blueprintLabel(item) }; }
    // 폴더와 메모는 같은 ID 공간을 쓴다. 준 종류와 달라도 실제 종류를 따른다.
    const item = (await notes()).resolve(id);
    return { kind: item.kind, id: item.id, title: item.kind === "folder" ? item.name : item.title.trim() || item.body.split("\n").find((line) => line.trim())?.trim().slice(0, 60) || "제목 없는 메모" };
  };
}

function refOf(raw: string, name: string): { kind: MaterialKind; id: string } {
  const at = raw.indexOf(":"), kind = raw.slice(0, at), id = raw.slice(at + 1).trim();
  if (at < 1 || !(MATERIAL_KINDS as readonly string[]).includes(kind) || !id) invalid(`${name}: <종류>:<ID>로 적어 주세요. 종류: ${MATERIAL_KINDS.map((item) => `${item}(${MATERIAL_KIND_LABELS[item]})`).join(", ")}`);
  return { kind: kind as MaterialKind, id };
}

export function accessCommands(bot: Command, tools: Tools) {
  bot.command("access [bot]").description("봇이 볼 수 있는 Relay 자료와 고치기·지우기 권한 보기·정하기. 봇을 비우면 모든 봇에 함께 적용할 것 (기본은 모두 허용)")
    .option("--exclude <kind:id>", `제외할 자료 (여러 번). 폴더를 제외하면 그 아래도 제외됨. 종류: ${MATERIAL_KINDS.join(" | ")}`, collect, [])
    .option("--include <kind:id>", "제외한 것을 다시 보이게 함 (여러 번)", collect, [])
    .option("--edit <on|off>", "있는 자료 고치기 (Task의 상태·기록 포함). 꺼도 새로 만들기는 됨").option("--remove <on|off>", "있는 자료 지우기")
    .action(async (query: string | undefined, o: { exclude: string[]; include: string[]; edit?: string; remove?: string }, c: Command) => {
      if (turnBotId()) throw new RelayError("FORBIDDEN", "자료 접근은 주인만 보고 정합니다. 필요한 자료가 있으면 답에 적어 사용자에게 알려 주세요.", 2, 403);
      const config = loadConfig(c.optsWithGlobals().dataDir), data = config.dataDirectory;
      const target = query === undefined ? null : await withNativeBots(config, false, (bots) => tools.resolveBot(bots, query));
      const find = finder(config), now = (): MaterialRule => (target ? botMaterials(data, target.id) : allMaterials(data));
      const edit = onOff(o.edit, "--edit"), remove = onOff(o.remove, "--remove");
      const add: MaterialRef[] = [], drop: MaterialRef[] = [];
      for (const raw of o.exclude) { const { kind, id } = refOf(raw, "--exclude"), found = await find(kind, id); add.push(parseMaterialRef({ kind: found.kind, id: found.id }, "--exclude")); }
      for (const raw of o.include) {
        // 지워진 자료도 목록에서 뺄 수 있게, 실제 자료가 아니라 제외한 목록에서 찾는다.
        const { id } = refOf(raw, "--include"), matches = now().excluded.filter((item) => item.id === id || (id.length >= 6 && item.id.startsWith(id)));
        if (matches.length !== 1) throw new RelayError("NOT_FOUND", matches.length ? `‘${id}’로 시작하는 제외 항목이 여럿입니다. 더 긴 ID로 지정하세요.` : `제외한 목록에 없습니다: ${raw}${target ? " (모든 봇에서 제외한 것이면 봇을 비우고 부르세요)" : ""}`, 3, 404);
        drop.push(matches[0]!);
      }
      const patch: MaterialRulePatch = { ...(add.length ? { add } : {}), ...(drop.length ? { drop } : {}), ...(edit === undefined ? {} : { edit }), ...(remove === undefined ? {} : { remove }) };
      const changed = Object.keys(patch).length > 0, rule = changed ? setMaterials(data, target?.id ?? null, patch) : now();
      const all = allMaterials(data), effective = mergeMaterials(all, target ? rule : openMaterials());
      const named = async (items: readonly MaterialRef[]): Promise<Named[]> => { const list: Named[] = []; for (const item of items) list.push(await find(item.kind, item.id).catch(() => ({ ...item, title: null }))); return list; };
      const own = await named(rule.excluded), shared = target ? await named(all.excluded) : [];
      const result = { schemaVersion: 1 as const, bot: target ? { id: target.id, name: target.name } : null, rule, all, effective };
      const row = (item: Named) => `- ${MATERIAL_KIND_LABELS[item.kind]} ${item.title === null ? "(지워진 자료)" : `「${item.title}」`} · ${item.kind}:${item.id}`;
      const may = (value: boolean, on: boolean) => `${value ? "허용" : "끔"}${target && value !== on ? " (모든 봇에서 끔)" : ""}`;
      const text = [
        `${changed ? "자료 접근을 바꿨습니다. 다음 명령부터 적용됩니다.\n" : ""}${target ? `${target.name}이 쓰는 Relay 자료` : "모든 봇이 쓰는 Relay 자료"}`,
        `- 있는 자료 고치기: ${may(effective.edit, rule.edit)}`, `- 있는 자료 지우기: ${may(effective.remove, rule.remove)}`,
        ...(own.length ? ["", `제외한 자료 ${own.length}개`, ...own.map(row)] : ["", "제외한 자료가 없습니다(모두 볼 수 있음)."]),
        ...(shared.length ? ["", `모든 봇에서 제외한 자료 ${shared.length}개`, ...shared.map(row)] : []),
        "", "제외하기: relay bot access [봇] --exclude folder:<ID> · 풀기: --include <종류>:<ID> · 권한: --edit on|off --remove on|off",
      ].join("\n");
      process.stdout.write(c.optsWithGlobals().json ? `${tools.asciiJson(result)}\n` : `${text}\n`);
    });
}
