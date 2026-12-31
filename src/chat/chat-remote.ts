import { randomUUID } from "node:crypto";
import { CHAT_ROUTING_VERSION, DEVICE_PATH, spaceFolderName, workDirUnusable } from "@relay/core";
import type {
  ChatRoom, ChatRoomAgendaClose, ChatRoomAgendaOpen, ChatRoomDeleted, ChatRoomDetail, ChatRoomInput, ChatRoomLinkInput, ChatRoomLinksResponse, ChatRoomPatch, ChatRoomRuleDrop, ChatRoomRuleInput, ChatRoomRulePatch, ChatRoomSay, ChatRoomSelf, ChatRoomSelfResponse, ChatRoomUnlink, ChatRoomsResponse,
  ChatAnswerInput, ChatAttachment, ChatBotsResponse, ChatDetailResponse, ChatListResponse, ChatOpening, ChatPinInput, ChatPreviewInput, ChatPreviewResponse, ChatReceipt, ChatResolveInput, ChatRunRef, ChatSendInput,
  ChatSpaceDeleted, ChatSpaceImage, ChatSpaceInput, ChatSpaceMove, ChatSpacePatch, ChatSpaceResponse, ChatSpacesResponse, ChatStartInput, ChatSteerInput, ChatTargetsResponse, ChatTurnInput, ChatUploadInput, NativeBotEffort, WorkDirIssue,
} from "@relay/core";
import type { BotRegistry } from "../bots/registry";
import { moveRoomPlaces, removeRoomPlaces } from "../bots/native/memory-place";
import { decodeProfile } from "../bots/native/profile";
import type { BotStorage } from "../bots/native/store";
import { RelayError } from "../errors";
import type { ChatApiService } from "./chat-api";
import { persist, type ChatLink } from "./chat-link";
import type { DeviceFiles } from "./device-files";
import type { ChatUploads } from "./uploads";
import { peerBots, peerTarget } from "./peer-bots";
import { fitWorkDir, openWorkDir, probeWorkDir } from "./work-dir";

const CHATS = "/api/v1/chats";
const SPACES = `${CHATS}/spaces`;
const ROOMS = `${CHATS}/rooms`;
const roomRoute = (id: string, action?: string) => `${ROOMS}/${encodeURIComponent(id)}${action ? `/${action}` : ""}`;
const spaceRoute = (id: string, action?: string) => `${SPACES}/${encodeURIComponent(id)}${action ? `/${action}` : ""}`;
const route = (id: string, action?: string) => `${CHATS}/${encodeURIComponent(id)}${action ? `/${action}` : ""}`;
/** 스페이스 이미지의 한 변(px). 목록과 설정 창에 보일 만큼만 남긴다. */
const SPACE_IMAGE_SIZE = 256;
/** 저장소는 PC의 답을 10초까지 기다린다(멈추기·허락·말 더하기). 그보다 넉넉히 둔다. */
const CONTROL = { timeoutMs: 20_000 };
const newRequestId = () => `req_${randomUUID().replaceAll("-", "")}`;

export type RemoteChatOptions = {
  link: ChatLink;
  registry: BotRegistry;
  uploads: ChatUploads;
  files: DeviceFiles;
  /** 지운 채팅을 가리키던 예약을 정리하고, 봇이 스페이스의 작업 디렉토리에서 일할 수 있는지 본다. */
  store: Pick<BotStorage, "schedules" | "noteSchedule" | "bot">;
  /** 방의 스페이스를 바꾸거나 방을 지울 때 봇들이 그 방에서 쌓은 기억의 자리를 맞춘다. */
  botsDirectory?: string;
  /** 새 채팅을 접수하기 전에 이 PC의 봇 설정을 저장소에 알린다. */
  sync?: () => Promise<void>;
};

/**
 * 채팅을 PostgreSQL에 두는 PC의 채팅 API. 대화의 원본은 채팅 저장소에 있고 여기서는 중계한다.
 * 이 PC에서만 되는 일(봇 목록, 첨부 올리기, 다른 앱에서 열기, 파일 경로 풀기)만 직접 한다.
 */
export class RemoteChatService implements ChatApiService {
  constructor(private readonly options: RemoteChatOptions) {}

