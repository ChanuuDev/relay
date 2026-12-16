import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/*
 * 커넥터 시험용 가짜 Google: OAuth 동의·토큰, Gmail(찾기·읽기·초안·보내기), Drive(찾기·읽기·올리기)를 이 PC의 루프백에서 흉내 낸다.
 * Relay는 `RELAY_CONNECTOR_GOOGLE_BASE=<url>`로 이 서버를 가리킨다. 단위 시험(bun)과 화면 시험(Playwright)이 함께 쓴다.
 */

const SCOPE = "https://www.googleapis.com/auth/";
export const GMAIL_SCOPES = [`${SCOPE}gmail.readonly`, `${SCOPE}gmail.compose`];
export const DRIVE_SCOPES = [`${SCOPE}drive.readonly`, `${SCOPE}drive.file`];
export const FAKE_CLIENT = { id: "relay-test.apps.googleusercontent.com", secret: "relay-test-secret" };

export type FakeMail = { id: string; threadId: string; from: string; to: string; subject: string; body: string; date: number; unread?: boolean; messageId?: string };
export type FakeFile = { id: string; name: string; mimeType: string; content: string };
type Draft = { id: string; raw: string; threadId?: string };
export type SentMail = { from: string; raw: string; to: string; subject: string; body: string; threadId?: string };
type Grant = { email: string; scopes: string[] };

export type FakeGoogle = {
  url: string;
  /** 다음 동의 화면에서 로그인할 사람. scopes를 주면 그만큼만 동의한다. deny면 동의하지 않는다. */
  login: { email: string; scopes?: string[]; deny?: boolean };
  /** 보내기 요청을 어떻게 받을지: lost는 보내고도 답을 잃고, down은 보내지 못하고 서버 오류를 낸다. 한 번 쓰면 ok로 돌아간다. */
  sendMode: "ok" | "lost" | "down" | "reject";
  inbox: Map<string, FakeMail[]>;
  files: Map<string, FakeFile[]>;
  drafts: Map<string, Draft[]>;
  sent: SentMail[];
  /** 받은 API 요청(동의·토큰 제외): `POST /gmail/v1/users/me/drafts/send` 꼴. */
  calls: string[];
  /** 그 사람의 동의를 거둔다(갱신 토큰이 더 듣지 않는다). */
  revoke(email: string): void;
  close(): Promise<void>;
};

const header = (raw: string, name: string) => new RegExp(`^${name}:\\s*(.*)$`, "im").exec(raw.split(/\r?\n\r?\n/)[0] ?? "")?.[1]?.trim() ?? "";
const word = (value: string) => value.replace(/=\?UTF-8\?B\?([^?]+)\?=/gi, (_all, data: string) => Buffer.from(data, "base64").toString("utf8"));
/** 메시지의 글 본문(첫 text/plain 조각). */
function bodyOf(raw: string): string {
  const match = /Content-Type: text\/plain; charset=UTF-8\r?\nContent-Transfer-Encoding: base64\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/.exec(raw);
  return match ? Buffer.from(match[1]!.replace(/\s+/g, ""), "base64").toString("utf8") : "";
}

