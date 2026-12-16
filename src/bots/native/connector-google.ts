import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { connectorFailed, connectorUncertain, type ConnectorAccount } from "@relay/core";
import { invalid, RelayError } from "../../errors";
import { writeJson } from "../../storage/profile";
import type { Connectors } from "./connectors";

/*
 * Gmail과 Google Drive를 부르는 일. 어느 계정으로 할지와 그 일을 해도 되는지는 부르는 쪽(connector-cli)이 Connectors.pick으로 정한다.
 * 여기서는 정해진 계정으로 요청을 만들고 결과를 봇이 읽기 좋은 꼴로 줄인다.
 */

const MAX_BODY = 100_000;
const MAX_ATTACH = 20 * 1024 * 1024;
const MAX_UPLOAD = 25 * 1024 * 1024;
const ADDRESS = /^[^\s@<>,;:"'()\[\]\\]+@[^\s@<>,;:"'()\[\]\\]+\.[^\s@<>,;:"'()\[\]\\]+$/;

const json = async <T>(response: Response): Promise<T> => {
  try { return await response.json() as T; } catch { throw connectorFailed("Google의 응답을 읽지 못했습니다."); }
};
const who = (account: ConnectorAccount) => ({ id: account.id, label: account.label, address: account.address });

// ── Gmail ───────────────────────────────────────────────────────────────

type Header = { name: string; value: string };
type Part = { mimeType?: string; filename?: string; headers?: Header[]; body?: { data?: string; size?: number; attachmentId?: string }; parts?: Part[] };
type Message = { id: string; threadId: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload?: Part };
const headerOf = (part: Part | undefined, name: string) => part?.headers?.find((header) => header.name.toLowerCase() === name.toLowerCase())?.value ?? "";
const decode = (data?: string) => (data ? Buffer.from(data, "base64url").toString("utf8") : "");
const stripHtml = (html: string) => html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, "").replace(/<br\s*\/?>(\r?\n)?/gi, "\n").replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n").replace(/<[^>]+>/g, "")
  .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

export type MailSummary = { id: string; threadId: string; from: string; to: string; subject: string; date: string; snippet: string; unread: boolean };
const summaryOf = (message: Message): MailSummary => ({
  id: message.id, threadId: message.threadId, from: headerOf(message.payload, "From"), to: headerOf(message.payload, "To"), subject: headerOf(message.payload, "Subject"),
  date: message.internalDate ? new Date(Number(message.internalDate)).toISOString() : headerOf(message.payload, "Date"), snippet: message.snippet ?? "", unread: Boolean(message.labelIds?.includes("UNREAD")),
});

/** 메일 찾기. query는 Gmail의 검색 식 그대로다(`from:… newer_than:7d`). */
export async function gmailSearch(connectors: Connectors, account: ConnectorAccount, input: { query: string; max: number }) {
  const base = `${connectors.endpoints.gmail}/users/me/messages`;
  const list = await json<{ messages?: { id: string }[]; resultSizeEstimate?: number }>(await connectors.call(account.id, `${base}?${new URLSearchParams({ q: input.query, maxResults: String(input.max) })}`));
  const messages: MailSummary[] = [];
  for (const item of list.messages ?? []) {
    const url = `${base}/${encodeURIComponent(item.id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`;
    messages.push(summaryOf(await json<Message>(await connectors.call(account.id, url))));
  }
  return { schemaVersion: 1 as const, account: who(account), query: input.query, messages };
}

