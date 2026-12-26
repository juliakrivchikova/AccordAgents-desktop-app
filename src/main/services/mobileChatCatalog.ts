import type { ChatMessage, ChatParticipant, Conversation, ConversationSummary } from "../../shared/types";
import { chatViewFor, mainSessionParticipantId } from "../../shared/mainSession";
import { chatMessageHiddenFromTimeline } from "../../shared/chatParticipantRequestThreads";
import { turnFinishedNoteOf } from "../../shared/turnFinishedNoteSource";
import { accordClosedLaunchId } from "../../shared/accordProgress";
import { serverNoticeUserText } from "../../shared/serverNotices";
import { MOBILE_CHAT_LIST_LIMIT, mobileChatGroupLabel, mobileSnippet } from "../../shared/mobileChatRow";
import type { MobileControlCard } from "../../shared/mobileControlCards";
import { chatActivityIso, chatLastMessageAt, chatNewsAtOf } from "../../shared/chatLastMessage";
import { chatWorkWaitsForUser } from "../../shared/chatWaitsForUser";
import { memberAsItRunsNow } from "../../shared/forkToNewChat";
import { memberRuntimeLine } from "../../shared/memberEffectiveRuntime";
import type { NewChatProviderOffer } from "../../shared/newChat";
import type { CliStartDefaultsByKind } from "../../shared/cliStartDefaults";
import { phoneActivityEvents, timelineEventsFromSnapshot, type MobileChatListItem, type MobileTimelinePage } from "./mobileTimeline";

export { MOBILE_CHAT_LIST_LIMIT, mobileChatGroupLabel, mobileSnippet };

/** The phone's chat list and a chat's page, built from the server's copy of
 *  the chats, so the phone shows the same thing the desktop does. */

/** The newest messages read per listed chat for its last line. */
export const MOBILE_CHAT_LIST_SNIPPET_WINDOW = 10;
/** Messages per page of a chat. */
export const MOBILE_TIMELINE_PAGE_SIZE = 80;

/** The store reads the builders need. */
export interface MobileCatalogStore {
  listConversations(): Promise<ConversationSummary[]>;
  openConversation(id: string, limit?: number, page?: { beforeMessageId?: string }): Promise<{ conversation: Conversation; messagePage: { hasMoreBefore: boolean } } | undefined>;
}

export interface MobileChatListOptions {
  /** Role labels by role config id; an unknown role shows its id. */
  roleLabels: Map<string, string>;
  /** Machine names by machine id. */
  machineNames: Map<string, string>;
  /** The CLIs the computer offers its New chat, which name each CLI's
   *  models and efforts: what a member's line names its model and effort by. */
  providers?: readonly NewChatProviderOffer[];
  /** What each machine's CLIs start on with that machine's own config (its
   *  last hello): a member there runs these defaults, not the computer's. */
  machineStart?: Record<string, CliStartDefaultsByKind>;
  /** Every card still waiting for the User in a chat, as the server holds
   *  them (its cards, Д9). The phone drops a pending card that a listed set
   *  leaves out, so it is the whole set or nothing (undefined: the phone
   *  keeps what it holds). The chat is the one the list read for its row. */
  pendingCardsFor?: (conversationId: string, conversation: Conversation | undefined) => MobileControlCard[] | undefined;
  /** A summary that cannot say whether a member is running (the server's
   *  copy) is answered from the chat's newest messages instead. */
  runningFromMessages?: boolean;
  /** Only chats this returns true for are listed (a pairing's scope). */
  include?: (summary: ConversationSummary) => boolean;
  /** The chat summaries when the caller already read them. */
  summaries?: ConversationSummary[];
  /** A chat's member turns in progress anywhere in its history, for a chat
   *  that has one (undefined otherwise). The newest messages the list reads
   *  can be all posts and replies that came after a turn started: without
   *  this the turn looked over to the phone while it was still going. */
  pendingMessagesFor?: (conversationId: string) => Promise<ChatMessage[] | undefined>;
  /** A chat's requests asked to be answered within their requester's call
   *  from its turns in progress (these message ids) on, wherever they are in
   *  its history: its work held up by her cards holds a member waiting in
   *  its call as well (membersWaitingInCall). */
  inCallRequestsFor?: (conversationId: string, turnMessageIds: readonly string[]) => Promise<ChatMessage[] | undefined>;
}

/** The chats the phone lists: the newest ones, and every pinned one however
 *  old (the phone shows them under Pinned). */
