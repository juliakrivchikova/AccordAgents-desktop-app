import { createHash } from "node:crypto";
import type { StorageService } from "../main/services/storage";
import {
  CROSS_CHAT_CHAIN_MAX, CROSS_CHAT_NEW_CHATS_PER_HOUR, CROSS_CHAT_NEW_CHAT_DEPTH, CROSS_CHAT_TEXT_MAX_CHARS, CROSS_CHAT_WAKES_PER_HOUR,
  crossChatOfMessage, type CrossChatDelivered, type CrossChatErrorCode, type CrossChatNotice, type CrossChatResult, type HubCrossChatRequest
} from "../shared/crossChat";
import { isChatProviderKind } from "../shared/chatProviders";
import { normalizeManualChatTitle } from "../shared/chatTitles";
import type { HubDevice } from "../shared/hubProtocol";
import type { ChatMessage, ChatParticipant } from "../shared/types";
import { memberAskRight } from "./hubMachineScope";
import { homeDeviceOf } from "./hubOps/chatRecords";
import { NOTICE_EXISTS, NOTICE_REMOVED } from "./hubOps/constants";
import { SERVER_CHAT_EXISTS, type ServerChatStart } from "./hubOps/serverChats";
import { memberActorOf, type MemberActor } from "./memberActor";
import { quote } from "./memoryRows";
import { seededId } from "./seededId";
import { normalizeHandle } from "./taskMembers";

/** The server's chats, where messages and new chats are written (HubOps). */
export interface CrossChatWriter {
  writeServerNotice(conversationId: string, message: ChatMessage, participantId: string): Promise<{ seq: number } | { refused: string }>;
  startServerChat(device: HubDevice, asked: ServerChatStart): Promise<{ seq: number } | { refused: string }>;
}

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CHAT_ID = /^[A-Za-z0-9-]{8,64}$/;
const HOUR_MS = 60 * 60_000;
/** Answers kept for a request sent again; after a day the ids it would
 *  write (seededId) still keep it from being written twice. */
const KEPT_MS = 24 * HOUR_MS;

type MessageRequest = Extract<HubCrossChatRequest, { action: "message" }>;
type CreateRequest = Extract<HubCrossChatRequest, { action: "create" }>;

interface TargetChat {
  title: string;
  project: string;
  participants: ChatParticipant[];
  mainSessionId?: string;
  archived: boolean;
}

/** What woke the member for the turn it asks in, from the server's copy. */
interface Trigger {
  role?: string;
  notice?: CrossChatNotice;
}

/**
 * Messages between the chats of a project, and chats main sessions start, on
 * the User's server (shared/crossChat.ts). Who asks and what it may reach
 * are read from the server's own copy of both chats. A message is a notice
 * the server writes into the other chat with the turn that wakes its member
 * there, as a task's comment is, so members on the computer and on cloud
 * machines are reached the same way; an ordinary reply in that chat wakes
 * nobody here. Members answering each other stop after CROSS_CHAT_CHAIN_MAX,
 * and one wakes another at most CROSS_CHAT_WAKES_PER_HOUR an hour; a limit
 * is an answer to the sender, never a message lost in silence.
 */
export class HubCrossChat {
  private ready?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private connected?: () => ReadonlySet<string>;

  constructor(
    private readonly storage: StorageService,
    private readonly chats: CrossChatWriter,
    private readonly log: (event: string, payload: Record<string, unknown>) => void = () => undefined,
    private readonly now: () => Date = () => new Date()
  ) {}

  /** The devices connected to the server now, so a sender hears that its
   *  message waits for one that is not. */
  useConnected(devices: () => ReadonlySet<string>): void {
    this.connected = devices;
  }