/** 메일 하나 읽기: 머리와 본문(글), 첨부의 이름. */
export async function gmailRead(connectors: Connectors, account: ConnectorAccount, id: string) {
  const message = await json<Message>(await connectors.call(account.id, `${connectors.endpoints.gmail}/users/me/messages/${encodeURIComponent(id)}?format=full`));
  const plain: string[] = [], html: string[] = [], attachments: { name: string; type: string; size: number }[] = [];
  const walk = (part?: Part) => {
    if (!part) return;
    if (part.filename) attachments.push({ name: part.filename, type: part.mimeType ?? "application/octet-stream", size: part.body?.size ?? 0 });
    else if (part.mimeType === "text/plain") plain.push(decode(part.body?.data));
    else if (part.mimeType === "text/html") html.push(decode(part.body?.data));
    for (const child of part.parts ?? []) walk(child);
  };
  walk(message.payload);
  const whole = (plain.join("\n").trim() || stripHtml(html.join("\n"))).replace(/\r\n?/g, "\n");
  return {
    schemaVersion: 1 as const, account: who(account), message: { ...summaryOf(message), cc: headerOf(message.payload, "Cc"), body: whole.slice(0, MAX_BODY), ...(whole.length > MAX_BODY ? { truncated: true } : {}), attachments },
  };
}

export type MailInput = { to: string[]; cc: string[]; bcc: string[]; subject: string; body: string; attach: string[]; replyTo?: string };

const addresses = (values: readonly string[], field: string) => {
  const list = values.flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean);
  for (const item of list) if (!ADDRESS.test(item)) invalid(`${field}: 메일 주소가 아닙니다: ${item}`);
  return [...new Set(list)];
};
/** 받는 사람·제목·본문을 다듬고 첨부를 읽는다. 머리에 줄바꿈이 끼어들지 못하게 한다. */
export function parseMail(input: MailInput) {
  const to = addresses(input.to, "to"), cc = addresses(input.cc, "cc"), bcc = addresses(input.bcc, "bcc");
  if (!to.length && !input.replyTo) invalid("to: 받는 사람이 필요합니다.");
  const subject = input.subject.replace(/[\r\n]+/g, " ").trim();
  if (!subject && !input.replyTo) invalid("subject: 제목이 필요합니다.");
  if (subject.length > 500) invalid("subject: 500자까지 쓸 수 있습니다.");
  const body = input.body.replace(/\r\n?/g, "\n");
  if (!body.trim()) invalid("body: 본문이 필요합니다(--body 또는 --body-file).");
  let total = 0;
  const files = input.attach.map((given) => {
    const file = path.resolve(given);
    let size: number;
    try { const stat = statSync(file); if (!stat.isFile()) throw new Error("not a file"); size = stat.size; } catch { return invalid(`attach: 파일을 읽을 수 없습니다: ${given}`); }
    total += size;
    if (total > MAX_ATTACH) invalid(`attach: 첨부는 모두 합쳐 ${MAX_ATTACH / 1024 / 1024}MB까지입니다.`);
    return { file, name: path.basename(file), size };
  });
  return { to, cc, bcc, subject, body, files, ...(input.replyTo ? { replyTo: input.replyTo } : {}) };
}
type Mail = ReturnType<typeof parseMail>;