export function mobileListedChats(summaries: ConversationSummary[], include: (summary: ConversationSummary) => boolean = () => true): ConversationSummary[] {
  const chats = summaries.filter((summary) => summary.kind === "chat" && summary.archived !== true && include(summary));
  return [...chats.slice(0, MOBILE_CHAT_LIST_LIMIT), ...chats.slice(MOBILE_CHAT_LIST_LIMIT).filter((summary) => summary.pinned === true)];
}

export async function buildMobileChatList(store: MobileCatalogStore, options: MobileChatListOptions): Promise<MobileChatListItem[]> {
  const summaries = options.summaries ?? await store.listConversations();
  const listed = mobileListedChats(summaries, (summary) => options.include?.(summary) ?? true);
  const items: MobileChatListItem[] = [];
  for (const summary of listed) {
    // The list needs each chat's members and its last line, not its
    // history. Reading whole conversations here pulled the newest hundred
    // chats' messages — tens of megabytes on the User's data — through the
    // sqlite CLI on every list request, and the phone asks for the list on
    // every return to the foreground and every pull to refresh.
    const opened = await store.openConversation(summary.id, MOBILE_CHAT_LIST_SNIPPET_WINDOW);
    const conversation = opened?.conversation;
    // What is running is judged from the turns in progress as well as the
    // newest messages; the last line and the members still come from the
    // newest messages alone.
    const runState = conversation ? await withPendingMessages(conversation, options.pendingMessagesFor) : undefined;
    // The last line the User can see, not the last line stored: an internal
    // system trigger is hidden on the desktop and must not become the
    // phone's preview of the chat. When the whole window is internal, a
    // member's own words the desktop merely tidies away (a waiting status)
    // may stand in; a system trigger or a control message never does.
    const newest = conversation?.messages.slice().reverse().filter((message) => message.content.trim()) ?? [];
    // A closed Accord's line is her own view of the chat, not its news; a
    // provider switch's line is the desktop's (mobileTimeline.ts).
    const lastMessage = newest.find((message) => !chatMessageHiddenFromTimeline(conversation as Conversation, message) && !accordClosedLaunchId(message)
      && !message.metadata?.providerSwitch) ??
      newest.find((message) => message.role === "participant" && message.metadata?.hiddenFromTimeline !== true);
    const members = mobileChatMembers(conversation);
    const pendingCards = options.pendingCardsFor?.(summary.id, conversation);
    const activity = runState ? phoneActivityEvents(runState) : [];
    // A chat with a main session has two views; its own (or the default)
    // travels so the phone opens it as the desktop does.
    const mainId = conversation ? mainSessionParticipantId(conversation.metadata) : undefined;
    const running = summary.running === true ||
      (options.runningFromMessages === true && (runState?.messages ?? []).some((message) => message.role === "participant" && message.status === "pending"));
    items.push({
      id: summary.id,
      title: summary.title || "Chat",
      group: mobileChatGroupLabel(summary.repoPath),
      // A task's notice reads as its card does, without what the app tells
      // the member in it.
      snippet: mobileSnippet(lastMessage && (serverNoticeUserText(lastMessage) ?? lastMessage.content)),
      who: mobileWhoLabel(lastMessage),
      updatedAt: summary.updatedAt,
      // The time the list shows (the User, 2026-12-13): the last message,
      // not updatedAt, which every save moves.
      lastMessageAt: chatActivityIso({
        lastMessageAt: summary.lastMessageAt ?? (conversation ? chatLastMessageAt(conversation.messages) : undefined),
        createdAt: summary.createdAt
      }),
      // What turns it unread, where not every message does.
      ...(mainId && conversation ? {
        newsAt: chatNewsAtOf(conversation.metadata, conversation.messages, (message) => message) ?? summary.createdAt,
        endedSilently: conversation.messages.filter((message) => message.metadata?.nothingNew).map((message) => message.id)
      } : {}),
      running,
      participants: (summary.chatParticipants ?? [])
        .map((participant) => participant.handle.startsWith("@") ? participant.handle : `@${participant.handle}`)
        .slice(0, 4),
      ...(pendingCards ? { pendingCards } : {}),
      ...(closedAccordsOf(conversation).length ? { accordClosed: closedAccordsOf(conversation) } : {}),
      ...(summary.pinned === true ? { pinned: true, ...(summary.pinnedAt ? { pinnedAt: summary.pinnedAt } : {}) } : {}),
      // A choice card waits for the User: the server's own cards say so when
      // read whole, else the chat's messages do.
      ...((pendingCards ? pendingCards.some((card) => card.kind === "choice") : summary.waitingChoice === true) ? { waitingChoice: true } : {}),
      // Its work is all held up by her cards, by the desktop's rule: the
      // server's cards say whom they hold when read whole, else the chat's
      // summary does.
      ...(running && (pendingCards ? await workHeld(runState, pendingCards, options.inCallRequestsFor) : summary.waitsForUser === true) ? { waitsForUser: true } : {}),
      ...(activity.length ? { activity } : {}),
      ...(mainId && conversation
        ? { mainSessionParticipantId: mainId, chatView: chatViewFor(conversation.metadata) }
        : {}),
      members: members.map((participant) => ({
        id: participant.id,
        handle: participant.handle,
        mentionHandle: mobileParticipantMentionHandle(participant, members),
        displayName: mobileParticipantDisplayName(participant),
        roleLabel: options.roleLabels.get(participant.roleConfigId) ?? participant.roleConfigId,
        // What the phone resolves a draft's member with, as the desktop does.
        roleConfigId: participant.roleConfigId,
        // The title its delegation gave it: the sessions view's name for it.
        ...(typeof participant.taskTitle === "string" && participant.taskTitle.trim() ? { taskTitle: participant.taskTitle } : {}),

        kind: participant.kind,
        runtime: memberRuntimeLine(memberAsItRunsNow(participant, members.find((item) => item.id === mainId)), options.providers,
          participant.homeMachineId ? options.machineStart?.[participant.homeMachineId]?.[participant.kind] : undefined),
        ...(participant.avatarId ? { avatarId: participant.avatarId } : {}),
        ...(mobileParticipantIsAssistant(participant) ? { isAssistant: true } : {}),
        // A member that lives on a machine travels with what that machine
        // needs to run it, so the phone can ask the machine itself when the
        // desktop is closed. Local members carry nothing extra.
        ...(participant.homeMachineId
          ? {
            homeMachineId: participant.homeMachineId,
            ...(options.machineNames.get(participant.homeMachineId)
              ? { homeMachineName: options.machineNames.get(participant.homeMachineId) }
              : {}),
            participant
          }
          // A Cloud run member whose machine is not chosen yet is not local.
          : participant.cloudRun ? { cloudRun: true } : {})
      }))
    });
  }
  return items;
}