  private get link() { return this.options.link; }

  private shown(detail: ChatDetailResponse): ChatDetailResponse {
    return { ...detail, messages: detail.messages.map((message) => (message.attachments.some((item) => item.path) ? { ...message, attachments: this.options.files.show(message.attachments) } : message)) };
  }

  private hidden<T extends { attachments: ChatAttachment[] }>(input: T): T { return { ...input, attachments: this.options.files.hide(input.attachments) }; }

  private async post(id: string, action: string, body: unknown, options?: { timeoutMs: number }): Promise<ChatDetailResponse> {
    return this.shown(await this.link.call<ChatDetailResponse>(route(id, action), body, options));
  }

  async bots(refresh = false): Promise<ChatBotsResponse> {
    const [data, peers] = await Promise.all([this.options.registry.chatBots(refresh), peerBots(this.link)]);
    const own = this.link.deviceName ? data.items.map(bot => ({ ...bot, deviceName: this.link.deviceName })) : data.items;
    const items = [...own, ...peers.filter((bot) => !this.options.store.bot(bot.id)).map(peerTarget)];
    return { ...data, items, routingVersion: CHAT_ROUTING_VERSION };
  }

  list(): Promise<ChatListResponse> { return this.link.read<ChatListResponse>(CHATS); }

  async detail(id: string): Promise<ChatDetailResponse> { return this.shown(await this.link.read<ChatDetailResponse>(route(id))); }

  /** 채팅과 요청의 번호를 여기서 정한다. 응답을 잃어 다시 보내도 채팅이 둘 생기지 않는다. */
  async start(input: ChatStartInput, opening?: ChatOpening): Promise<ChatDetailResponse> {
    const bot = await this.options.registry.chatBot(input.target.adapterId, input.target.targetId)
      ?? (input.target.adapterId === "native" ? (await peerBots(this.link)).map(peerTarget).find((item) => item.id === input.target.targetId) : null);
    if (!bot) throw new RelayError("NOT_FOUND", "채팅할 봇을 찾을 수 없습니다. 봇 목록을 새로 고쳐 주세요.", 3, 404);
    await this.options.sync?.().catch(() => { /* 저장소에 닿지 못하면 아래에서 알린다 */ });
    const body = { ...this.hidden(input), id: opening?.id ?? `cht_${randomUUID().replaceAll("-", "")}`, requestId: opening?.requestId ?? newRequestId(), bot: { name: bot.name, agent: bot.agent ?? null } };
    return this.shown(await persist(() => this.link.call<ChatDetailResponse>(CHATS, body)));
  }

  send(id: string, input: ChatSendInput, requestId?: string | null): Promise<ChatDetailResponse> {
    const body = { ...this.hidden(input), requestId: requestId ?? newRequestId() };
    return persist(() => this.post(id, "messages", body, CONTROL));
  }

  steer(id: string, input: ChatSteerInput): Promise<ChatDetailResponse> { return this.post(id, "messages", this.hidden(input), CONTROL); }
  answer(id: string, input: ChatAnswerInput, ref: ChatRunRef = {}): Promise<ChatDetailResponse> { return this.post(id, "answer", { ...input, ...ref }, CONTROL); }
  stop(id: string, ref: ChatRunRef = {}): Promise<ChatDetailResponse> { return this.post(id, "stop", ref, CONTROL); }
  retry(id: string): Promise<ChatDetailResponse> { return this.post(id, "retry", {}); }
  rename(id: string, title: string): Promise<ChatDetailResponse> { return this.post(id, "rename", { title }); }
  model(id: string, model: string | null): Promise<ChatDetailResponse> { return this.post(id, "model", { model }); }
  effort(id: string, effort: NativeBotEffort | null): Promise<ChatDetailResponse> { return this.post(id, "effort", { effort }); }