const word = (value: string) => (/^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`);
const wrap = (base64: string) => base64.replace(/.{1,76}/g, "$&\r\n").trimEnd();
const TYPES: Record<string, string> = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".json": "application/json", ".zip": "application/zip", ".html": "text/html", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
const typeOf = (name: string) => TYPES[path.extname(name).toLowerCase()] ?? "application/octet-stream";

/** RFC 5322 메시지를 만든다. From은 적지 않는다(Gmail이 그 계정의 주소로 채운다). */
function mime(mail: Mail, thread?: { messageId: string; references: string; subject: string }): string {
  const subject = mail.subject || (thread ? (/^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`) : "");
  const head = [
    ...(mail.to.length ? [`To: ${mail.to.join(", ")}`] : []), ...(mail.cc.length ? [`Cc: ${mail.cc.join(", ")}`] : []), ...(mail.bcc.length ? [`Bcc: ${mail.bcc.join(", ")}`] : []),
    `Subject: ${word(subject)}`, "MIME-Version: 1.0",
    ...(thread?.messageId ? [`In-Reply-To: ${thread.messageId}`, `References: ${[thread.references, thread.messageId].filter(Boolean).join(" ")}`] : []),
  ];
  const text = ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(Buffer.from(mail.body, "utf8").toString("base64"))].join("\r\n");
  if (!mail.files.length) return `${head.join("\r\n")}\r\n${text}\r\n`;
  const boundary = `relay_${randomBytes(12).toString("hex")}`;
  const parts = mail.files.map((item) => [
    `Content-Type: ${typeOf(item.name)}; name="${word(item.name.replace(/["\r\n]/g, "_"))}"`, "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename="${word(item.name.replace(/["\r\n]/g, "_"))}"`, "", wrap(readFileSync(item.file).toString("base64")),
  ].join("\r\n"));
  return [...head, `Content-Type: multipart/mixed; boundary="${boundary}"`, "", ...[text, ...parts].map((part) => `--${boundary}\r\n${part}`), `--${boundary}--`, ""].join("\r\n");
}

/** 답장이면 원래 메일의 대화와 머리를 읽어 잇는다. 받는 사람을 적지 않았으면 원래 보낸 사람에게 보낸다. */
async function threaded(connectors: Connectors, account: ConnectorAccount, mail: Mail): Promise<{ raw: string; threadId?: string; to: string[] }> {
  if (!mail.replyTo) return { raw: Buffer.from(mime(mail), "utf8").toString("base64url"), to: mail.to };
  const url = `${connectors.endpoints.gmail}/users/me/messages/${encodeURIComponent(mail.replyTo)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Reply-To`;
  const original = await json<Message>(await connectors.call(account.id, url));
  let to = mail.to;
  if (!to.length) {
    const from = headerOf(original.payload, "Reply-To") || headerOf(original.payload, "From");
    const address = /<([^<>]+)>/.exec(from)?.[1] ?? from.trim();
    if (!ADDRESS.test(address)) invalid("to: 원래 메일의 보낸 사람을 읽지 못했습니다. 받는 사람을 --to로 적어 주세요.");
    to = [address];
  }
  const thread = { messageId: headerOf(original.payload, "Message-ID"), references: headerOf(original.payload, "References"), subject: headerOf(original.payload, "Subject") };
  return { raw: Buffer.from(mime({ ...mail, to }, thread), "utf8").toString("base64url"), threadId: original.threadId, to };
}

type Draft = { id: string; message?: { id?: string; threadId?: string } };

/** 임시보관함에 초안을 만든다. 보내지 않는다. */
export async function gmailDraft(connectors: Connectors, account: ConnectorAccount, mail: Mail) {
  const built = await threaded(connectors, account, mail);
  const draft = await json<Draft>(await connectors.call(account.id, `${connectors.endpoints.gmail}/users/me/drafts`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: { raw: built.raw, ...(built.threadId ? { threadId: built.threadId } : {}) } }),
  }));
  return { schemaVersion: 1 as const, account: who(account), draft: { id: draft.id, to: built.to, subject: mail.subject, attachments: mail.files.map((item) => item.name) } };
}

/**
 * 보낸 일의 장부. 발송은 결과가 불확실할 수 있는 외부 작업이라, 같은 요청을 다시 받으면 먼저 처리됐는지 확인한다.
 * `sending`은 초안을 만들어 두고 보내라고 한 뒤 결과를 받지 못한 상태다: 초안이 남아 있으면 아직 안 보낸 것이고, 사라졌으면 보낸 것이다.
 */
type SendRecord = { state: "sending" | "done" | "unsure"; at: number; accountId: string; botId: string; to: string[]; subject: string; draftId?: string; id?: string; threadId?: string };
const ledgerFile = (connectors: Connectors, key: string) => path.join(connectors.root, "sends", `${key}.json`);
const readLedger = (connectors: Connectors, key: string): SendRecord | null => { try { return JSON.parse(readFileSync(ledgerFile(connectors, key), "utf8")) as SendRecord; } catch { return null; } };

/** 같은 봇이 같은 차례에 같은 계정으로 같은 메일을 다시 보내려 하면 같은 요청으로 본다. `--request`를 주면 그 값이 요청의 이름이다. */
export function sendKey(input: { botId: string; runId: string; accountId: string; request?: string; mail?: Mail; draftId?: string }): string {
  const hash = createHash("sha256");
  hash.update(`${input.botId}\n${input.accountId}\n`);
  if (input.request) hash.update(`request\n${input.request}`);
  else if (input.draftId) hash.update(`draft\n${input.draftId}`);
  else hash.update(`${input.runId}\n${JSON.stringify([input.mail!.to, input.mail!.cc, input.mail!.bcc, input.mail!.subject, input.mail!.body, input.mail!.replyTo ?? "", input.mail!.files.map((item) => [item.name, item.size])])}`);
  return hash.digest("hex").slice(0, 32);
}

const unsure = (error: unknown) => error instanceof RelayError && error.details?.unsure === true;

/**
 * 메일을 보낸다. 초안을 만들어 그 초안을 보내는 두 단계로 해, 결과를 받지 못했을 때 다시 부르면 보냈는지부터 확인한다.
 * draftId를 주면 이미 있는 초안(사용자가 확인한 것)을 보낸다.
 */
export async function gmailSend(connectors: Connectors, account: ConnectorAccount, input: { key: string; botId: string; mail?: Mail; draftId?: string; resend?: boolean }) {
  const gmail = `${connectors.endpoints.gmail}/users/me`, file = ledgerFile(connectors, input.key);
  const done = (record: SendRecord, replayed: boolean) => ({
    schemaVersion: 1 as const, account: who(account), sent: { id: record.id ?? null, threadId: record.threadId ?? null, to: record.to, subject: record.subject },
    ...(replayed ? { replayed: true, note: "이 요청은 이미 보냈습니다. 다시 보내지 않았습니다." } : {}),
  });
  let record = input.resend ? null : readLedger(connectors, input.key);
  if (record?.state === "done") return done(record, true);
  if (record?.state === "unsure") throw connectorUncertain("앞서 이 메일을 보냈는지 확인하지 못했습니다. 사용자에게 보낸편지함을 확인받은 뒤, 보내지 않았으면 --resend를 붙여 다시 불러 주세요.", { to: record.to, subject: record.subject });
  if (record?.state === "sending" && record.draftId) {
    // 앞선 부름이 결과를 받지 못했다. 초안이 사라졌으면 이미 보낸 것이다.
    try { await connectors.call(account.id, `${gmail}/drafts/${encodeURIComponent(record.draftId)}?format=minimal`); }
    catch (error) {
      if (error instanceof RelayError && error.code === "NOT_FOUND") { record = { ...record, state: "done" }; writeJson(file, record); return done(record, true); }
      throw connectorUncertain("앞서 이 메일을 보냈는지 확인하지 못했습니다(Google에 닿지 못했습니다). 잠시 뒤 같은 명령을 다시 부르면 먼저 보냈는지 확인합니다.", { to: record.to, subject: record.subject });
    }
  } else {
    let draftId = input.draftId, to: string[] = [], subject = "";
    if (draftId) {
      const draft = await json<Draft & { message?: { payload?: Part } }>(await connectors.call(account.id, `${gmail}/drafts/${encodeURIComponent(draftId)}?format=metadata`));
      to = headerOf(draft.message?.payload, "To").split(",").map((item) => item.trim()).filter(Boolean); subject = headerOf(draft.message?.payload, "Subject");
    } else {
      const built = await threaded(connectors, account, input.mail!);
      const draft = await json<Draft>(await connectors.call(account.id, `${gmail}/drafts`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: { raw: built.raw, ...(built.threadId ? { threadId: built.threadId } : {}) } }),
      }));
      draftId = draft.id; to = [...built.to, ...input.mail!.cc, ...input.mail!.bcc]; subject = input.mail!.subject;
    }
    record = { state: "sending", at: Date.now(), accountId: account.id, botId: input.botId, to, subject, draftId };
    writeJson(file, record);
  }
  try {
    const sent = await json<{ id?: string; threadId?: string }>(await connectors.call(account.id, `${gmail}/drafts/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: record.draftId }) }));
    record = { ...record, state: "done", at: Date.now(), ...(sent.id ? { id: sent.id } : {}), ...(sent.threadId ? { threadId: sent.threadId } : {}) };
    writeJson(file, record);
    return done(record, false);
  } catch (error) {
    if (unsure(error)) throw connectorUncertain("보내라고 했지만 결과를 받지 못했습니다. 같은 명령을 다시 부르면 먼저 보냈는지 확인하고, 안 보냈을 때만 보냅니다.", { to: record.to, subject: record.subject });
    // 분명히 거절됐다: 장부를 지워 고친 뒤 다시 보낼 수 있게 한다. Relay가 만든 초안은 남기지 않는다.
    rmSync(file, { force: true });
    if (!input.draftId) await connectors.call(account.id, `${gmail}/drafts/${encodeURIComponent(record.draftId!)}`, { method: "DELETE" }).catch(() => undefined);
    throw error;
  }
}