/** chatWorkWaitsForUser over the chat as this side holds it, with her
 *  server's pending cards for its approvals: what the desktop's list says. */
function workHeldByCards(runState: Conversation | undefined, pendingCards: readonly MobileControlCard[]): boolean {
  if (!runState) return false;
  return chatWorkWaitsForUser(runState, pendingCards
    .filter((card) => card.status === "pending")
    .map((card) => ({
      status: "pending" as const,
      ...(card.requesterParticipantId ? { requesterParticipantId: card.requesterParticipantId } : {}),
      ...(card.holdsTurn ? { holdsTurn: true } : {}),
      createdAt: card.createdAt
    })));
}

/** workHeldByCards, with the members waiting in their call read only when
 *  that can change it: the chat is not held already, and a card holds a turn
 *  (only such a card holds a member asked within a call). */
async function workHeld(
  runState: Conversation | undefined,
  pendingCards: readonly MobileControlCard[],
  inCallRequestsFor: MobileChatListOptions["inCallRequestsFor"]
): Promise<boolean> {
  if (workHeldByCards(runState, pendingCards)) return true;
  if (!pendingCards.some((card) => card.status === "pending" && card.holdsTurn)) return false;
  return workHeldByCards(await withInCallRequests(runState, inCallRequestsFor), pendingCards);
}

/** The chat with its requests asked to be answered within their call
 *  (inCallRequestsFor) it does not hold yet, for the rule only. */
async function withInCallRequests(
  runState: Conversation | undefined,
  inCallRequestsFor: MobileChatListOptions["inCallRequestsFor"]
): Promise<Conversation | undefined> {
  if (!runState || !inCallRequestsFor) return runState;
  const turns = runState.messages.filter((message) => message.role === "participant" && message.status === "pending").map((message) => message.id);
  if (turns.length === 0) return runState;
  const requests = await inCallRequestsFor(runState.id, turns).catch(() => undefined);
  const held = new Set(runState.messages.map((message) => message.id));
  const missing = (requests ?? []).filter((message) => !held.has(message.id));
  return missing.length === 0 ? runState : { ...runState, messages: [...runState.messages, ...missing] };
}