  async remove(id: string): Promise<{ schemaVersion: 1; revision: number; deleted: boolean }> {
    const { registry, uploads, files, store } = this.options;
    const { thread } = await this.detail(id);
    const { orphans, ...result } = await this.link.call<{ schemaVersion: 1; revision: number; deleted: boolean; orphans?: ChatAttachment[] }>(route(id, "delete"), {}, CONTROL);
    // 여기부터는 이 PC에 남은 것을 치우는 일이다. 채팅은 이미 지워졌으므로 실패해도 알리지 않는다.
    registry.chatRemoved(thread.adapterId, { threadId: id, targetName: thread.targetName, externalRef: thread.externalRef });
    for (const item of files.show(orphans ?? [])) if (item.path) uploads.drop(item.path);
    uploads.dropThread(id);
    try { for (const schedule of store.schedules()) if (schedule.threadId === id) store.noteSchedule(schedule.id, { threadId: null }); } catch { /* 다음 예약이 새 채팅을 연다 */ }
    return result;
  }

  async open(id: string): Promise<{ schemaVersion: 1; ok: boolean; error?: string }> {
    const { thread } = await this.detail(id);
    return { schemaVersion: 1, ...(await this.options.registry.chatOpen(thread.adapterId, { threadId: id, targetName: thread.targetName, externalRef: thread.externalRef })) };
  }

  async targets(id: string): Promise<ChatTargetsResponse> { return this.fitted(await this.link.call<ChatTargetsResponse>(route(id, "targets"))); }
  preview(id: string, input: ChatPreviewInput): Promise<ChatPreviewResponse> { return this.link.call(route(id, "preview"), this.hidden(input)); }
  async turn(id: string, input: ChatTurnInput): Promise<ChatReceipt> {
    const receipt = await persist(() => this.link.call<ChatReceipt>(route(id, "turns"), this.hidden(input)));
    return { ...receipt, detail: this.shown(receipt.detail) };
  }
  pin(id: string, input: ChatPinInput): Promise<ChatDetailResponse> { return this.post(id, "pin", input); }
  resolve(id: string, input: ChatResolveInput): Promise<ChatDetailResponse> { return this.post(id, "resolve", input, CONTROL); }

  // ── 스페이스 ──

  /** 저장소가 준 스페이스를 이 PC의 화면에 보일 꼴로: 작업 디렉토리를 이 PC의 경로로 풀고, 지금 쓸 수 있는지 살펴 붙인다. */
  private otherFolder(path: string) { return path.startsWith(DEVICE_PATH) && !path.startsWith(`${DEVICE_PATH}${this.link.deviceId}/`); }

  private placed<T extends { workDir: string | null; workDirIssue?: WorkDirIssue }>(space: T): T {
    if (!space.workDir || this.otherFolder(space.workDir)) return space;
    const check = openWorkDir(this.options.files, space.workDir), workDir = this.options.files.showPath(space.workDir);
    return check.ok ? { ...space, workDir } : { ...space, workDir, workDirIssue: { kind: check.kind, message: check.message } };
  }

  private spaced(response: ChatSpaceResponse): ChatSpaceResponse { return { ...response, space: this.placed(response.space) }; }

  /** 화면에서 고른 폴더를 저장소에 둘 꼴로 바꾼다. 없거나 열 수 없는 폴더는 받지 않는다. 저장소에는 경로 대신 이 PC만 푸는 참조와 폴더 이름을 둔다. */
  private stored(workDir: string | null | undefined): { workDir?: string | null; workDirName?: string | null } {
    if (workDir === undefined) return {};
    if (workDir === null) return { workDir: null, workDirName: null };
    if (workDir.startsWith(DEVICE_PATH)) throw workDirUnusable("unknown", "이 PC에서 알 수 없는 폴더입니다. 작업 디렉토리를 다시 골라 주세요.");
    const check = probeWorkDir(workDir);
    if (!check.ok) throw workDirUnusable(check.kind, check.message);
    return { workDir: this.options.files.hidePath(workDir), workDirName: spaceFolderName(workDir) };
  }

  /** 스페이스의 봇 목록에 이 PC만 아는 사정을 더한다: 작업 디렉토리를 쓸 수 없거나, 그 폴더에서 일할 수 없는 봇·에이전트는 고를 수 없게 한다. */
  private fitted(response: ChatTargetsResponse): ChatTargetsResponse {
    const { space, bots } = response;
    if (!space?.workDir || this.otherFolder(space.workDir)) return response;
    const check = openWorkDir(this.options.files, space.workDir);
    return {
      ...response, space: this.placed(space),
      ...(bots ? { bots: bots.map((bot) => {
        if (!check.ok) return bot.available ? { ...bot, available: false, reason: check.message } : bot;
        const known = this.options.store.bot(bot.botId);
        if (!known) return bot;
        const fit = fitWorkDir(known, check.path);
        if (fit.ok) return bot;
        const choices = bot.choices.map(choice => choice.available ? { ...choice, available: false, reason: fit.message } : choice);
        return { ...bot, choices, available: false, reason: bot.reason ?? fit.message };
      }) } : {}),
    };
  }