// ── Google Drive ────────────────────────────────────────────────────────

type DriveFile = { id: string; name: string; mimeType: string; modifiedTime?: string; size?: string; webViewLink?: string; owners?: { emailAddress?: string }[] };
const FILE_FIELDS = "id,name,mimeType,modifiedTime,size,webViewLink,owners(emailAddress)";
const fileOf = (file: DriveFile) => ({ id: file.id, name: file.name, type: file.mimeType, modified: file.modifiedTime ?? null, size: file.size ? Number(file.size) : null, link: file.webViewLink ?? null, owner: file.owners?.[0]?.emailAddress ?? null });
/** Google 문서는 글로 바꿔 읽는다. */
const EXPORTS: Record<string, { type: string; ext: string }> = {
  "application/vnd.google-apps.document": { type: "text/plain", ext: ".txt" },
  "application/vnd.google-apps.spreadsheet": { type: "text/csv", ext: ".csv" },
  "application/vnd.google-apps.presentation": { type: "text/plain", ext: ".txt" },
};
const textual = (type: string) => /^text\/|\/(json|xml|javascript|x-yaml|yaml|markdown)$|\+(json|xml)$/.test(type);
const quoted = (value: string) => value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

/** 파일 찾기. text는 이름과 내용에서 찾고, q를 주면 Drive의 검색 식 그대로 쓴다. */
export async function driveSearch(connectors: Connectors, account: ConnectorAccount, input: { text?: string; q?: string; max: number }) {
  const q = input.q ?? [input.text ? `(name contains '${quoted(input.text)}' or fullText contains '${quoted(input.text)}')` : null, "trashed = false"].filter(Boolean).join(" and ");
  const url = `${connectors.endpoints.drive}/files?${new URLSearchParams({ q, pageSize: String(input.max), fields: `files(${FILE_FIELDS})`, orderBy: input.q || !input.text ? "modifiedTime desc" : "", supportsAllDrives: "true", includeItemsFromAllDrives: "true" })}`;
  const found = await json<{ files?: DriveFile[] }>(await connectors.call(account.id, url.replace(/&orderBy=(?=&|$)/, "")));
  return { schemaVersion: 1 as const, account: who(account), query: q, files: (found.files ?? []).map(fileOf) };
}

