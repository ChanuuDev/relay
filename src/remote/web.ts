import type { Config } from "../config";
import { errorBody, RelayError } from "../errors";
import { RemoteClient } from "./client";
import { INDEX_API, MAX_FILE_UPLOAD_BYTES, MAX_IMAGE_UPLOAD_BYTES, MAX_INDEX_BODY_BYTES, parseSearch, type BotDelivery, type CompiledBlueprint } from "@relay/core";
import { BLUEPRINT_API } from "../blueprint/blueprint-api";
import type { BotRegistry } from "../bots/registry";
import type { EmbedderHost } from "../notes/embed";
import { checkRequest, checkWrite, MAX_IMPORT_BYTES, securityHeaders } from "../web/security";
import { PID_HEADER } from "../web/control";
import { places } from "../files/files.service";
import { version } from "../../package.json";
import { buildId } from "../web/assets";
import { transfer } from "./transfer";
import { paths, REMOTE_PREFIX, remotePath } from "./paths";

export { REMOTE_PREFIX };

/** 로컬 보안 검사를 유지하고 허용한 API만 서버 간 중계한다. 인증·토큰은 브라우저로 보내지 않는다. */
/** host는 이 PC의 임베딩 서버다. bots는 이 PC의 로컬 봇(Orca 등) 레지스트리다. */
export function remoteHandler(config: Config, fallback: (request: Request) => Response | Promise<Response>, host?: EmbedderHost, bots?: BotRegistry) {
  const localHeaders = { ...securityHeaders(config.webPort), [PID_HEADER]: String(process.pid) };
  const myDeviceId = config.remote?.deviceId;
  const isLocalBotDevice = (deviceId: string) => deviceId === "local" || (Boolean(myDeviceId) && deviceId === myDeviceId);
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/v1/")) return fallback(request);
    try {
      checkRequest(request, config.webPort);
      // 그림 올리기(최대 16MB), 파일, 봇 전달/회신은 오래 걸릴 수 있다.
      const noteFile = url.pathname.startsWith("/api/v1/notes/files");
      const image = noteFile || url.pathname.startsWith("/api/v1/notes/images");
      const slowBot = /\/(deliver|reply)$/.test(url.pathname) && BLUEPRINT_API.test(url.pathname);
      const client = new RemoteClient(config, url.pathname.includes("files") || image ? 120_000 : slowBot ? 75_000 : 12_000);
      if (url.pathname === "/api/v1/health" && request.method === "GET") {
        let status: Record<string, unknown> = { reachable: false };
        const started = Date.now();
        try { const health = await new RemoteClient(config, 1500).json<{ apiVersion: number }>("/api/v1/health"); status = { reachable: true, latencyMs: Date.now() - started, apiVersion: health.apiVersion }; } catch { /* 로컬 창은 오프라인에서도 열린다. */ }
        const outbox = client.list();
        return Response.json({ schemaVersion: 1, status: "ok", mode: "remote", appVersion: version, build: buildId,
          dataDirectory: config.dataDirectory, databasePath: config.databasePath,
          remote: { ...status, url: config.remote!.url, outbox: { pending: outbox.pending.length, failed: outbox.failed.length } } }, { headers: localHeaders });
      }
      if (url.pathname === "/api/v1/files/places" && request.method === "GET") {
        const local = places();
        return Response.json({ ...local, drives: [...local.drives, { path: "remote:/", label: `원격 서버 · ${new URL(config.remote!.url).hostname}`, type: "network", total: null, free: null }] }, { headers: localHeaders });
      }
      // 검색의 wait는 이 PC만 읽는다(쉬다 꺼진 임베딩 서버를 그만큼 기다린다). 원격 서버로는 보내지 않는다.
      const search = request.method === "POST" && url.pathname === "/api/v1/notes/search";
      const wait = search ? Math.min(30_000, Math.max(0, Number(url.searchParams.get("wait")) || 0)) : 0;
      if (search) url.searchParams.delete("wait");
      const syncDeliveries = request.method === "GET" && url.pathname === "/api/v1/deliveries" && url.searchParams.get("sync") === "1";
      if (syncDeliveries) url.searchParams.delete("sync");
      let route = url.pathname + url.search;
      let encode = false;
      let body: unknown;
      const fileApi = url.pathname === "/api/v1/files" || url.pathname.startsWith("/api/v1/files/");
      const explicitFiles = url.pathname === "/api/v1/remote/files" || url.pathname.startsWith("/api/v1/remote/files/");
      const indexApi = INDEX_API.test(url.pathname);
      const blueprintApi = BLUEPRINT_API.test(url.pathname);
      const dataApi = indexApi || blueprintApi || /^\/api\/v1\/(sessions(?:\/[^/]+(?:\/(?:updates|children|chain|actions))?)?|notes(?:\/export|\/import|\/(?:images|files)(?:\/[0-9a-f]{64})?)?|calculator\/history|tasks|board|events|holidays(?:\/sync)?|activity(?:\/day)?)$/.test(url.pathname);
      if (!["GET", "POST", "PUT"].includes(request.method)) throw new RelayError("METHOD_NOT_ALLOWED", "지원하지 않는 HTTP 메서드입니다.", 2, 405);
      if ((fileApi || explicitFiles || image) && request.method === "GET") {
        const site = request.headers.get("sec-fetch-site");
        if (site !== null && site !== "same-origin" && site !== "none") throw new RelayError("FORBIDDEN", "이 화면에서 보낸 파일 조회만 받습니다.", 2, 403);
      }
      if (request.method === "POST" && (fileApi || explicitFiles || dataApi)) {
        const limit = /\/(import|save)$/.test(url.pathname) ? MAX_IMPORT_BYTES : noteFile ? MAX_FILE_UPLOAD_BYTES : image ? MAX_IMAGE_UPLOAD_BYTES : indexApi ? MAX_INDEX_BODY_BYTES : 8 * 1024 * 1024;
        checkWrite(request, config.webPort, limit);
        const reader = request.body?.getReader();
        const chunks: Uint8Array[] = []; let total = 0;
        if (reader) {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              total += value.byteLength;
              if (total > limit) { await reader.cancel(); throw new RelayError("PAYLOAD_TOO_LARGE", "보낸 JSON 내용이 너무 큽니다.", 2, 413); }
              chunks.push(value);
            }
          } finally { reader.releaseLock(); }
        }
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new RelayError("INVALID_ARGUMENT", "JSON 본문을 읽을 수 없습니다."); }
      }
      // 검색: 이 PC에서 질의를 임베딩해 벡터를 싣는다. 임베딩하지 못하면 그대로 보내고, 서버가 낱말 검색으로 답한다.
      if (host && search) body = await host.attach(parseSearch(body), wait);
      if (fileApi && !explicitFiles) {
        const value = body as { path?: string; paths?: string[]; parent?: string; destination?: string; sources?: string[] } | undefined;
        if (url.pathname === "/api/v1/files/transfer" || (url.pathname.endsWith("/paste") && value?.sources?.some(source => remotePath(source) !== remotePath(value.destination)))) {
          return Response.json(await transfer(client, body), { headers: localHeaders });
        }
        encode = remotePath(url.searchParams.get("path")) || remotePath(value?.path) || remotePath(value?.parent) || remotePath(value?.destination) || Boolean(value?.paths?.some(remotePath));
        if (!encode) return fallback(request.method === "POST" ? new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(body) }) : request);
        if (value?.paths && !value.paths.every(remotePath)) throw new RelayError("INVALID_ARGUMENT", "서로 다른 출처는 따로 삭제하세요.");
        if (["/api/v1/files/open", "/api/v1/files/clipboard"].includes(url.pathname)) throw new RelayError("FORBIDDEN", "원격 파일에는 Windows 연동을 사용할 수 없습니다.", 2, 403);
        if (url.searchParams.has("path")) url.searchParams.set("path", url.searchParams.get("path")!.slice(REMOTE_PREFIX.length));
        route = url.pathname + url.search;
        body = paths(body, false);
      } else if (explicitFiles) route = url.pathname.replace("/remote/files", "/files") + url.search;
      else if (!dataApi) return fallback(request);
      if (request.method === "PUT") {
        if ((!fileApi && !explicitFiles) || !url.pathname.endsWith("/content")) throw new RelayError("METHOD_NOT_ALLOWED", "파일 업로드만 PUT으로 보낼 수 있습니다.", 2, 405);
        if (request.headers.get("origin") !== url.origin || (request.headers.get("sec-fetch-site") != null && request.headers.get("sec-fetch-site") !== "same-origin")) throw new RelayError("FORBIDDEN", "이 화면에서 보낸 업로드만 받습니다.", 2, 403);
      }
      // 이 PC의 로컬 봇 채팅 열기는 원격 서버를 거치지 않고 바로 로컬 어댑터(Orca 등)에서 실행한다.
      const openDeliveryMatch = request.method === "POST" ? /^\/api\/v1\/deliveries\/([^/]+)\/open$/.exec(url.pathname) : null;
      if (openDeliveryMatch) {
        if (!bots) throw new RelayError("NOT_FOUND", "로컬 봇 어댑터를 사용할 수 없습니다.", 3, 404);
        const deliveryId = decodeURIComponent(openDeliveryMatch[1]!);
        const list = await client.json<{ items: BotDelivery[] }>("/api/v1/deliveries?limit=100");
        const target = list.items.find((d) => d.id === deliveryId);
        if (!target) throw new RelayError("NOT_FOUND", `전달 기록을 찾을 수 없습니다: ${deliveryId}`, 3, 404);
        if (!isLocalBotDevice(target.deviceId)) throw new RelayError("FORBIDDEN", "다른 PC의 봇 채팅은 이 PC에서 직접 열 수 없습니다.", 2, 403);
        const opened = await bots.openChat(target);
        if (!opened.ok) throw new RelayError("INTERNAL_ERROR", opened.error || "봇 채팅을 열 수 없습니다.", 5, 502);
        return Response.json({ schemaVersion: 1, ok: true }, { headers: localHeaders });
      }
      const headers = new Headers();
      for (const name of ["content-type", "range", "if-none-match"]) { const value = request.headers.get(name); if (value) headers.set(name, value); }
      const response = await client.fetch(route, { method: request.method, headers,
        ...(request.method === "POST" ? { body: JSON.stringify(body) } : request.method === "PUT" ? { body: request.body } : {}) },
        // 색인 API·읽기 전용 블루프린트 미리보기/컴파일/새로고침·수신함 상태 변경은 멱등 키를 붙이지 않는다.
        request.method === "POST" && !indexApi && !/\/(preview|compile|refresh|report|claim|open|read|delete)$/.test(url.pathname) && url.pathname !== "/api/v1/inbox" ? crypto.randomUUID() : undefined);
      const outgoing = new Headers(localHeaders);
      for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "content-disposition", "x-file-modified", "retry-after"]) {
        const value = response.headers.get(name); if (value) outgoing.set(name, value);
      }
      // 원격 모드에서 이 PC의 로컬 봇(Orca 등)으로 전달 요청이 들어오면 '전달 대기'로 두지 않고 즉시 로컬 봇으로 실행해 결과를 서버에 보고한다.
      if (bots && response.ok && request.method === "POST" && /^\/api\/v1\/blueprints\/[^/]+\/deliver$/.test(url.pathname)) {
        const data = await response.json() as { schemaVersion: 1; delivery: BotDelivery; compiled: CompiledBlueprint };
        let delivery = data.delivery;
        if (delivery.state === "requested" && delivery.adapterId !== "webhook" && isLocalBotDevice(delivery.deviceId)) {
          try {
            await client.json(`/api/v1/deliveries/${encodeURIComponent(delivery.id)}/claim`, { deviceId: delivery.deviceId });
            const receipt = await bots.deliver({
              deliveryId: delivery.id,
              blueprintId: delivery.blueprintId ?? data.compiled.blueprintId,
              blueprintTitle: delivery.blueprintTitle,
              target: { adapterId: delivery.adapterId, targetId: delivery.targetId, deviceId: delivery.deviceId, label: delivery.targetName, options: delivery.options },
              subject: delivery.subject,
              extraNote: delivery.extraNote,
              deliveryStyle: delivery.deliveryStyle,
              compiled: data.compiled,
              options: delivery.options,
            });
            const reported = await client.json<{ delivery: BotDelivery }>(`/api/v1/deliveries/${encodeURIComponent(delivery.id)}/report`, { deviceId: delivery.deviceId, ...receipt });
            delivery = reported.delivery;
          } catch (error) {
            const msg = error instanceof Error ? error.message : "로컬 봇 전달에 실패했습니다.";
            const reported = await client.json<{ delivery: BotDelivery }>(`/api/v1/deliveries/${encodeURIComponent(delivery.id)}/report`, {
              deviceId: delivery.deviceId, state: "failed", error: msg,
            }).catch(() => null);
            delivery = reported?.delivery ?? { ...delivery, state: "failed", error: msg };
          }
        }
        outgoing.delete("content-length");
        return Response.json({ ...data, delivery }, { status: response.status, headers: outgoing });
      }
      // 원격 모드에서 이 PC의 로컬 봇 전달 건에 회신하면 원격 DB 기록과 함께 로컬 봇에도 즉시 전송한다.
      if (bots && response.ok && request.method === "POST" && /^\/api\/v1\/deliveries\/[^/]+\/reply$/.test(url.pathname)) {
        const data = await response.json() as { schemaVersion: 1; delivery: BotDelivery };
        let delivery = data.delivery;
        const replyText = typeof (body as { body?: unknown } | null)?.body === "string" ? (body as { body: string }).body.trim() : "";
        if (replyText && delivery.adapterId !== "webhook" && isLocalBotDevice(delivery.deviceId)) {
          try {
            const receipt = await bots.reply(delivery, replyText);
            const reported = await client.json<{ delivery: BotDelivery }>(`/api/v1/deliveries/${encodeURIComponent(delivery.id)}/report`, { deviceId: delivery.deviceId, ...receipt });
            delivery = reported.delivery;
          } catch (error) {
            const msg = error instanceof Error ? error.message : "봇 회신 전달 실패";
            const reported = await client.json<{ delivery: BotDelivery }>(`/api/v1/deliveries/${encodeURIComponent(delivery.id)}/report`, {
              deviceId: delivery.deviceId, state: delivery.state, error: msg,
            }).catch(() => null);
            delivery = reported?.delivery ?? { ...delivery, error: msg };
          }
        }
        outgoing.delete("content-length");
        return Response.json({ ...data, delivery }, { status: response.status, headers: outgoing });
      }
      // ?sync=1로 전달 목록을 조회하면 이 PC의 진행 중 봇 전달 상태를 Orca에서 확인해 원격 서버에도 즉시 반영한다.
      if (bots && syncDeliveries && response.ok) {
        const data = await response.json() as { schemaVersion: 1; items: BotDelivery[] };
        const cutoff = Date.now() - 24 * 60 * 60_000;
        const active = data.items.filter((d) => d.adapterId !== "webhook" && isLocalBotDevice(d.deviceId) && ["sent", "working", "waiting"].includes(d.state) && d.createdAt >= cutoff).slice(0, 6);
        if (active.length) {
          const updatedMap = new Map<string, BotDelivery>();
          await Promise.all(active.map(async (d) => {
            const receipt = await bots.checkDelivery(d);
            if (!receipt) return;
            const reported = await client.json<{ delivery: BotDelivery }>(`/api/v1/deliveries/${encodeURIComponent(d.id)}/report`, { deviceId: d.deviceId, ...receipt }).catch(() => null);
            if (reported?.delivery) updatedMap.set(d.id, reported.delivery);
          }));
          if (updatedMap.size) {
            data.items = data.items.map((item) => updatedMap.get(item.id) ?? item);
          }
        }
        outgoing.delete("content-length");
        return Response.json(data, { status: response.status, headers: outgoing });
      }
      if (encode && response.headers.get("content-type")?.includes("application/json")) {
        outgoing.delete("content-length");
        return Response.json(paths(await response.json(), true), { status: response.status, headers: outgoing });
      }
      // 파일 HTML/SVG 같은 활성 콘텐츠에는 로컬 fileResponse와 같은 격리를 건다.
      if (url.pathname.endsWith("/content")) outgoing.set("Content-Security-Policy", "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
      // 메모 그림은 내용이 바뀌지 않으므로 원격 서버가 정한 보관 기간을 따르고, 문서로 열어도 아무것도 실행하지 않게 한다.
      if (image && request.method === "GET") {
        const cache = response.headers.get("cache-control");
        if (cache) outgoing.set("Cache-Control", cache);
        outgoing.set("Content-Security-Policy", "default-src 'none'; sandbox");
      }
      return new Response(response.body, { status: response.status, headers: outgoing });
    } catch (error) {
      const failure = error instanceof RelayError ? error : new RelayError("INTERNAL_ERROR", "원격 요청을 처리하지 못했습니다.", 5, 500);
      return Response.json(errorBody(failure), { status: failure.httpStatus, headers: localHeaders });
    }
  };
}