  /** 화면이 자른 그림을 작은 WebP로 다시 만들어 저장소에 넘긴다. 원본과 메타데이터는 남기지 않는다. */
  private async pictured(image: string | null | undefined): Promise<{ image?: string | null }> {
    if (image === undefined) return {};
    const bytes = await decodeProfile(image, SPACE_IMAGE_SIZE);
    return { image: bytes && Buffer.from(bytes).toString("base64") };
  }

  async spaces(): Promise<ChatSpacesResponse> {
    const response = await this.link.read<ChatSpacesResponse>(SPACES);
    return { ...response, items: response.items.map((space) => this.placed(space)) };
  }

  /** 스페이스의 번호를 여기서 정한다. 응답을 잃어 다시 보내도 스페이스가 둘 생기지 않는다. */
  async createSpace(input: ChatSpaceInput): Promise<ChatSpaceResponse> {
    const body = { ...input, id: input.id ?? `spc_${randomUUID().replaceAll("-", "")}`, ...this.stored(input.workDir), ...await this.pictured(input.image) };
    if (input.bots.length) await this.options.sync?.().catch(() => { /* 저장소에 닿지 못하면 아래에서 알린다 */ });
    return this.spaced(await persist(() => this.link.call<ChatSpaceResponse>(SPACES, body)));
  }

  async updateSpace(id: string, patch: ChatSpacePatch): Promise<ChatSpaceResponse> {
    const body = { ...patch, ...this.stored(patch.workDir), ...await this.pictured(patch.image) };
    if (patch.bots?.length) await this.options.sync?.().catch(() => { /* 위와 같다 */ });
    return this.spaced(await this.link.call<ChatSpaceResponse>(spaceRoute(id), body));
  }

  spaceImage(id: string): Promise<ChatSpaceImage> { return this.link.call(spaceRoute(id, "image")); }
  removeSpace(id: string): Promise<ChatSpaceDeleted> { return this.link.call(spaceRoute(id, "delete"), {}); }
  async spaceTargets(id: string): Promise<ChatTargetsResponse> { return this.fitted(await this.link.call<ChatTargetsResponse>(spaceRoute(id, "targets"))); }
  move(id: string, input: ChatSpaceMove): Promise<ChatDetailResponse> { return this.post(id, "space", input); }

  // ── 대화방 ──

  /** 저장소가 준 방을 이 PC의 화면에 보일 꼴로: 스페이스의 작업 디렉토리와 첨부의 경로를 이 PC의 것으로 푼다. */
  private roomed(room: ChatRoom): ChatRoom { return room.space ? { ...room, space: this.placed(room.space) } : room; }
  private housed(detail: ChatRoomDetail): ChatRoomDetail {
    return { ...detail, room: this.roomed(detail.room), messages: detail.messages.map((message) => (message.attachments.some((item) => item.path) ? { ...message, attachments: this.options.files.show(message.attachments) } : message)) };
  }

  async rooms(): Promise<ChatRoomsResponse> {
    const response = await this.link.read<ChatRoomsResponse>(ROOMS);
    return { ...response, items: response.items.map((room) => this.roomed(room)) };
  }

  async room(id: string): Promise<ChatRoomDetail> { return this.housed(await this.link.read<ChatRoomDetail>(roomRoute(id))); }

  /** 방의 번호를 여기서 정한다. 응답을 잃어 다시 보내도 방이 둘 생기지 않는다. */
  async createRoom(input: ChatRoomInput): Promise<ChatRoomDetail> {
    await this.options.sync?.().catch(() => { /* 저장소에 닿지 못하면 아래에서 알린다 */ });
    const body = { ...input, id: input.id ?? `room_${randomUUID().replaceAll("-", "")}` };
    return this.housed(await persist(() => this.link.call<ChatRoomDetail>(ROOMS, body)));
  }

