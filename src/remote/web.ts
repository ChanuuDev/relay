import { readFileSync } from "node:fs";
import path from "node:path";
import { writeJson } from "../storage/profile";
import { stageStatus } from "../stage/status";
import { modeOf, type Config } from "../config";
import { errorBody, RelayError } from "../errors";
import { RemoteClient } from "./client";
import { GIT_API, INDEX_API, MAX_FILE_UPLOAD_BYTES, MAX_IMAGE_UPLOAD_BYTES, MAX_INDEX_BODY_BYTES, parseSearch, type BotDelivery, type CompiledBlueprint } from "@relay/core";
import { BLUEPRINT_API } from "../blueprint/blueprint-api";
import { deliverHere } from "../bots/deliver-here";
import type { BotRegistry } from "../bots/registry";
import type { EmbedderHost } from "../notes/embed";
import { checkRequest, checkWrite, MAX_IMPORT_BYTES, securityHeaders } from "../web/security";
import { identityHeaders } from "../web/control";
import { environment } from "../environment";
import { places } from "../files/files.service";
import { version } from "../../package.json";
import { buildId } from "../web/assets";
import { transfer } from "./transfer";
import { barePath, barePaths, paths, PEER_LINKED, PEER_MIXED, peerOf, peerPaths, REMOTE_PREFIX, remotePath, requestPaths } from "./paths";

export { REMOTE_PREFIX };

