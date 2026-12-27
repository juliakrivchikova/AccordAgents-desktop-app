import { randomUUID } from "node:crypto";
import type {
  ChatAppToolApproval, ChatParticipant, ChatParticipantChangeRequest, ChatParticipantInput, ChatParticipantRequestPermission, ChatProviderKind,
  ChatRosterChangeParticipantInput, Conversation
} from "../../../../shared/types";
import { clampChatAgentAccess, effectiveChatAgentPermissionsForProvider, normalizeChatAgentMode, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { APP_CHAT_MESSAGE_MEMBER_TOOL } from "../../../../shared/appMcpToolContracts";
import { inCliOwnMode } from "../../../../shared/chatAccessModes";
import { runsOnThisComputerOnly } from "../../../../shared/chatParticipantHome";
import { isChatProviderKind } from "../../../../shared/chatProviders";
import { normalizeManualChatTitle } from "../../../../shared/chatTitles";
import { agentReadinessReason, CLI_PROVIDER_SETUP, readinessForProvider } from "../../../../shared/cliReadiness";
import {
  CROSS_CHAT_TEXT_MAX_CHARS, type CrossChatDelivered, type CrossChatErrorCode, type CrossChatResult, type HubCrossChatRequest
} from "../../../../shared/crossChat";
import { isMainSessionParticipant, MAIN_SESSION_HANDLE, MAIN_SESSION_ROLE_ID } from "../../../../shared/mainSession";
import { normalizeChatReasoningEffort } from "../../../../shared/reasoningEffort";
import type { MemberPlace } from "../../../../shared/subagentReadiness";
import { APP_PARTICIPANTS_REQUEST_CHANGE_TOOL } from "../../appMcp";
import { chatAppToolApprovals, raisePendingCard, upsertAppToolApproval } from "../approvals/approvalRecords";
import type { ChatDependencies } from "../dependencies";
import { assertParticipantProvidersReady, chatParticipants } from "../members/identity";
import { readySubagentKinds } from "../members/subagentList";
import type { ChatModules } from "../modules";
import type { ChatAppMcpActor } from "../types";
import { namedOtherPlace, pendingDelegation, placeLabel } from "./memberPlaces";

/** The one way to other chats: the User's server (ServerChatLink.crossChat). */
export interface CrossChatServerAccess {
  crossChat(request: HubCrossChatRequest): Promise<CrossChatResult<CrossChatDelivered>>;
}

interface NewChatInput {
  title: string;
  text: string;
  kind?: ChatProviderKind;
  model?: string;
  reasoningEffort?: string;
  place?: string;
  reason?: string;
  requestId: string;
}

type Refusal = { ok: false; error: { code: CrossChatErrorCode | "not_allowed" | "unknown_place" | "provider_unavailable"; message: string }; requestId?: string };
type NewMainSession = ChatParticipantInput & { kind: ChatProviderKind };

/** How long after a call the server did not answer it is sent again, for a
 *  chat User approved already (the same request, so never a second chat).
 *  Not answered then either, it waits for the next link to the server. */
const APPROVED_RETRY_MS: readonly number[] = [2_000, 10_000];

/**
 * Members write to members of other chats of the project and main sessions
 * start chats there (docs/cross-chat-messages.md). The User's server writes
 * both; here a new chat's main session is made as the main session's new
 * member is: on its CLI, model, mode and place unless it names others, with
 * nothing beyond its rights, and by User's card in another place or under
 * its Manage members "ask".
 */
export class CrossChat {
  private access?: () => CrossChatServerAccess | undefined;
  /** Chats with an approved new chat not started yet, once read at a start. */
  private queuedIn?: Promise<Set<string>>;
  private readonly approvedRetryMs = APPROVED_RETRY_MS;
  /** Cards whose chat is being started now. */
  private readonly starting = new Set<string>();

  constructor(
    private readonly chat: Pick<ChatModules, "agentEnvironment" | "creation" | "delegation" | "host" | "permissionRequests" | "remoteTurns" | "store">,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "settings" | "storage">
  ) {}

  setAccess(access: () => CrossChatServerAccess | undefined): void {
    this.access = access;
  }

  /** `app_chat_message_member` and `app_chat_create`. */
  toolFromApp(actor: ChatAppMcpActor, toolName: string, raw: unknown): Promise<unknown> {
    const args = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    return toolName === APP_CHAT_MESSAGE_MEMBER_TOOL ? this.messageMember(actor, args) : this.startChat(actor, args);
  }

  private async messageMember(actor: ChatAppMcpActor, args: Record<string, unknown>): Promise<unknown> {
    const requestId = text(args.requestId) ?? randomUUID();
    const member = text(args.member);
    const result = await this.ask({
      action: "message", conversationId: actor.conversationId, participantId: actor.participantId, requestId, chatId: text(args.chatId) ?? "",
      ...(member ? { member } : {}), text: typeof args.text === "string" ? args.text : "", ...rowOf(actor)
    });
    if (!result.ok) return withRequestId(result, requestId);
    const { chatId, chatTitle, member: to, waitsFor } = result.value;
    return { ok: true, delivered: !waitsFor, chatId, chatTitle, member: to, note: `The message is in “${chatTitle}” and ${waitsFor ? waitsNote(to, waitsFor) : `wakes ${to}.`} Its reply there does not come back to you unless it answers with ${APP_CHAT_MESSAGE_MEMBER_TOOL}.` };
  }

  private async startChat(actor: ChatAppMcpActor, args: Record<string, unknown>): Promise<unknown> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const caller = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
    if (!caller) return refuse("access_denied", "You are no longer in this chat.");
    this.chat.host.assertOwnsParticipant(caller);
    if (!isMainSessionParticipant(conversation.metadata, caller.id)) return refuse("not_allowed", "Only a chat's main session starts new chats; ask it to.");
    const input = newChatInput(args);
    if ("ok" in input) return input;
    const waiting = chatAppToolApprovals(conversation).find((approval) => approval.status === "pending" &&
      (approval.request as Partial<ChatParticipantChangeRequest>).newChat?.requestId === input.requestId);
    if (waiting) return { ok: true, status: "pending_user_approval", approvalId: waiting.id, note: PENDING_CHAT_NOTE };
    const manage = await this.chat.permissionRequests.manageRolesParticipantsPermissionForParticipant(caller);
    if (manage === "deny") return refuse("not_allowed", `User turned off adding members for @${caller.handle}, and new chats with it.`);
    const place = input.place ? namedOtherPlace(caller, await this.chat.delegation.memberPlaces(), input.place) : undefined;
    if (place && "unknown" in place) return refuse("unknown_place", place.unknown);
    const made = await this.newMainSession(conversation, caller, manage, input, place);
    if ("ok" in made) return made;
    if (place || manage === "ask") return this.askForChat(conversation, caller, made, input, actor, place);
    const result = await this.start(conversation, caller.id, made, input, actor);
    if (!result.ok) return withRequestId(result, input.requestId);
    const { chatId, chatTitle, member } = result.value;
    return { ok: true, chatId, title: chatTitle, mainSession: member, kind: made.kind, model: made.model ?? null, note: `The chat is started. ${startedNote(result.value)}` };
  }

  /** The new chat's main session: the asking one's CLI, model, effort, mode
   *  and place, unless others were named; never more than its rights. */
  private async newMainSession(
    conversation: Conversation, caller: ChatParticipant, manage: ChatParticipantRequestPermission, input: NewChatInput, place: MemberPlace | undefined
  ): Promise<NewMainSession | Refusal> {
    const settings = await this.deps.settings.getPublicSettings();
    const kind = input.kind ?? caller.kind;
    const own = kind === caller.kind;
    const hostId = own ? caller.hostId : undefined;
    const model = input.model ?? (own ? caller.model : undefined);
    const label = CLI_PROVIDER_SETUP[kind].label;
    if (place?.id && runsOnThisComputerOnly({ hostId })) return refuse("provider_unavailable", `Your provider runs on User's computer only, not on ${placeLabel(place)}. Leave place out, or name another provider (kind).`);
    const agents = place ? [] : await this.chat.agentEnvironment.detectAgentsForReadiness();
    const ready = place?.ready ?? readySubagentKinds(agents, settings, { main: caller, metadata: conversation.metadata });
    if (!ready.includes(kind) && !(own && !place)) {
      return refuse("provider_unavailable", place ? `${label} is not ready on ${placeLabel(place)}.`
        : agentReadinessReason(readinessForProvider(kind, agents, settings.providers ?? []), label) ?? `${label} is not ready here.`);
    }
    const mode = normalizeChatAgentMode(caller.agentMode);
    const { codexPlanMode: _plan, ...ceiling } = {
      ...effectiveChatAgentPermissionsForProvider(caller.kind, mode, normalizeChatAgentPermissions(caller.permissions)), manageRolesParticipants: manage
    };
    const access = clampChatAgentAccess(kind, { agentMode: mode, permissions: ceiling }, { agentMode: mode, permissions: ceiling });
    const item: NewMainSession = {
      handle: MAIN_SESSION_HANDLE,
      roleConfigId: MAIN_SESSION_ROLE_ID,
      kind,
      model,
      reasoningEffort: normalizeChatReasoningEffort(input.reasoningEffort ?? (own && model === caller.model ? caller.reasoningEffort : undefined), kind),
      hostId,
      ...inCliOwnMode(kind, access.agentMode, access.permissions),
      homeMachineId: place ? place.id : caller.homeMachineId,
      cloudRun: place ? undefined : caller.cloudRun
    };
    try {
      assertParticipantProvidersReady([item], agents, settings.providers ?? [], settings.cliProviderHosts ?? []);
    } catch (error) {
      return refuse("provider_unavailable", error instanceof Error ? error.message : String(error));
    }
    return item;
  }

  /** User's card for a chat in another place than the main session's, or
   *  under its Manage members "ask": the card every new member gets, saying
   *  that it starts a chat. */
  private async askForChat(
    conversation: Conversation, caller: ChatParticipant, member: NewMainSession, input: NewChatInput, actor: ChatAppMcpActor, place: MemberPlace | undefined
  ): Promise<Record<string, unknown>> {
    const request: ChatParticipantChangeRequest = {
      ...(input.reason ? { reason: input.reason } : {}),
      operations: [{ type: "add_new_participant_to_chat", saveAsPreset: false, participant: member as ChatRosterChangeParticipantInput }],
      newChat: { title: input.title, text: input.text, requestId: input.requestId, from: pendingDelegation({ title: input.title }, actor).from }
    };
    const summary = `Start the chat “${input.title}”${place ? ` on ${placeLabel(place)}` : ""}`;
    const { summary: _summary, ...card } = await raisePendingCard(this.chat.store, conversation, caller, APP_PARTICIPANTS_REQUEST_CHANGE_TOOL, request, summary, "New chat");
    return { ...card, title: input.title, ...(place ? { place: place.id ? place.name : "computer" } : {}), note: PENDING_CHAT_NOTE };
  }

  /** The chats User approved here that no server confirmed yet: they are
   *  asked for again each time this device is linked to it. */
  async resumeQueued(): Promise<void> {
    for (const conversationId of [...await this.queuedChats()]) {
      await this.startQueued(conversationId).catch((error) => {
        void this.deps.debugLogs.write("chat.new-chat.resume-error", { conversationId, message: error instanceof Error ? error.message : String(error) });
      });
    }
  }

  /** Starts what User approved in this chat, each with the main session as
   *  she left it on the card, and tells the main session that asked. Until
   *  the server says how it went, the card keeps it (newChatQueued). */
  async startQueued(conversationId: string): Promise<void> {
    const conversation = await this.chat.store.requireChat(conversationId);
    const waiting = chatAppToolApprovals(conversation).filter((approval) => approval.newChatQueued);
    if (waiting.length === 0) (await this.queuedChats()).delete(conversationId);
    for (const approval of waiting) {
      if (this.starting.has(approval.id)) continue;
      this.starting.add(approval.id);
      try {
        await this.startApproved(conversation, approval);
      } finally {
        this.starting.delete(approval.id);
      }
    }
  }

  private async startApproved(conversation: Conversation, approval: ChatAppToolApproval): Promise<void> {
    const newChat = (approval.request as ChatParticipantChangeRequest).newChat!;
    let result: CrossChatResult<CrossChatDelivered>;
    try {
      result = conversation.metadata.archived === true
        ? { ok: false, error: { code: "not_delivered", message: "this chat was archived first." } }
        : await this.start(conversation, approval.requesterParticipantId, approval.newChatQueued!.mainSession as NewMainSession, newChat, newChat.from, this.approvedRetryMs);
    } catch (error) {
      result = { ok: false, error: { code: "not_delivered", message: error instanceof Error ? error.message : String(error) } };
    }
    void this.deps.debugLogs.write("chat.new-chat.approved", { conversationId: conversation.id, approvalId: approval.id, ...(result.ok ? { chatId: result.value.chatId } : { refused: result.error.code }) });
    if (!result.ok && result.error.code === "server_unavailable") {
      (await this.queuedChats()).add(conversation.id);
      return;
    }
    await this.chat.delegation.tellMain(conversation.id, approval.requesterParticipantId, newChat.from, result.ok
      ? `User approved the chat “${result.value.chatTitle}”: it is started (chatId ${result.value.chatId}). ${startedNote(result.value)}`
      : `User approved the chat “${newChat.title}”, but it was not started: ${result.error.message}`, (latest) => {
      const { newChatQueued: _started, ...settled } = chatAppToolApprovals(latest).find((item) => item.id === approval.id) ?? approval;
      upsertAppToolApproval(latest, { ...settled, updatedAt: new Date().toISOString() });
    });
  }

  private queuedChats(): Promise<Set<string>> {
    const storage = this.deps.storage as Partial<Pick<ChatDependencies["storage"], "conversationIdsWithQueuedRosterChanges">>;
    this.queuedIn ??= Promise.resolve(storage.conversationIdsWithQueuedRosterChanges?.call(storage) ?? []).then((ids) => new Set(ids)).catch((error) => {
      this.queuedIn = undefined;
      throw error;
    });
    return this.queuedIn;
  }

  /** Asks the server for the chat, with the machine its main session runs on
   *  made ready first, as before a turn asked there from this computer. */
  private async start(
    conversation: Conversation, participantId: string, member: NewMainSession,
    asked: { title: string; text: string; requestId: string }, from: { triggerMessageId?: string; chainRootId?: string }, retryAfterMs: readonly number[] = []
  ): Promise<CrossChatResult<CrossChatDelivered>> {
    const homeMachineId = await this.chat.remoteTurns.prepareNewChatPlace(member, conversation.repoPath);
    const [mainSession] = await this.chat.creation.ensureMainSessionParticipant([], undefined, { hasProject: Boolean(conversation.repoPath), requested: { ...member, homeMachineId } });
    const request: HubCrossChatRequest = {
      action: "create", conversationId: conversation.id, participantId, requestId: asked.requestId, title: asked.title, text: asked.text, mainSession: mainSession!, ...rowOf(from)
    };
    let result = await this.ask(request);
    for (const wait of retryAfterMs) {
      if (result.ok || result.error.code !== "server_unavailable") break;
      await new Promise((resolve) => setTimeout(resolve, wait).unref());
      result = await this.ask(request);
    }
    return result;
  }

  private async ask(request: HubCrossChatRequest): Promise<CrossChatResult<CrossChatDelivered>> {
    let access: CrossChatServerAccess | undefined;
    try {
      access = this.access?.();
    } catch {
      // The link to the server is still starting.
    }
    return access ? access.crossChat(request)
      : { ok: false, error: { code: "server_unavailable", message: "This device is not linked to your server yet, so nothing was sent." } };
  }
}