/** 파일 읽기. 글이면 내용을 돌려주고, out을 주면 그 자리에 저장한다. 글이 아닌 파일은 out이 있어야 한다. */
export async function driveRead(connectors: Connectors, account: ConnectorAccount, input: { id: string; out?: string }) {
  const base = `${connectors.endpoints.drive}/files/${encodeURIComponent(input.id)}`;
  const meta = await json<DriveFile>(await connectors.call(account.id, `${base}?${new URLSearchParams({ fields: FILE_FIELDS, supportsAllDrives: "true" })}`));
  if (meta.mimeType === "application/vnd.google-apps.folder") invalid("폴더는 읽을 수 없습니다. 그 안의 파일은 `drive search --q \"'<폴더 ID>' in parents\"`로 찾습니다.");
  const exported = EXPORTS[meta.mimeType];
  if (!exported && meta.mimeType.startsWith("application/vnd.google-apps.")) invalid(`이 종류의 Google 파일은 읽을 수 없습니다: ${meta.mimeType}`);
  const type = exported?.type ?? meta.mimeType;
  if (!input.out && !textual(type)) invalid(`글이 아닌 파일입니다(${type}). --out <저장할 경로>를 주면 그 자리에 내려받습니다.`);
  const response = await connectors.call(account.id, exported ? `${base}/export?${new URLSearchParams({ mimeType: exported.type })}` : `${base}?${new URLSearchParams({ alt: "media", supportsAllDrives: "true" })}`, { raw: true });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (input.out) {
    const target = path.resolve(input.out);
    try { writeFileSync(target, bytes); } catch { invalid(`out: 그 자리에 쓸 수 없습니다: ${input.out}`); }
    return { schemaVersion: 1 as const, account: who(account), file: fileOf(meta), saved: { path: target, bytes: bytes.length, type } };
  }
  const text = bytes.toString("utf8").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  return { schemaVersion: 1 as const, account: who(account), file: fileOf(meta), text: text.slice(0, MAX_BODY * 2), ...(text.length > MAX_BODY * 2 ? { truncated: true } : {}) };
}