/** 로컬 보안 검사를 유지하고 허용한 API만 서버 간 중계한다. 인증·토큰은 브라우저로 보내지 않는다. */
/** host는 이 PC의 임베딩 서버다. bots는 이 PC의 로컬 봇(Orca 등) 레지스트리다. */
export function remoteHandler(config: Config, fallback: (request: Request) => Response | Promise<Response>, host?: EmbedderHost, bots?: BotRegistry, reconnected?: () => void) {
  // 원격 서버에 다시 닿았거나 그 서버가 새 버전으로 바뀌었으면 공개 목록도 다시 볼 때다(업데이트 확인).
  let seen: string | null = null;
  const localHeaders = { ...securityHeaders(config.webPort), ...identityHeaders() };
  const myDeviceId = config.remote?.deviceId;
  // 다른 PC에 닿는 길. 채팅이나 일반 자료를 중앙 서버에 둘 때만 있고, 스페이스가 그 PC를 가리키는 채팅 저장소를 먼저 쓴다.
  const hub = [config.chat, config.remote].find((target) => target && !target.local);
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
        try {
          const health = await new RemoteClient(config, 1500).json<{ apiVersion: number; appVersion?: string }>("/api/v1/health"), now = health.appVersion ?? "";
          status = { reachable: true, latencyMs: Date.now() - started, apiVersion: health.apiVersion };
          if (seen !== null && seen !== now) reconnected?.();
          seen = now;
        } catch { seen = "끊김"; /* 로컬 창은 오프라인에서도 열린다. */ }
        const outbox = client.list();
        return Response.json({ schemaVersion: 1, status: "ok", mode: modeOf(config), environment: environment().kind, ...stageStatus(config.dataDirectory), appVersion: version, build: buildId,
          dataDirectory: config.dataDirectory, databasePath: config.storage ? null : config.databasePath, storage: config.storage ? { general: config.storage.general, chat: config.storage.chat } : null,
          // 이 PC의 데이터 서비스는 원격 서버가 아니다. 화면이 로컬 모드로 그리도록 따로 알린다.
          ...(config.remote!.local ? { dataService: { ...status, outbox: { pending: outbox.pending.length, failed: outbox.failed.length } } }
            : { remote: { ...status, url: config.remote!.url, deviceName: config.remote!.deviceName, deviceId: config.remote!.deviceId, outbox: { pending: outbox.pending.length, failed: outbox.failed.length } } }) }, { headers: localHeaders });
      }
      if (url.pathname === "/api/v1/files/places" && request.method === "GET" && !config.remote!.local) {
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
      let encode: ((data: unknown) => unknown) | null = null;
      let through = client;
      let body: unknown;
      const fileApi = url.pathname === "/api/v1/files" || url.pathname.startsWith("/api/v1/files/");
      const explicitFiles = url.pathname === "/api/v1/remote/files" || url.pathname.startsWith("/api/v1/remote/files/");
      // 이 PC의 저장소는 이 PC가 답하고, 다른 PC의 저장소는 파일처럼 그 PC로 보낸다.
      const gitApi = GIT_API.test(url.pathname);
      const indexApi = INDEX_API.test(url.pathname);
      const blueprintApi = BLUEPRINT_API.test(url.pathname);
      // 서버 파일은 중앙 서버에만 있다.
      if (config.remote!.local && (explicitFiles || url.pathname === "/api/v1/files/transfer")) throw new RelayError("NOT_FOUND", "원격 서버를 쓰지 않습니다.", 3, 404);
      const rename = url.pathname === "/api/v1/devices/rename" && request.method === "POST";
      // 연결된 PC의 목록과, 그 PC만 아는 스페이스의 실제 작업 폴더, 그 PC에서 폴더를 고르기 시작할 자리.
      const pcsApi = /^\/api\/v1\/pcs(?:\/[A-Za-z0-9_-]{1,100}\/(?:chats\/spaces|files\/places))?$/.test(url.pathname) && request.method === "GET";
      const dataApi = rename || indexApi || blueprintApi || /^\/api\/v1\/(sessions(?:\/[^/]+(?:\/(?:updates|children|chain|actions))?)?|notes(?:\/export|\/import|\/(?:images|files)(?:\/[0-9a-f]{64})?)?|calculator\/history|tasks|board|events|holidays(?:\/sync)?|activity(?:\/day)?)$/.test(url.pathname);
      if (!["GET", "POST", "PUT"].includes(request.method)) throw new RelayError("METHOD_NOT_ALLOWED", "지원하지 않는 HTTP 메서드입니다.", 2, 405);
      const chatImage = /^\/api\/v1\/chats\/uploads\/[a-f0-9]{32}$/.test(url.pathname);
      if ((fileApi || gitApi || explicitFiles || image || chatImage || pcsApi) && request.method === "GET") {
        const site = request.headers.get("sec-fetch-site");
        if (site !== null && site !== "same-origin" && site !== "none") throw new RelayError("FORBIDDEN", "이 화면에서 보낸 파일 조회만 받습니다.", 2, 403);
      }
      if (request.method === "POST" && (fileApi || gitApi || explicitFiles || dataApi)) {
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
      if (rename) {
        const remote = config.remote!;
        if (remote.local || !remote.deviceId) throw new RelayError("INVALID_CONFIG", "원격 서버에 이 PC를 먼저 등록하세요.");
        const result = await client.json<{ device: { id: string; name: string } }>("/api/v1/devices/rename", body);
        if (result.device?.id !== remote.deviceId || typeof result.device.name !== "string") throw new RelayError("INVALID_CONFIG", "장치 정보를 다시 확인하세요.");
        const file = path.join(config.dataDirectory, "config.json");
        const current = JSON.parse(readFileSync(file, "utf8"));
        if (current.mode !== "remote" || current.remote?.deviceId !== remote.deviceId || current.remote.token !== remote.token) {
          throw new RelayError("INVALID_CONFIG", "연결 설정이 바뀌었습니다. 다시 연결한 후 장치 이름을 확인하세요.");
        }
        current.remote.deviceName = result.device.name;
        writeJson(file, current);
        remote.deviceName = result.device.name;
        return Response.json({ name: remote.deviceName }, { headers: localHeaders });
      }
      // 검색: 이 PC에서 질의를 임베딩해 벡터를 싣는다. 임베딩하지 못하면 그대로 보내고, 서버가 낱말 검색으로 답한다.
      if (host && search) body = await host.attach(parseSearch(body), wait);
      const peer = fileApi || gitApi ? peerOf(url.searchParams.get("path"), body) : null;
      const imageDevice = request.method === "GET" && (url.pathname === "/api/v1/files/content" || chatImage) ? url.searchParams.get("device") : null;
      if (imageDevice) {
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(imageDevice)) throw new RelayError("INVALID_ARGUMENT", "장치 정보를 확인하세요.");
        url.searchParams.delete("device");
        if (config.chat?.local || !config.chat || imageDevice === config.chat.deviceId) {
          return fallback(new Request(url, { headers: request.headers }));
        }
        // 원본 PC가 오프라인이면 같은 경로의 다른 PC 파일로 대체하지 않는다.
        route = `/api/v1/pcs/${imageDevice}${url.pathname.slice("/api/v1".length)}${url.search}`;
      } else if (pcsApi || peer) {
        if (peer === "mixed") throw new RelayError("FORBIDDEN", PEER_MIXED, 2, 403);
        if (["/api/v1/files/open", "/api/v1/files/clipboard", "/api/v1/files/transfer"].includes(url.pathname)) throw new RelayError("FORBIDDEN", PEER_LINKED, 2, 403);
        if (!hub) throw new RelayError("NOT_FOUND", "원격 서버를 쓰지 않아 다른 PC에 연결할 수 없습니다.", 3, 404);
        through = new RemoteClient(config, peer ? 120_000 : 20_000, hub);
        if (peer) {
          if (url.searchParams.has("path")) url.searchParams.set("path", barePath(url.searchParams.get("path")!));
          route = `/api/v1/pcs/${peer.device}${url.pathname.slice("/api/v1".length)}${url.search}`;
          body = barePaths(body);
          encode = (data) => peerPaths(data, peer.device);
        }
      } else if (gitApi) {
        if (requestPaths(url.searchParams.get("path"), body).some(remotePath)) throw new RelayError("INVALID_ARGUMENT", "서버의 파일은 Git으로 볼 수 없습니다.");
        return fallback(request.method === "POST" ? new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(body) }) : request);
      } else if (fileApi && !explicitFiles) {
        const value = body as { path?: string; paths?: string[]; parent?: string; destination?: string; sources?: string[] } | undefined;
        if (url.pathname === "/api/v1/files/transfer" || (url.pathname.endsWith("/paste") && value?.sources?.some(source => remotePath(source) !== remotePath(value.destination)))) {
          return Response.json(await transfer(client, body), { headers: localHeaders });
        }
        const central = remotePath(url.searchParams.get("path")) || remotePath(value?.path) || remotePath(value?.parent) || remotePath(value?.destination) || Boolean(value?.paths?.some(remotePath));
        if (!central) return fallback(request.method === "POST" ? new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(body) }) : request);
        if (value?.paths && !value.paths.every(remotePath)) throw new RelayError("INVALID_ARGUMENT", "서로 다른 출처는 따로 삭제하세요.");
        if (["/api/v1/files/open", "/api/v1/files/clipboard"].includes(url.pathname)) throw new RelayError("FORBIDDEN", "원격 파일에는 Windows 연동을 사용할 수 없습니다.", 2, 403);
        if (url.searchParams.has("path")) url.searchParams.set("path", url.searchParams.get("path")!.slice(REMOTE_PREFIX.length));
        route = url.pathname + url.search;
        body = paths(body, false);
        encode = (data) => paths(data, true);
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
        return Response.json({ schemaVersion: 1, ok: true, ...(opened.threadId ? { threadId: opened.threadId } : {}) }, { headers: localHeaders });
      }
      const headers = new Headers();
      for (const name of ["content-type", "range", "if-none-match"]) { const value = request.headers.get(name); if (value) headers.set(name, value); }
      const response = await through.fetch(route, { method: request.method, headers,
        ...(request.method === "POST" ? { body: JSON.stringify(body) } : request.method === "PUT" ? { body: request.body } : {}) },
        // 다른 PC로 가는 파일 작업·색인 API·읽기 전용 블루프린트 미리보기/컴파일/새로고침·수신함 상태 변경은 멱등 키를 붙이지 않는다.
        request.method === "POST" && !peer && !indexApi && !/\/(preview|compile|refresh|report|claim|open|read|delete)$/.test(url.pathname) && url.pathname !== "/api/v1/inbox" ? crypto.randomUUID() : undefined);
      if (imageDevice && response.ok && !response.headers.get("content-type")?.startsWith("image/")) {
        await response.body?.cancel();
        throw new RelayError("NOT_FOUND", "그림을 찾을 수 없습니다.", 3, 404);
      }
      const outgoing = new Headers(localHeaders);
      for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "content-disposition", "x-file-modified", "retry-after"]) {
        const value = response.headers.get(name); if (value) outgoing.set(name, value);
      }
      // 원격 모드에서 이 PC의 로컬 봇(Orca 등)으로 전달 요청이 들어오면 '전달 대기'로 두지 않고 즉시 로컬 봇으로 실행해 결과를 서버에 보고한다.
      if (bots && response.ok && request.method === "POST" && /^\/api\/v1\/blueprints\/[^/]+\/deliver$/.test(url.pathname)) {
        const data = await response.json() as { schemaVersion: 1; delivery: BotDelivery; compiled: CompiledBlueprint };
        let delivery = data.delivery;
        if (delivery.state === "requested" && delivery.adapterId !== "webhook" && isLocalBotDevice(delivery.deviceId)) {
          delivery = await deliverHere(client, bots, delivery, data.compiled);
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
        return Response.json(encode(await response.json()), { status: response.status, headers: outgoing });
      }
      // 파일 HTML/SVG 같은 활성 콘텐츠에는 로컬 fileResponse와 같은 격리를 건다.
      if (url.pathname.endsWith("/content")) outgoing.set("Content-Security-Policy", "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
      if (url.pathname === "/api/v1/git/blob") outgoing.set("Content-Security-Policy", "default-src 'none'; sandbox");
      // 메모 그림은 내용이 바뀌지 않으므로 원격 서버가 정한 보관 기간을 따르고, 문서로 열어도 아무것도 실행하지 않게 한다.
      if ((image || chatImage) && request.method === "GET") {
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