/** What a row of messages between chats is counted from. */
function rowOf({ triggerMessageId, chainRootId }: { triggerMessageId?: string; chainRootId?: string }): Pick<HubCrossChatRequest, "triggerMessageId" | "chainRootId"> {
  return { ...(triggerMessageId ? { triggerMessageId } : {}), ...(chainRootId ? { chainRootId } : {}) };
}

/** Sent, but the device its member runs on is not connected now. */
function waitsNote(member: string, device: "computer" | "machine"): string {
  return `waits there: ${device === "machine" ? "the machine" : "User's computer"}, where ${member} runs, is not connected now. ${member} gets it when that is back; do not send it again.`;
}

function startedNote({ member, waitsFor }: CrossChatDelivered): string {
  return `${waitsFor ? `Your message ${waitsNote(member, waitsFor)}` : `${member} there works on your message.`} ${WRITE_LATER_NOTE}`;
}

const WRITE_LATER_NOTE = `Write there later with ${APP_CHAT_MESSAGE_MEMBER_TOOL} (its chatId).`;
const PENDING_CHAT_NOTE = "Not started yet: User approves or declines it on a card. Approved, the chat is started and you are told its chatId; declined, nothing is started and you are not woken. End your turn or go on with other work; do not ask again or poll.";

function newChatInput(args: Record<string, unknown>): NewChatInput | Refusal {
  const title = text(args.title);
  const message = typeof args.message === "string" && args.message.trim() ? args.message : undefined;
  if (!title) return refuse("invalid_request", "A new chat needs a title.");
  if (!message) return refuse("invalid_request", "A new chat needs its first message: what its main session is to do.");
  if (message.length > CROSS_CHAT_TEXT_MAX_CHARS) return refuse("invalid_request", `The first message is at most ${CROSS_CHAT_TEXT_MAX_CHARS} characters; this one has ${message.length}.`);
  if (args.kind !== undefined && !isChatProviderKind(args.kind)) return refuse("invalid_request", `Unknown provider: ${String(args.kind)}.`);
  const [model, reasoningEffort, place, reason] = [text(args.model), text(args.reasoningEffort), text(args.place), text(args.reason)?.slice(0, 500)];
  return {
    title: normalizeManualChatTitle(title), text: message, requestId: text(args.requestId) ?? randomUUID(),
    ...(isChatProviderKind(args.kind) ? { kind: args.kind } : {}), ...(model ? { model } : {}), ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(place ? { place } : {}), ...(reason ? { reason } : {})
  };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function refuse(code: Refusal["error"]["code"], message: string): Refusal {
  return { ok: false, error: { code, message } };
}

/** A call the server did not answer may have reached it: the same requestId
 *  sent again finishes it instead of doing it twice. */
function withRequestId(result: Extract<CrossChatResult<never>, { ok: false }>, requestId: string): Refusal {
  return result.error.code === "server_unavailable" ? { ...result, requestId } : result;
}
