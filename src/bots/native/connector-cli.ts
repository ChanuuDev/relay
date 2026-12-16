import { readFileSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import {
  CONNECTOR_ACTIONS, CONNECTOR_SERVICE_LABELS, CONNECTOR_SERVICES, connectorActionLabel, parseConnectorApp, parseConnectorLabel, parseConnectorProvider, parseConnectorService,
  type ConnectorAccount, type ConnectorAction, type ConnectorService, type NativeBot,
} from "@relay/core";
import { loadConfig } from "../../config";
import { invalid, RelayError } from "../../errors";
import { refreshConnectorGuides } from "./api";
import { driveRead, driveSearch, driveUpdate, driveUpload, gmailDraft, gmailRead, gmailSearch, gmailSend, parseMail, sendKey, type MailSummary } from "./connector-google";
import type { Connectors } from "./connectors";
import { withNativeBots, type NativeBots } from "./index";

/*
 * `relay connector`: 외부 서비스 계정(Gmail·Google Drive).
 *
 * - 주인: OAuth 클라이언트를 등록하고(app), 계정을 연결하고(add), 봇마다 계정과 허용 행동을 준다(grant·revoke).
 *   봇의 차례 안에서는 이 명령들을 받지 않는다: 봇은 자신이 쓸 계정과 범위를 넓힐 수 없다.
 * - 봇: 자기 차례 안에서 `gmail …`·`drive …`로 받은 계정을 쓴다. 어느 봇인지는 실행 환경(RELAY_BOT_ID)에서 읽고,
 *   계정마다 허용한 행동인지 Relay가 확인한다. 계정을 밝히지 않았고 고를 수 있는 계정이 여럿이면 고르지 않는다.
 */

type Tools = { asciiJson: (value: unknown) => string };

const print = (command: Command, tools: Tools, data: unknown, text: string): void =>
  void process.stdout.write(command.optsWithGlobals().json ? `${tools.asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));

const botIdOf = () => process.env.RELAY_BOT_ID?.trim() || null;
const open = <T>(command: Command, action: (bots: NativeBots) => T | Promise<T>) => withNativeBots(loadConfig(command.optsWithGlobals().dataDir), false, action);

/** 주인만 하는 일. 봇의 차례 안에서는 받지 않는다. */
function owner<T>(command: Command, action: (bots: NativeBots) => T | Promise<T>): Promise<T> {
  if (botIdOf()) throw new RelayError("FORBIDDEN", "봇의 차례 안에서는 연결 계정과 허용 범위를 바꿀 수 없습니다. 주인이 설정의 「연결 계정」과 Bots의 「계정」 탭에서 정합니다.", 2, 403);
  return open(command, action);
}

/** 봇이 자기 차례 안에서 하는 일. 그 봇의 차례가 지금 돌고 있어야 한다. */
function turn<T>(command: Command, action: (connectors: Connectors, bot: NativeBot, runId: string) => T | Promise<T>): Promise<T> {
  const id = botIdOf();
  if (!id) throw new RelayError("FORBIDDEN", "relay connector gmail·drive는 Relay 봇의 차례 안에서만 씁니다(RELAY_BOT_ID가 없습니다). 주인은 계정을 준 봇에게 채팅으로 시킵니다.", 2, 403);
  return open(command, (bots) => {
    const bot = bots.store.bot(id);
    if (!bot) throw new RelayError("NOT_FOUND", `이 차례의 봇을 찾을 수 없습니다: ${id}`, 3, 404);
    if (!bots.store.liveRuns().some((run) => run.botId === bot.id)) throw new RelayError("FORBIDDEN", "이 봇의 차례가 지금 돌고 있지 않습니다. 연결 계정은 Relay가 띄운 차례 안에서만 씁니다.", 2, 403);
    return action(bots.connectors, bot, process.env.RELAY_RUN_ID?.trim() || "run");
  });
}

function resolveBot(bots: NativeBots, query: string): NativeBot {
  const exact = bots.store.find(query);
  if (exact) return exact;
  const matches = bots.store.bots().filter((bot) => bot.name === query || (query.length >= 6 && bot.id.startsWith(query)));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) throw new RelayError("INVALID_ARGUMENT", `봇이 여럿과 겹칩니다. ID로 지정하세요: ${query}`, 2, 400, { matches: matches.map((bot) => bot.id) });
  throw new RelayError("NOT_FOUND", `봇을 찾을 수 없습니다: ${query}`, 3, 404);
}

/** 계정은 ID·이름·주소로 가리킨다. `gmail:업무`처럼 서비스를 앞에 붙여 좁힐 수 있다. */
function resolveAccount(connectors: Connectors, query: string): ConnectorAccount {
  const split = /^(gmail|google-drive):(.+)$/.exec(query);
  const wanted = (split?.[2] ?? query).trim().toLowerCase();
  const matches = connectors.accounts().filter((account) => (!split || account.service === split[1]) && (account.id === wanted || account.label.toLowerCase() === wanted || account.address.toLowerCase() === wanted));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) throw new RelayError("INVALID_ARGUMENT", `계정이 여럿과 겹칩니다. gmail:${query}처럼 서비스를 붙이거나 ID로 지정하세요.`, 2, 400, { matches: matches.map((account) => account.id) });
  throw new RelayError("NOT_FOUND", `연결 계정을 찾을 수 없습니다: ${query}`, 3, 404);
}

const actionsText = (service: ConnectorService, actions: readonly ConnectorAction[]) => actions.map((action) => connectorActionLabel(service, action)).join("·") || "없음";
const accountLine = (account: ConnectorAccount) => `${CONNECTOR_SERVICE_LABELS[account.service]} 「${account.label}」${account.label === account.address ? "" : ` ${account.address}`}`;

function textOf(o: { body?: string; bodyFile?: string }): string {
  if ((o.body === undefined) === (o.bodyFile === undefined)) invalid("--body <글>과 --body-file <파일> 가운데 하나를 주세요.");
  if (o.body !== undefined) return o.body;
  try { return readFileSync(path.resolve(o.bodyFile!), "utf8").replace(/^﻿/, ""); } catch { return invalid(`파일을 읽을 수 없습니다: ${o.bodyFile}`); }
}
const count = (value: string | undefined, fallback: number, max: number) => {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) invalid(`--max: 1부터 ${max}까지의 정수여야 합니다.`);
  return parsed;
};
const mailLine = (mail: MailSummary) => `- ${mail.id} · ${mail.date.slice(0, 16).replace("T", " ")} · ${mail.unread ? "[안 읽음] " : ""}${mail.from} — ${mail.subject || "(제목 없음)"}${mail.snippet ? `\n  ${mail.snippet}` : ""}`;

async function openBrowser(url: string) {
  try {
    const command = process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler", url] : process.platform === "darwin" ? ["open", url] : ["xdg-open", url];
    const child = Bun.spawn(command, { stdout: "ignore", stderr: "ignore", windowsHide: true });
    if (await child.exited !== 0) throw new Error();
  } catch { /* 주소는 이미 보였다 */ }
}

/** 이 명령이 잠깐 여는 루프백 주소로 동의 화면의 결과를 받는다. */
async function connect(connectors: Connectors, input: Parameters<Connectors["begin"]>[0], openIt: boolean, waitMs: number): Promise<ConnectorAccount> {
  let settle!: (value: ConnectorAccount) => void, fail!: (error: unknown) => void;
  const result = new Promise<ConnectorAccount>((resolve, reject) => { settle = resolve; fail = reject; });
  const page = (ok: boolean, text: string) => new Response(`<!doctype html><meta charset="utf-8"><title>Relay</title><body style="font:15px system-ui;padding:40px;text-align:center"><h3>${ok ? "계정을 연결했습니다" : "계정을 연결하지 못했습니다"}</h3><p>${text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)}</p></body>`,
    { status: ok ? 200 : 409, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Connection: "close", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" } });
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method !== "GET" || url.pathname !== "/callback") return new Response("Not found", { status: 404 });
      try {
        const code = url.searchParams.get("code") ?? undefined, error = url.searchParams.get("error") ?? undefined;
        const account = await connectors.finish(url.searchParams.get("state") ?? "", { ...(code ? { code } : {}), ...(error ? { error } : {}) });
        settle(account);
        return page(true, `${account.address} · 이 창을 닫아도 됩니다.`);
      } catch (error) { fail(error); return page(false, error instanceof Error ? error.message : "알 수 없는 오류입니다."); }
    },
  });
  const timer = setTimeout(() => fail(new RelayError("CONFLICT", "시간 안에 동의하지 않아 연결을 그만두었습니다. 다시 시작해 주세요.", 4, 409)), waitMs);
  try {
    const started = connectors.begin(input, `http://127.0.0.1:${server.port}/callback`);
    process.stderr.write(`브라우저에서 계정에 로그인하고 동의해 주세요:\n${started.url}\n`);
    if (openIt) await openBrowser(started.url);
    return await result;
  } finally {
    clearTimeout(timer);
    // 결과 쪽이 브라우저에 다 간 뒤에 닫는다. 붙들고 있는 연결이 있어도 오래 기다리지 않는다.
    await Promise.race([server.stop(), Bun.sleep(1_500)]);
    await server.stop(true);
  }
}