function local(given: string) {
  const file = path.resolve(given);
  let size: number;
  try { const stat = statSync(file); if (!stat.isFile()) throw new Error("not a file"); size = stat.size; } catch { return invalid(`파일을 읽을 수 없습니다: ${given}`); }
  if (size > MAX_UPLOAD) invalid(`${MAX_UPLOAD / 1024 / 1024}MB까지 올릴 수 있습니다.`);
  return { file, bytes: readFileSync(file) };
}

/** 새 파일을 올린다. */
export async function driveUpload(connectors: Connectors, account: ConnectorAccount, input: { file: string; name?: string; folder?: string }) {
  const source = local(input.file), name = (input.name ?? path.basename(source.file)).replace(/[\r\n]/g, " ").trim();
  if (!name) invalid("name: 파일 이름이 필요합니다.");
  const boundary = `relay_${randomBytes(12).toString("hex")}`, type = typeOf(name);
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, ...(input.folder ? { parents: [input.folder] } : {}) })}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`, "utf8"),
    source.bytes, Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"),
  ]);
  const created = await json<DriveFile>(await connectors.call(account.id, `${connectors.endpoints.upload}/files?${new URLSearchParams({ uploadType: "multipart", fields: FILE_FIELDS, supportsAllDrives: "true" })}`, {
    method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body,
  }));
  return { schemaVersion: 1 as const, account: who(account), file: fileOf(created) };
}

/** Relay가 올린 파일의 내용을 바꾼다. */
export async function driveUpdate(connectors: Connectors, account: ConnectorAccount, input: { id: string; file: string }) {
  const source = local(input.file);
  const updated = await json<DriveFile>(await connectors.call(account.id, `${connectors.endpoints.upload}/files/${encodeURIComponent(input.id)}?${new URLSearchParams({ uploadType: "media", fields: FILE_FIELDS, supportsAllDrives: "true" })}`, {
    method: "PATCH", headers: { "Content-Type": typeOf(source.file) }, body: source.bytes,
  }));
  return { schemaVersion: 1 as const, account: who(account), file: fileOf(updated) };
}