  async updateRoom(id: string, patch: ChatRoomPatch): Promise<ChatRoomDetail> {
    if (patch.bots?.length || patch.hostBotId) await this.options.sync?.().catch(() => { /* 위와 같다 */ });
    const detail = await this.link.call<ChatRoomDetail>(roomRoute(id), patch);
    if (this.options.botsDirectory && (patch.spaceId !== undefined || patch.name !== undefined)) try { moveRoomPlaces(this.options.botsDirectory, detail.room); } catch { /* 다음 차례를 띄울 때 다시 갖춘다 */ }
    return this.housed(detail);
  }

  async removeRoom(id: string): Promise<ChatRoomDeleted> {
    const { orphans, ...result } = await this.link.call<ChatRoomDeleted>(roomRoute(id, "delete"), {}, { timeoutMs: 60_000 });
    // 방은 이미 지워졌다. 이 PC에 남은 올린 파일을 치우는 일은 실패해도 알리지 않는다.
    for (const item of this.options.files.show(orphans ?? [])) if (item.path) this.options.uploads.drop(item.path);
    if (this.options.botsDirectory) removeRoomPlaces(this.options.botsDirectory, id);
    return result;
  }

  /** 답하는 중인 봇에게는 말을 더하므로 그 PC의 확인을 기다린다(멈추기·허락과 같은 시간). */
  async roomSay(id: string, input: ChatRoomSay): Promise<ChatRoomDetail> {
    await this.options.sync?.().catch(() => { /* 위와 같다 */ });
    const body = this.hidden(input);
    return this.housed(await persist(() => this.link.call<ChatRoomDetail>(roomRoute(id, "messages"), body, CONTROL)));
  }

  async openAgenda(id: string, input: ChatRoomAgendaOpen): Promise<ChatRoomDetail> { return this.housed(await this.link.call<ChatRoomDetail>(roomRoute(id, "agendas"), input)); }
  async closeAgenda(id: string, agendaId: string, input: ChatRoomAgendaClose): Promise<ChatRoomDetail> { return this.housed(await this.link.call<ChatRoomDetail>(roomRoute(id, `agendas/${encodeURIComponent(agendaId)}/close`), input)); }
  /** 이 PC의 방에서 찾는다(방 목록과 같다). */
  roomLinks(of: ChatRoomUnlink | null): Promise<ChatRoomLinksResponse> { return this.link.read(`${ROOMS}/links${of ? `?${new URLSearchParams({ ...of })}` : ""}`); }
  async addRoomLink(id: string, agendaId: string, input: ChatRoomLinkInput): Promise<ChatRoomDetail> { return this.housed(await this.link.call<ChatRoomDetail>(roomRoute(id, `agendas/${encodeURIComponent(agendaId)}/links`), input)); }
  async removeRoomLink(id: string, agendaId: string, input: ChatRoomUnlink): Promise<ChatRoomDetail> { return this.housed(await this.link.call<ChatRoomDetail>(roomRoute(id, `agendas/${encodeURIComponent(agendaId)}/links/remove`), input)); }
  async addRule(id: string, input: ChatRoomRuleInput): Promise<ChatRoomDetail> { return this.housed(await this.link.call<ChatRoomDetail>(roomRoute(id, "rules"), input)); }
  async updateRule(id: string, ruleId: string, patch: ChatRoomRulePatch): Promise<ChatRoomDetail> { return this.housed(await this.link.call<ChatRoomDetail>(roomRoute(id, `rules/${encodeURIComponent(ruleId)}`), patch)); }
  async removeRule(id: string, ruleId: string, input: ChatRoomRuleDrop): Promise<ChatRoomDetail> { return this.housed(await this.link.call<ChatRoomDetail>(roomRoute(id, `rules/${encodeURIComponent(ruleId)}/delete`), input)); }
  roomSelf(input: ChatRoomSelf): Promise<ChatRoomSelfResponse> { return this.link.call(`${ROOMS}/self`, input); }

  upload(input: ChatUploadInput) { return this.options.uploads.save(input); }
  uploaded(id: string) { return this.options.uploads.find(id); }
}