export async function startFakeGoogle(): Promise<FakeGoogle> {
  const codes = new Map<string, Grant & { challenge: string; redirect: string }>();
  const access = new Map<string, Grant>(), refresh = new Map<string, Grant>();
  const revoked = new Set<string>();
  let seq = 0;
  const next = (prefix: string) => `${prefix}${(++seq).toString(16).padStart(6, "0")}`;

  const read = (request: IncomingMessage) => new Promise<Buffer>((resolve) => { const chunks: Buffer[] = []; request.on("data", (chunk: Buffer) => chunks.push(chunk)); request.on("end", () => resolve(Buffer.concat(chunks))); });
  const send = (response: ServerResponse, status: number, body: unknown, type = "application/json") => {
    const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    response.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(data) }).end(data);
  };
  const fail = (response: ServerResponse, status: number, message: string) => send(response, status, { error: { code: status, message, status: "ERROR" } });

  const google: FakeGoogle = {
    url: "", login: { email: "work@example.test" }, sendMode: "ok", inbox: new Map(), files: new Map(), drafts: new Map(), sent: [], calls: [],
    revoke(email) { revoked.add(email); for (const [token, grant] of access) if (grant.email === email) access.delete(token); },
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
  const mails = (email: string) => { if (!google.inbox.has(email)) google.inbox.set(email, []); return google.inbox.get(email)!; };
  const drafts = (email: string) => { if (!google.drafts.has(email)) google.drafts.set(email, []); return google.drafts.get(email)!; };
  const files = (email: string) => { if (!google.files.has(email)) google.files.set(email, []); return google.files.get(email)!; };
  const mailView = (mail: FakeMail, full: boolean) => ({
    id: mail.id, threadId: mail.threadId, labelIds: mail.unread ? ["INBOX", "UNREAD"] : ["INBOX"], snippet: mail.body.slice(0, 60), internalDate: String(mail.date),
    payload: {
      mimeType: "text/plain",
      headers: [{ name: "From", value: mail.from }, { name: "To", value: mail.to }, { name: "Subject", value: mail.subject }, { name: "Date", value: new Date(mail.date).toUTCString() }, { name: "Message-ID", value: mail.messageId ?? `<${mail.id}@mail.example.test>` }],
      ...(full ? { body: { size: mail.body.length, data: Buffer.from(mail.body, "utf8").toString("base64url") } } : {}),
    },
  });
  const fileView = (file: FakeFile, owner: string) => ({ id: file.id, name: file.name, mimeType: file.mimeType, modifiedTime: "2026-12-01T09:00:00.000Z", size: String(Buffer.byteLength(file.content)), webViewLink: `https://drive.example.test/file/${file.id}`, owners: [{ emailAddress: owner }] });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", google.url), route = url.pathname, method = request.method ?? "GET";
    try {
      // ── 동의와 토큰 ──
      if (route === "/o/oauth2/v2/auth") {
        const redirect = new URL(url.searchParams.get("redirect_uri") ?? "");
        redirect.searchParams.set("state", url.searchParams.get("state") ?? "");
        if (url.searchParams.get("client_id") !== FAKE_CLIENT.id) return send(response, 400, "invalid_client", "text/plain");
        if (google.login.deny) redirect.searchParams.set("error", "access_denied");
        else {
          const code = next("code_");
          const asked = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
          codes.set(code, { email: google.login.email, scopes: google.login.scopes ?? asked, challenge: url.searchParams.get("code_challenge") ?? "", redirect: url.searchParams.get("redirect_uri") ?? "" });
          redirect.searchParams.set("code", code);
        }
        response.writeHead(302, { Location: redirect.toString() }).end();
        return;
      }
      if (route === "/token" && method === "POST") {
        const form = new URLSearchParams((await read(request)).toString("utf8"));
        if (form.get("client_id") !== FAKE_CLIENT.id || form.get("client_secret") !== FAKE_CLIENT.secret) return send(response, 401, { error: "invalid_client" });
        let grant: Grant | undefined, renewed: string | undefined;
        if (form.get("grant_type") === "authorization_code") {
          const code = codes.get(form.get("code") ?? "");
          codes.delete(form.get("code") ?? "");
          const proof = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
          if (!code || code.redirect !== form.get("redirect_uri") || code.challenge !== proof) return send(response, 400, { error: "invalid_grant" });
          grant = { email: code.email, scopes: code.scopes }; renewed = `refresh_${randomBytes(8).toString("hex")}`;
          revoked.delete(code.email);
          refresh.set(renewed, grant);
        } else {
          grant = refresh.get(form.get("refresh_token") ?? "");
          if (!grant || revoked.has(grant.email)) return send(response, 400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
        }
        const token = `access_${randomBytes(8).toString("hex")}`;
        access.set(token, grant);
        return send(response, 200, { access_token: token, expires_in: 3600, token_type: "Bearer", scope: grant.scopes.join(" "), ...(renewed ? { refresh_token: renewed } : {}) });
      }
      if (route === "/revoke" && method === "POST") {
        const token = new URLSearchParams((await read(request)).toString("utf8")).get("token") ?? "";
        const grant = refresh.get(token);
        if (grant) { refresh.delete(token); google.calls.push(`REVOKE ${grant.email}`); }
        return send(response, 200, {});
      }

      // ── API: 접근 토큰이 있어야 한다 ──
      const grant = access.get((request.headers.authorization ?? "").replace(/^Bearer /, ""));
      if (!grant) return fail(response, 401, "Invalid Credentials");
      const me = grant.email, can = (...names: string[]) => names.some((name) => grant.scopes.includes(`${SCOPE}${name}`));
      google.calls.push(`${method} ${route}`);

      if (route === "/gmail/v1/users/me/profile") return can("gmail.readonly", "gmail.compose") ? send(response, 200, { emailAddress: me, messagesTotal: mails(me).length }) : fail(response, 403, "Insufficient Permission");
      if (route === "/gmail/v1/users/me/messages" && method === "GET") {
        if (!can("gmail.readonly")) return fail(response, 403, "Insufficient Permission");
        const words = (url.searchParams.get("q") ?? "").split(/\s+/).filter((item) => item && !item.includes(":"));
        const found = mails(me).filter((mail) => words.every((item) => `${mail.subject} ${mail.from} ${mail.body}`.includes(item))).slice(0, Number(url.searchParams.get("maxResults") ?? "10"));
        return send(response, 200, { messages: found.map((mail) => ({ id: mail.id, threadId: mail.threadId })), resultSizeEstimate: found.length });
      }
      const message = /^\/gmail\/v1\/users\/me\/messages\/([^/]+)$/.exec(route);
      if (message && method === "GET") {
        if (!can("gmail.readonly")) return fail(response, 403, "Insufficient Permission");
        const mail = mails(me).find((item) => item.id === decodeURIComponent(message[1]!));
        return mail ? send(response, 200, mailView(mail, url.searchParams.get("format") === "full")) : fail(response, 404, "Requested entity was not found.");
      }
      if (route === "/gmail/v1/users/me/drafts" && method === "POST") {
        if (!can("gmail.compose")) return fail(response, 403, "Insufficient Permission");
        const given = JSON.parse((await read(request)).toString("utf8")) as { message: { raw: string; threadId?: string } };
        const draft: Draft = { id: next("draft_"), raw: Buffer.from(given.message.raw, "base64url").toString("utf8"), ...(given.message.threadId ? { threadId: given.message.threadId } : {}) };
        drafts(me).push(draft);
        return send(response, 200, { id: draft.id, message: { id: next("msg_"), threadId: draft.threadId ?? next("thread_") } });
      }
      if (route === "/gmail/v1/users/me/drafts/send" && method === "POST") {
        if (!can("gmail.compose")) return fail(response, 403, "Insufficient Permission");
        const mode = google.sendMode; google.sendMode = "ok";
        if (mode === "down") return fail(response, 503, "Backend Error");
        if (mode === "reject") return fail(response, 400, "Invalid To header");
        const { id } = JSON.parse((await read(request)).toString("utf8")) as { id: string };
        const index = drafts(me).findIndex((draft) => draft.id === id);
        if (index < 0) return fail(response, 404, "Requested entity was not found.");
        const [draft] = drafts(me).splice(index, 1);
        google.sent.push({ from: me, raw: draft!.raw, to: header(draft!.raw, "To"), subject: word(header(draft!.raw, "Subject")), body: bodyOf(draft!.raw), ...(draft!.threadId ? { threadId: draft!.threadId } : {}) });
        if (mode === "lost") return fail(response, 500, "Backend Error");
        return send(response, 200, { id: next("msg_"), threadId: draft!.threadId ?? next("thread_"), labelIds: ["SENT"] });
      }
      const draft = /^\/gmail\/v1\/users\/me\/drafts\/([^/]+)$/.exec(route);
      if (draft) {
        const index = drafts(me).findIndex((item) => item.id === decodeURIComponent(draft[1]!));
        if (index < 0) return fail(response, 404, "Requested entity was not found.");
        if (method === "DELETE") { drafts(me).splice(index, 1); return send(response, 204, ""); }
        const found = drafts(me)[index]!;
        return send(response, 200, { id: found.id, message: { id: `msg_of_${found.id}`, payload: { headers: [{ name: "To", value: header(found.raw, "To") }, { name: "Subject", value: word(header(found.raw, "Subject")) }] } } });
      }

      if (route === "/drive/v3/about") return can("drive.readonly", "drive.file") ? send(response, 200, { user: { emailAddress: me, displayName: me } }) : fail(response, 403, "Insufficient Permission");
      if (route === "/drive/v3/files" && method === "GET") {
        if (!can("drive.readonly")) return fail(response, 403, "Insufficient Permission");
        const wanted = /name contains '([^']*)'/.exec(url.searchParams.get("q") ?? "")?.[1];
        return send(response, 200, { files: files(me).filter((file) => !wanted || file.name.includes(wanted) || file.content.includes(wanted)).map((file) => fileView(file, me)) });
      }
      const file = /^\/drive\/v3\/files\/([^/]+)(\/export)?$/.exec(route);
      if (file && method === "GET") {
        if (!can("drive.readonly")) return fail(response, 403, "Insufficient Permission");
        const found = files(me).find((item) => item.id === decodeURIComponent(file[1]!));
        if (!found) return fail(response, 404, "File not found.");
        if (file[2] || url.searchParams.get("alt") === "media") return send(response, 200, found.content, file[2] ? url.searchParams.get("mimeType") ?? "text/plain" : found.mimeType);
        return send(response, 200, fileView(found, me));
      }
      if (route === "/upload/drive/v3/files" && method === "POST") {
        if (!can("drive.file")) return fail(response, 403, "Insufficient Permission");
        const body = (await read(request)).toString("utf8"), boundary = /boundary=(\S+)/.exec(request.headers["content-type"] ?? "")?.[1] ?? "";
        const [, meta = "", content = ""] = body.split(`--${boundary}`).map((part) => part.replace(/^\r\n/, "").replace(/\r\n$/, ""));
        const name = (JSON.parse(meta.slice(meta.indexOf("\r\n\r\n") + 4)) as { name: string }).name;
        const created: FakeFile = { id: next("file_"), name, mimeType: /Content-Type: (\S+)/.exec(content)?.[1] ?? "application/octet-stream", content: content.slice(content.indexOf("\r\n\r\n") + 4) };
        files(me).push(created);
        return send(response, 200, fileView(created, me));
      }
      const upload = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(route);
      if (upload && method === "PATCH") {
        if (!can("drive.file")) return fail(response, 403, "Insufficient Permission");
        const found = files(me).find((item) => item.id === decodeURIComponent(upload[1]!));
        if (!found) return fail(response, 404, "File not found.");
        found.content = (await read(request)).toString("utf8");
        return send(response, 200, fileView(found, me));
      }
      return fail(response, 404, `no route: ${method} ${route}`);
    } catch (error) { return fail(response, 500, error instanceof Error ? error.message : "error"); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  google.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return google;
}