export function connectorCommands(program: Command, tools: Tools) {
  const connector = program.command("connector").description("외부 서비스 계정(Gmail·Google Drive): 주인은 계정을 연결해 봇마다 허용 행동을 주고, 봇은 자기 차례 안에서 받은 계정을 쓴다");

  connector.command("list").description("연결 계정과 봇마다 준 허용 행동 (봇의 차례 안에서는 그 봇이 쓸 수 있는 계정만)").action(async (_o, c: Command) => {
    const mine = botIdOf();
    if (mine) {
      const data = await open(c, (bots) => ({ schemaVersion: 1 as const, accounts: bots.connectors.grantedTo(mine).map(({ account, actions }) => ({ ...account, actions })) }));
      print(c, tools, data, data.accounts.length ? ["이 봇이 쓸 수 있는 계정", ...data.accounts.map((account) => `- ${accountLine(account)} — ${account.state === "expired" ? "동의가 끊김(주인이 다시 연결해야 합니다)" : actionsText(account.service, account.actions)}`), "", "여럿이면 --account <이름|주소>로 고릅니다. 사용자가 밝히지 않았으면 물어봅니다."].join("\n")
        : "이 봇에 준 계정이 없습니다. 주인이 Bots의 「계정」 탭에서 줍니다.");
      return;
    }
    const data = await open(c, (bots) => ({ ...bots.connectors.view(), names: Object.fromEntries(bots.store.bots().map((bot) => [bot.id, bot.name])) }));
    const given = (account: ConnectorAccount) => Object.entries(data.grants).flatMap(([bot, grants]) => grants.filter((grant) => grant.accountId === account.id).map((grant) => `${data.names[bot] ?? bot}(${actionsText(account.service, grant.actions)})`));
    print(c, tools, data, [
      `Google OAuth 클라이언트: ${data.apps.google.configured ? `등록됨 ${data.apps.google.hint}` : "없음 (relay connector app google --client-id <ID> --client-secret-file <파일>)"}`,
      ...(data.accounts.length ? data.accounts.map((account) => `- ${account.id} · ${accountLine(account)} · ${account.state === "expired" ? "동의가 끊김" : `할 수 있는 일 ${actionsText(account.service, account.actions)}`}\n  준 봇: ${given(account).join(", ") || "없음"}`) : ["연결한 계정이 없습니다. relay connector add gmail"]),
    ].join("\n"));
  });

  connector.command("app <provider>").description("OAuth 클라이언트를 등록한다 (provider: google. Google Cloud의 「데스크톱 앱」 클라이언트)")
    .option("--client-id <id>", "클라이언트 ID").option("--client-secret-file <file>", "클라이언트 보안 비밀을 적은 파일 (명령 줄에 적지 않는다)").option("--clear", "등록한 클라이언트를 지운다")
    .action(async (given: string, o: { clientId?: string; clientSecretFile?: string; clear?: boolean }, c: Command) => {
      const provider = parseConnectorProvider(given);
      const data = await owner(c, (bots) => {
        if (o.clear) { if (o.clientId || o.clientSecretFile) invalid("--clear는 다른 옵션과 함께 쓰지 않습니다."); bots.connectors.clearApp(provider); return bots.connectors.view(); }
        if (!o.clientId || !o.clientSecretFile) invalid("--client-id <ID>와 --client-secret-file <파일>이 필요합니다.");
        let secret: string;
        try { secret = readFileSync(path.resolve(o.clientSecretFile!), "utf8").replace(/^﻿/, "").trim(); } catch { return invalid(`파일을 읽을 수 없습니다: ${o.clientSecretFile}`); }
        bots.connectors.setApp(parseConnectorApp({ provider, clientId: o.clientId, clientSecret: secret }));
        return bots.connectors.view();
      });
      print(c, tools, data, data.apps[provider].configured ? `Google OAuth 클라이언트를 등록했습니다 (${data.apps[provider].hint}). 계정 연결: relay connector add gmail` : "Google OAuth 클라이언트를 지웠습니다.");
    });

  connector.command("add <service>").description(`계정을 연결한다 (service: ${CONNECTOR_SERVICES.join(" | ")}). 브라우저에서 로그인하고 동의하면 끝난다`)
    .option("--label <label>", "계정에 붙일 이름 (예: 업무). 비우면 주소").option("--account <account>", "있는 계정의 동의를 다시 받는다").option("--no-open", "브라우저를 열지 않고 주소만 보인다").option("--timeout <seconds>", "기다릴 시간 (기본 300초)")
    .action(async (given: string, o: { label?: string; account?: string; open: boolean; timeout?: string }, c: Command) => {
      const service = parseConnectorService(given), label = parseConnectorLabel(o.label);
      const seconds = o.timeout === undefined ? 300 : Number(o.timeout);
      if (!Number.isFinite(seconds) || seconds < 10 || seconds > 1800) invalid("--timeout: 10부터 1800까지입니다.");
      const data = await owner(c, async (bots) => {
        const again = o.account ? resolveAccount(bots.connectors, o.account) : undefined;
        const account = await connect(bots.connectors, { service, ...(label ? { label } : {}), ...(again ? { account: again.id } : {}) }, o.open, seconds * 1_000);
        refreshConnectorGuides(bots, Object.entries(bots.connectors.view().grants).filter(([, grants]) => grants.some((grant) => grant.accountId === account.id)).map(([bot]) => bot));
        return { schemaVersion: 1 as const, account };
      });
      print(c, tools, data, `${accountLine(data.account)}을(를) 연결했습니다 · ${data.account.id}\n할 수 있는 일: ${actionsText(service, data.account.actions)}\n봇에 주기: relay connector grant <봇> "${data.account.label}" --actions ${data.account.actions.join(",")}`);
    });

  connector.command("rename <account> <label>").description("계정에 붙인 이름을 바꾼다").action(async (query: string, given: string, _o, c: Command) => {
    const label = parseConnectorLabel(given, true)!;
    const data = await owner(c, (bots) => {
      const account = bots.connectors.rename(resolveAccount(bots.connectors, query).id, label);
      refreshConnectorGuides(bots, Object.entries(bots.connectors.view().grants).filter(([, grants]) => grants.some((grant) => grant.accountId === account.id)).map(([bot]) => bot));
      return { schemaVersion: 1 as const, account };
    });
    print(c, tools, data, `이름을 바꿨습니다: ${accountLine(data.account)}`);
  });

  connector.command("rm <account>").description("계정을 지운다 (봇에 준 것도 함께 걷고, Google에 준 동의를 거둔다)").action(async (query: string, _o, c: Command) => {
    const data = await owner(c, async (bots) => {
      const result = await bots.connectors.remove(resolveAccount(bots.connectors, query).id);
      refreshConnectorGuides(bots, result.bots);
      return { schemaVersion: 1 as const, ...result };
    });
    print(c, tools, data, `${accountLine(data.removed)}을(를) 지웠습니다${data.bots.length ? ` · 봇 ${data.bots.length}개에서 걷음` : ""}`);
  });

  connector.command("grant <bot> <account>").description("봇에 계정을 주고 그 계정에서 허용할 행동을 정한다 (다시 주면 행동을 바꾼다)")
    .requiredOption("--actions <actions>", "허용할 행동을 쉼표로: Gmail은 read,draft,send · Google Drive는 read,write")
    .action(async (botQuery: string, accountQuery: string, o: { actions: string }, c: Command) => {
      const data = await owner(c, (bots) => {
        const bot = resolveBot(bots, botQuery), account = resolveAccount(bots.connectors, accountQuery);
        const actions = o.actions.split(",").map((item) => item.trim()).filter(Boolean);
        if (!actions.length) invalid(`--actions: ${CONNECTOR_ACTIONS[account.service].join(",")} 가운데에서 고릅니다. 모두 거두려면 relay connector revoke를 씁니다.`);
        const grants = bots.connectors.setGrants(bot.id, [...bots.connectors.grantsOf(bot.id).filter((grant) => grant.accountId !== account.id), { accountId: account.id, actions }]);
        refreshConnectorGuides(bots, [bot.id]);
        return { schemaVersion: 1 as const, bot: { id: bot.id, name: bot.name }, account, grants };
      });
      print(c, tools, data, `${data.bot.name}에 ${accountLine(data.account)}을(를) 주었습니다 · 허용: ${actionsText(data.account.service, data.grants.find((grant) => grant.accountId === data.account.id)?.actions ?? [])}\n다음 차례부터 쓰입니다.`);
    });

  connector.command("revoke <bot> <account>").description("봇에 준 계정을 거둔다").action(async (botQuery: string, accountQuery: string, _o, c: Command) => {
    const data = await owner(c, (bots) => {
      const bot = resolveBot(bots, botQuery), account = resolveAccount(bots.connectors, accountQuery);
      const grants = bots.connectors.setGrants(bot.id, bots.connectors.grantsOf(bot.id).filter((grant) => grant.accountId !== account.id));
      refreshConnectorGuides(bots, [bot.id]);
      return { schemaVersion: 1 as const, bot: { id: bot.id, name: bot.name }, account, grants };
    });
    print(c, tools, data, `${data.bot.name}에서 ${accountLine(data.account)}을(를) 거두었습니다.`);
  });

  // ── 봇이 자기 차례 안에서 쓰는 명령 ─────────────────────────────────────

  const account = (command: Command) => command.option("--account <account>", "쓸 계정의 이름이나 주소 (같은 서비스의 계정이 여럿이면 꼭 준다. 사용자가 밝히지 않았으면 물어본다)");
  const gmail = connector.command("gmail").description("봇의 차례 안에서: 받은 Gmail 계정으로 메일을 찾고 읽고, 초안을 만들고, 보낸다");

  account(gmail.command("search <query>").description("메일 찾기 (Gmail 검색 식: from:… subject:… newer_than:7d is:unread)")).option("--max <count>", "가져올 수 (기본 10, 50까지)")
    .action(async (query: string, o: { account?: string; max?: string }, c: Command) => {
      const data = await turn(c, (connectors, bot) => gmailSearch(connectors, connectors.pick(bot.id, "gmail", "read", o.account), { query, max: count(o.max, 10, 50) }));
      print(c, tools, data, [`${data.account.label} · 메일 ${data.messages.length}건`, ...data.messages.map(mailLine), ...(data.messages.length ? ["", "읽기: relay connector gmail read <메일 ID>"] : [])].join("\n"));
    });

  account(gmail.command("read <id>").description("메일 하나 읽기")).action(async (id: string, o: { account?: string }, c: Command) => {
    const data = await turn(c, (connectors, bot) => gmailRead(connectors, connectors.pick(bot.id, "gmail", "read", o.account), id));
    const { message } = data;
    print(c, tools, data, [
      `${data.account.label} · 메일 ${message.id} (대화 ${message.threadId})`, `보낸 사람: ${message.from}`, `받는 사람: ${message.to}`, ...(message.cc ? [`참조: ${message.cc}`] : []), `날짜: ${message.date}`, `제목: ${message.subject || "(제목 없음)"}`,
      ...(message.attachments.length ? [`첨부: ${message.attachments.map((item) => `${item.name}(${item.size.toLocaleString("en-US")}바이트)`).join(", ")}`] : []), "", message.body || "(본문 없음)", ...(message.truncated ? ["", "… 본문이 길어 잘랐습니다."] : []),
    ].join("\n"));
  });

  type MailFlags = { account?: string; to?: string[]; cc?: string[]; bcc?: string[]; subject?: string; body?: string; bodyFile?: string; attach?: string[]; replyTo?: string };
  const mailOptions = (command: Command) => account(command)
    .option("--to <address...>", "받는 사람 (여럿이면 띄어 쓰거나 쉼표로)").option("--cc <address...>", "참조").option("--bcc <address...>", "숨은 참조")
    .option("--subject <subject>", "제목 (답장이면 비워도 된다)").option("--body <text>", "본문").option("--body-file <file>", "본문을 적은 파일 (긴 글과 따옴표가 섞인 글)")
    .option("--attach <file...>", "첨부할 파일").option("--reply-to <id>", "답장할 메일의 ID (같은 대화에 잇는다. 받는 사람을 비우면 보낸 사람에게)");
  const mailOf = (o: MailFlags) => parseMail({ to: o.to ?? [], cc: o.cc ?? [], bcc: o.bcc ?? [], subject: o.subject ?? "", body: textOf(o), attach: o.attach ?? [], ...(o.replyTo ? { replyTo: o.replyTo } : {}) });

  mailOptions(gmail.command("draft").description("임시보관함에 초안을 만든다 (보내지 않는다)")).action(async (o: MailFlags, c: Command) => {
    const mail = mailOf(o);
    const data = await turn(c, (connectors, bot) => gmailDraft(connectors, connectors.pick(bot.id, "gmail", "draft", o.account), mail));
    print(c, tools, data, `${data.account.label}(${data.account.address})의 임시보관함에 초안을 만들었습니다 · 초안 ${data.draft.id}\n받는 사람: ${data.draft.to.join(", ")}\n보내려면(발송을 허용한 계정에서): relay connector gmail send --draft ${data.draft.id}`);
  });

  mailOptions(gmail.command("send").description("메일을 보낸다 (계정이 여럿이면 발신 계정을 --account로 밝힌다)"))
    .option("--draft <id>", "이미 만든 초안을 보낸다 (받는 사람·본문 옵션과 함께 쓰지 않는다)").option("--request <id>", "요청의 이름. 같은 이름으로 다시 부르면 다시 보내지 않고 앞선 결과를 돌려준다")
    .option("--resend", "앞선 발송을 확인하지 못했을 때, 사용자가 안 갔다고 확인한 뒤 다시 보낸다")
    .action(async (o: MailFlags & { draft?: string; request?: string; resend?: boolean }, c: Command) => {
      if (o.draft && (o.to || o.cc || o.bcc || o.subject || o.body !== undefined || o.bodyFile || o.attach || o.replyTo)) invalid("--draft는 받는 사람·제목·본문·첨부 옵션과 함께 쓰지 않습니다.");
      const mail = o.draft ? undefined : mailOf(o);
      const data = await turn(c, (connectors, bot, runId) => {
        const picked = connectors.pick(bot.id, "gmail", "send", o.account);
        const key = sendKey({ botId: bot.id, runId, accountId: picked.id, ...(o.request ? { request: o.request } : {}), ...(mail ? { mail } : {}), ...(o.draft ? { draftId: o.draft } : {}) });
        return gmailSend(connectors, picked, { key, botId: bot.id, ...(mail ? { mail } : {}), ...(o.draft ? { draftId: o.draft } : {}), ...(o.resend ? { resend: true } : {}) });
      });
      print(c, tools, data, `${"replayed" in data ? "이미 보낸 메일입니다(다시 보내지 않았습니다)" : "메일을 보냈습니다"} · 발신 ${data.account.label}(${data.account.address})\n받는 사람: ${data.sent.to.join(", ") || "(초안에 적힌 대로)"}\n제목: ${data.sent.subject || "(제목 없음)"}${data.sent.id ? `\n메일 ID: ${data.sent.id}` : ""}`);
    });

  const drive = connector.command("drive").description("봇의 차례 안에서: 받은 Google Drive 계정에서 파일을 찾고 읽고, 올린다");
  const size = (bytes: number | null) => (bytes === null ? "" : ` · ${bytes.toLocaleString("en-US")}바이트`);

  account(drive.command("search [text]").description("파일 찾기 (이름과 내용에서 찾는다. 비우면 최근에 고친 파일)")).option("--q <query>", "Drive 검색 식 그대로 (예: \"'<폴더 ID>' in parents\")").option("--max <count>", "가져올 수 (기본 15, 50까지)")
    .action(async (text: string | undefined, o: { account?: string; q?: string; max?: string }, c: Command) => {
      if (text && o.q) invalid("찾을 낱말과 --q 가운데 하나만 주세요.");
      const data = await turn(c, (connectors, bot) => driveSearch(connectors, connectors.pick(bot.id, "google-drive", "read", o.account), { ...(text ? { text } : {}), ...(o.q ? { q: o.q } : {}), max: count(o.max, 15, 50) }));
      print(c, tools, data, [`${data.account.label} · 파일 ${data.files.length}개`, ...data.files.map((file) => `- ${file.id} · ${file.name} · ${file.type}${size(file.size)}${file.modified ? ` · ${file.modified.slice(0, 16).replace("T", " ")}` : ""}`), ...(data.files.length ? ["", "읽기: relay connector drive read <파일 ID> [--out <저장할 경로>]"] : [])].join("\n"));
    });

  account(drive.command("read <id>").description("파일 읽기 (Google 문서·시트·슬라이드는 글로 바꿔 읽는다)")).option("--out <path>", "내용을 이 자리에 저장한다 (글이 아닌 파일은 꼭 준다)")
    .action(async (id: string, o: { account?: string; out?: string }, c: Command) => {
      const data = await turn(c, (connectors, bot) => driveRead(connectors, connectors.pick(bot.id, "google-drive", "read", o.account), { id, ...(o.out ? { out: o.out } : {}) }));
      print(c, tools, data, "saved" in data && data.saved ? `${data.file.name}을(를) 저장했습니다: ${data.saved.path} (${data.saved.bytes.toLocaleString("en-US")}바이트)`
        : [`${data.account.label} · ${data.file.name} (${data.file.type})`, "", data.text || "(빈 파일)", ...("truncated" in data ? ["", "… 길어서 잘랐습니다. --out으로 내려받으면 전부 볼 수 있습니다."] : [])].join("\n"));
    });

  account(drive.command("upload <file>").description("새 파일을 올린다")).option("--name <name>", "Drive에서의 이름 (비우면 파일 이름)").option("--folder <id>", "넣을 폴더의 ID")
    .action(async (file: string, o: { account?: string; name?: string; folder?: string }, c: Command) => {
      const data = await turn(c, (connectors, bot) => driveUpload(connectors, connectors.pick(bot.id, "google-drive", "write", o.account), { file, ...(o.name ? { name: o.name } : {}), ...(o.folder ? { folder: o.folder } : {}) }));
      print(c, tools, data, `${data.account.label}의 Drive에 올렸습니다: ${data.file.name} · ${data.file.id}${data.file.link ? `\n${data.file.link}` : ""}`);
    });

  account(drive.command("update <id> <file>").description("Relay가 올린 파일의 내용을 바꾼다")).action(async (id: string, file: string, o: { account?: string }, c: Command) => {
    const data = await turn(c, (connectors, bot) => driveUpdate(connectors, connectors.pick(bot.id, "google-drive", "write", o.account), { id, file }));
    print(c, tools, data, `${data.account.label}의 Drive 파일을 바꿨습니다: ${data.file.name} · ${data.file.id}`);
  });
}