async function withPendingMessages(
  conversation: Conversation,
  pendingMessagesFor: MobileChatListOptions["pendingMessagesFor"]
): Promise<Conversation> {
  const pending = pendingMessagesFor ? await pendingMessagesFor(conversation.id).catch(() => undefined) : undefined;
  if (!pending || pending.length === 0) return conversation;
  const held = new Set(conversation.messages.map((message) => message.id));
  const earlier = pending.filter((message) => !held.has(message.id));
  return earlier.length === 0 ? conversation : { ...conversation, messages: [...earlier, ...conversation.messages] };
}

/** The newest page of a chat, or the page before a message the phone
 *  already holds. The cursor is the oldest stored message of the page, not
 *  the oldest visible row: a page of rows the phone does not show would
 *  otherwise be asked for again and again. */
export async function buildMobileTimelinePage(
  store: MobileCatalogStore,
  conversationId: string,
  // `prepare`: what a reader adds to the page's chat first (the server: the approvals it keeps).
  options: { beforeMessageId?: string; prepare?: (conversation: Conversation) => Promise<Conversation> } = {}
): Promise<MobileTimelinePage & { conversation?: Conversation }> {
  const opened = await store.openConversation(conversationId, MOBILE_TIMELINE_PAGE_SIZE, options.beforeMessageId
    ? { beforeMessageId: options.beforeMessageId }
    : undefined);
  if (!opened) {
    return { events: [], hasMoreBefore: false };
  }
  const conversation = options.prepare ? await options.prepare(opened.conversation) : opened.conversation;
  const oldest = conversation.messages[0];
  return {
    events: timelineEventsFromSnapshot(conversation, MOBILE_TIMELINE_PAGE_SIZE),
    hasMoreBefore: opened.messagePage.hasMoreBefore,
    ...(oldest ? { beforeMessageId: oldest.id } : {}),
    // The page itself, for a reader that needs more of it than the events
    // (the server's cards); never sent as it is.
    conversation
  };
}

export function mobileChatMembers(conversation: Conversation | undefined): ChatParticipant[] {
  const participants = conversation?.metadata.participants;
  return Array.isArray(participants)
    ? participants.filter((participant): participant is ChatParticipant => Boolean(
      participant &&
      typeof participant === "object" &&
      typeof participant.id === "string" &&
      typeof participant.handle === "string" &&
      typeof participant.roleConfigId === "string" &&
      (participant.kind === "claude-code" || participant.kind === "codex-cli" || participant.kind === "gemini-cli" || participant.kind === "grok-cli")
    ))
    : [];
}

export function mobileParticipantIsAssistant(participant: Pick<ChatParticipant, "handle" | "roleConfigId">): boolean {
  return participant.roleConfigId === "administrator" ||
    participant.handle.trim().replace(/^@/, "").toLowerCase() === "admin";
}

export function mobileParticipantMentionHandle(
  participant: Pick<ChatParticipant, "handle" | "roleConfigId">,
  participants: Array<Pick<ChatParticipant, "handle" | "roleConfigId">>
): string {
  if (!mobileParticipantIsAssistant(participant)) {
    return participant.handle;
  }
  const normalizedHandle = participant.handle.trim().replace(/^@/, "").toLowerCase();
  const assistantAliasTaken = participants.some((item) =>
    item !== participant &&
    item.handle.trim().replace(/^@/, "").toLowerCase() === "assistant" &&
    item.roleConfigId !== "administrator"
  );
  return normalizedHandle === "admin" && !assistantAliasTaken ? "assistant" : participant.handle;
}

export function mobileParticipantDisplayName(participant: Pick<ChatParticipant, "handle" | "roleConfigId">): string {
  return mobileParticipantIsAssistant(participant) ? "Chat Assistant" : `@${participant.handle}`;
}

/** The project's folder name. Split on either separator: the server reads
 *  paths the desktop wrote, whatever system that is. */

/** The Accords folded into a chat, as its copy here records them over the
 *  whole chat (the loaded page may not hold their lines). */
function closedAccordsOf(conversation: Conversation | undefined): string[] {
  const ids = conversation?.metadata?.accordClosedLaunchIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && Boolean(id)) : [];
}

export function mobileWhoLabel(message: ChatMessage | undefined): string | undefined {
  if (!message) {
    return undefined;
  }
  if (message.role === "user") {
    return "you:";
  }
  // A turn-finished note carries the member's reply's first line: the chat
  // list says it as the member's, as it says the reply.
  const finished = turnFinishedNoteOf(message);
  if (finished?.participantLabel) {
    return `${finished.participantLabel.replace(/^@/, "")}:`;
  }
  if (message.participantLabel) {
    return `${message.participantLabel.replace(/^@/, "")}:`;
  }
  return message.role === "system" ? "system:" : undefined;
}