  /** One request from a device on the roster. */
  async handle(device: HubDevice, raw: unknown): Promise<CrossChatResult<CrossChatDelivered>> {
    const request = raw as HubCrossChatRequest | undefined;
    if (!request || typeof request !== "object" || (request.action !== "message" && request.action !== "create")) return refused("invalid_request", "Unknown request between chats.");
    if (device.role === "phone") return refused("access_denied", "Only a chat's members write to other chats.");
    if (typeof request.requestId !== "string" || !REQUEST_ID.test(request.requestId)) return refused("invalid_request", "requestId is letters, digits and .:_- only.");
    if (typeof request.text !== "string" || !request.text.trim()) return refused("invalid_request", "The message has no text.");
    if (request.text.includes("\u0000")) return refused("invalid_request", "The message has a character that cannot be sent (NUL).");
    if (request.text.length > CROSS_CHAT_TEXT_MAX_CHARS) return refused("invalid_request", `A message to another chat is at most ${CROSS_CHAT_TEXT_MAX_CHARS} characters; this one has ${request.text.length}.`);
    const run = this.queue.then(() => this.answered(device, request));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async answered(device: HubDevice, request: HubCrossChatRequest): Promise<CrossChatResult<CrossChatDelivered>> {
    await this.init();
    const actor = await memberActorOf(this.storage, device, request, { request: "A message to another chat", does: "writes to other chats" });
    if ("code" in actor) return { ok: false, error: actor };
    const started = Date.now();
    const key = createHash("sha256").update([device.deviceId, actor.conversationId, actor.participantId, request.requestId].join("\n")).digest("hex").slice(0, 32);
    const hash = createHash("sha256").update(JSON.stringify(request.action === "message"
      ? ["message", request.chatId, request.member ?? null, request.text] : ["create", request.title, request.text])).digest("hex").slice(0, 32);
    await this.run(`delete from hub_cross_chat_sends where at <= ${quote(new Date(this.now().getTime() - KEPT_MS).toISOString())};`);
    // The same request again (its answer was lost): it is there already.
    const earlier = (await this.query<{ hash: string; answerJson: string }>(`select request_hash as hash, answer_json as answerJson from hub_cross_chat_sends
      where request_key = ${quote(key)};`))[0];
    if (earlier) {
      return earlier.hash === hash ? { ok: true, value: JSON.parse(earlier.answerJson) as CrossChatDelivered }
        : refused("invalid_request", "This requestId was already used for something else; send a new one or none.");
    }
    const trigger = await this.triggerOf(actor, request.triggerMessageId);
    // A turn an answer of this chat's member resumed goes on with the
    // message from another chat that began it.
    const root = await this.triggerOf(actor, request.chainRootId);
    const chain = Math.max(trigger.notice?.chain ?? 0, root.notice?.chain ?? 0) + 1;
    const result = chain > CROSS_CHAT_CHAIN_MAX
      ? refused("limit", `Not sent: ${CROSS_CHAT_CHAIN_MAX} messages between chats already woke members one after another in this exchange. Finish it here, or ask User.`)
      : request.action === "message" ? await this.message(actor, request, key, chain) : await this.create(device, actor, request, key, chain, [trigger.role, root.role]);
    this.log("hub.cross-chat", {
      action: request.action, from: actor.conversationId, ...(result.ok ? { to: result.value.chatId } : { refused: result.error.code }), chain, ms: Date.now() - started
    });
    if (result.ok) {
      const to = result.value;
      await this.run(`insert or ignore into hub_cross_chat_sends(request_key, request_hash, kind, from_chat, from_member, to_chat, to_member, at, answer_json) values (
        ${quote(key)}, ${quote(hash)}, ${quote(request.action)}, ${quote(actor.conversationId)}, ${quote(actor.participantId)}, ${quote(to.chatId)},
        ${quote(normalizeHandle(to.member))}, ${quote(this.now().toISOString())}, ${quote(JSON.stringify(to))});`);
    }
    return result;
  }

  private async message(actor: MemberActor, request: MessageRequest, key: string, chain: number): Promise<CrossChatResult<CrossChatDelivered>> {
    if (typeof request.chatId !== "string" || !CHAT_ID.test(request.chatId)) return refused("invalid_request", "chatId names the other chat by its id (app_chat_search finds chats of this project).");
    if (request.member !== undefined && typeof request.member !== "string") return refused("invalid_request", "member is the handle of a member of that chat.");
    if (request.chatId === actor.conversationId) return refused("invalid_request", "That is this chat: ask its members with app_chat_request_participants.");
    const refusal = await this.askRefusal(actor);
    if (refusal) return refusal;
    const chat = await this.chatOf(request.chatId);
    if (!chat) {
      return refused("not_found", await this.storage.conversationTombstones().isDeleted(request.chatId) ? "Not delivered: User deleted that chat." : "Not delivered: there is no such chat.");
    }
    if (chat.project !== actor.project) return refused("access_denied", "Not delivered: that chat is in another project. A member writes only to the chats of its own project.");
    if (chat.archived) return refused("not_delivered", `Not delivered: “${chat.title}” is archived.`);
    const handle = request.member === undefined ? undefined : normalizeHandle(request.member);
    const member = chat.participants.find((item) => handle ? normalizeHandle(item?.handle ?? "") === handle : item?.id === chat.mainSessionId);
    if (!member) {
      const names = chat.participants.map((item) => `@${normalizeHandle(item?.handle ?? "")}`).join(", ") || "none";
      return refused("not_found", `Not delivered: ${handle ? `@${handle} is not in “${chat.title}”` : `“${chat.title}” has no main session, so name its member`}. Its members: ${names}.`);
    }
    const to = normalizeHandle(member.handle);
    const sent = await this.sentSince(actor, `kind = 'message' and to_chat = ${quote(request.chatId)} and to_member = ${quote(to)}`);
    if (sent >= CROSS_CHAT_WAKES_PER_HOUR) {
      return refused("limit", `Not delivered: you already wrote to @${to} in “${chat.title}” ${CROSS_CHAT_WAKES_PER_HOUR} times in the last hour, as often as a member may.`);
    }
    return this.deliver(actor, { chatId: request.chatId, chatTitle: chat.title, member }, request.text, key, { chain });
  }

  /** A member writes to other chats as far as it may ask the members of its
   *  own: under "ask" User approves each request on a card in its chat, which
   *  a message to another chat has none of. */
  private async askRefusal(actor: MemberActor): Promise<{ ok: false; error: { code: CrossChatErrorCode; message: string } } | undefined> {
    const own = await this.chatOf(actor.conversationId);
    const sender = own?.participants.find((item) => item?.id === actor.participantId);
    const right = sender ? memberAskRight(sender, own!.participants, own!.mainSessionId) : "deny";
    if (right === "allow") return undefined;
    return refused("access_denied", right === "deny" ? `Not sent: User turned off requests to members for ${actor.by}.`
      : `Not sent: User approves each request of ${actor.by} to members, and a message to another chat has no card for that. ${sender!.id === own!.mainSessionId
        ? "User can let you write there with Request members: Allow." : "Ask your chat's main session to write there."}`);
  }

  private async create(device: HubDevice, actor: MemberActor, request: CreateRequest, key: string, chain: number, askedBy: Array<string | undefined>): Promise<CrossChatResult<CrossChatDelivered>> {
    if (typeof request.title !== "string" || !request.title.trim()) return refused("invalid_request", "A new chat needs a title.");
    const mainSession = request.mainSession as ChatParticipant | undefined;
    if (!mainSession || typeof mainSession !== "object" || typeof mainSession.id !== "string" || !CHAT_ID.test(mainSession.id) ||
      typeof mainSession.handle !== "string" || !normalizeHandle(mainSession.handle) || !isChatProviderKind(mainSession.kind)) {
      return refused("invalid_request", "A new chat needs its main session.");
    }
    if (await this.sentSince(actor, "kind = 'create'") >= CROSS_CHAT_NEW_CHATS_PER_HOUR) {
      return refused("limit", `No chat was started: you already started ${CROSS_CHAT_NEW_CHATS_PER_HOUR} in the last hour, as many as a member may.`);
    }
    // What the User or her scheduled task asks for starts the row anew.
    const newChatDepth = askedBy.some((role) => role === "user" || role === "script") ? 1 : (await this.depthOf(actor.conversationId)) + 1;
    if (newChatDepth > CROSS_CHAT_NEW_CHAT_DEPTH) {
      return refused("limit", `No chat was started: ${CROSS_CHAT_NEW_CHAT_DEPTH} chats already started one another in a row. Do the work here, or ask User.`);
    }
    const title = normalizeManualChatTitle(request.title);
    // The same each time this request is sent: a chat whose first message
    // was cut short gets it, never a second chat.
    const chatId = seededId(`new-chat\n${key}`);
    const made = await this.chats.startServerChat(device, {
      chatId, title, text: request.text, mainSession, from: { conversationId: actor.conversationId, participantId: actor.participantId }
    });
    if ("refused" in made && made.refused !== SERVER_CHAT_EXISTS) return refused("not_delivered", `No chat was started: ${made.refused}`);
    const chat = await this.chatOf(chatId);
    const member = chat?.participants.find((item) => item.id === chat.mainSessionId);
    if (!chat || !member) return refused("not_delivered", "The chat was started, but its main session is no longer in it.");
    return this.deliver(actor, { chatId, chatTitle: chat.title, member }, request.text, key, { chain, newChatDepth });
  }

  /** Writes the message into the chat with the turn that wakes its member. */
  private async deliver(
    actor: MemberActor,
    to: { chatId: string; chatTitle: string; member: ChatParticipant },
    text: string,
    key: string,
    row: Pick<CrossChatNotice, "chain" | "newChatDepth">
  ): Promise<CrossChatResult<CrossChatDelivered>> {
    const [participantId, handle] = [to.member.id, normalizeHandle(to.member.handle)];
    const fromChatTitle = (await this.chatOf(actor.conversationId))?.title;
    const notice: CrossChatNotice = {
      participantId, by: actor.by, fromParticipantId: actor.participantId, fromChatId: actor.conversationId,
      ...(fromChatTitle ? { fromChatTitle } : {}), text, ...row
    };
    const messageId = seededId(`cross-chat\n${key}`);
    const outcome = await this.chats.writeServerNotice(to.chatId, {
      id: messageId, role: "system", content: crossChatText(notice), createdAt: this.now().toISOString(), status: "done",
      metadata: { crossChat: notice, askedParticipantIds: [participantId] }
    }, participantId);
    if ("refused" in outcome && outcome.refused !== NOTICE_EXISTS && outcome.refused !== NOTICE_REMOVED) {
      return refused("not_delivered", `Not delivered to @${handle} in “${to.chatTitle}”: ${outcome.refused}.`);
    }
    const waitsFor = await this.waitsFor(to.member);
    return { ok: true, value: { chatId: to.chatId, chatTitle: to.chatTitle, member: `@${handle}`, messageId, ...(waitsFor ? { waitsFor } : {}) } };
  }

  private async waitsFor(member: ChatParticipant): Promise<CrossChatDelivered["waitsFor"]> {
    const connected = this.connected?.();
    const deviceId = connected && homeDeviceOf(member, await this.storage.hub().devices());
    return !connected || (deviceId && connected.has(deviceId)) ? undefined : member.homeMachineId ? "machine" : "computer";
  }

  private async triggerOf(actor: MemberActor, messageId: unknown): Promise<Trigger> {
    if (typeof messageId !== "string" || !messageId || messageId.length > 200) return {};
    const rows = await this.query<{ payload: string }>(`select json_object('role', json_extract(payload_json, '$.role'), 'metadata', json_object(
      'serverWriter', json_extract(payload_json, '$.metadata.serverWriter'), 'crossChat', json_extract(payload_json, '$.metadata.crossChat'))) as payload
      from conversation_messages where conversation_id = ${quote(actor.conversationId)} and message_id = ${quote(messageId)};`);
    if (!rows[0]) return {};
    const message = JSON.parse(rows[0].payload) as { role?: string; metadata?: { serverWriter?: unknown; crossChat?: unknown } };
    const notice = crossChatOfMessage(message);
    return { ...(message.role ? { role: message.role } : {}), ...(notice ? { notice } : {}) };
  }

  /** How many chats in a row started one another up to this one: none for a
   *  chat the User made. */
  private async depthOf(conversationId: string): Promise<number> {
    const rows = await this.query<{ depth: number | null }>(`select max(json_extract(payload_json, '$.metadata.crossChat.newChatDepth')) as depth
      from conversation_messages where conversation_id = ${quote(conversationId)};`);
    return Number(rows[0]?.depth ?? 0);
  }

  private async sentSince(actor: MemberActor, where: string): Promise<number> {
    const rows = await this.query<{ n: number }>(`select count(*) as n from hub_cross_chat_sends where from_chat = ${quote(actor.conversationId)}
      and from_member = ${quote(actor.participantId)} and at > ${quote(new Date(this.now().getTime() - HOUR_MS).toISOString())} and ${where};`);
    return Number(rows[0]?.n ?? 0);
  }

  private async chatOf(conversationId: string): Promise<TargetChat | undefined> {
    const access = await this.storage.conversationAccess(conversationId);
    if (!access || access.kind !== "chat") return undefined;
    const row = (await this.query<{ title: string | null; archived: number | null }>(`select title,
      json_extract(coalesce(nullif(body_json, ''), payload_json), '$.metadata.archived') as archived from conversations where id = ${quote(conversationId)};`))[0];
    return {
      title: row?.title ?? "", project: (access.repoPath ?? "").trim(), participants: access.participants as ChatParticipant[],
      ...(access.mainSessionParticipantId ? { mainSessionId: access.mainSessionParticipantId } : {}), archived: Number(row?.archived ?? 0) === 1
    };
  }

  private init(): Promise<void> {
    this.ready ??= this.run(`create table if not exists hub_cross_chat_sends (request_key text primary key, request_hash text not null, kind text not null,
        from_chat text not null, from_member text not null, to_chat text not null, to_member text not null, at text not null, answer_json text not null);
      create index if not exists hub_cross_chat_sends_from on hub_cross_chat_sends(from_chat, from_member, at);`).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  private query<T>(sql: string): Promise<T[]> {
    return this.storage.sqlExecutor().queryJson<T>(sql);
  }

  private run(sql: string): Promise<void> {
    return this.storage.sqlExecutor().runSql(sql);
  }
}

/** The message's words in the member's chat (and its prompt on a program
 *  from before these messages, which gives it as an app event). */
export function crossChatText(notice: CrossChatNotice): string {
  const from = `${notice.by}${notice.fromChatTitle ? ` in chat "${notice.fromChatTitle}"` : " in another chat"} (chatId ${notice.fromChatId})`;
  return [
    notice.newChatDepth ? `${from} started this chat with this message:` : `${from} wrote:`,
    "",
    notice.text,
    "",
    `If it needs an answer from you, answer with app_chat_message_member (chatId ${notice.fromChatId}, member ${notice.by}); do not write only to acknowledge. Your reply in this chat does not reach it.`
  ].join("\n");
}

function refused(code: CrossChatErrorCode, message: string): { ok: false; error: { code: CrossChatErrorCode; message: string } } {
  return { ok: false, error: { code, message } };
}
