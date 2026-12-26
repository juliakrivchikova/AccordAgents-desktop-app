// The main session of a chat and the chat's two views (the User, 2026-11-20,
// docs/main-session.md).
//
// A chat made from now on has one main session: an ordinary member on the
// User's CLI that every message without an addressee goes to, that creates
// other members itself (no card) and gives them tasks. The Chat Assistant is
// not in such a chat. A chat made before keeps its Assistant and is always
// shown the old way.
//
// The view is how the chat is shown, switched by the User any number of
// times; the chat works the same in both, except that in "sessions" an
// @handle in a member's reply starts nobody (ChatService
// createImplicitParticipantRequestApproval; the User, 2026-11-22):
//   - "classic": today's timeline, every member's reply on it, with avatars;
//   - "sessions": the main timeline holds the User and the main session only
//     (plus the cards the User must answer, a row for every task the main
//     session gave and a "Replied" row for each of its answers to a member);
//     each other member's whole session is in the right panel.
//
// These rules are shared so the desktop and the phone put every
// message in the same place.

import { noticedParticipantId } from "./serverNotices";
import type {
  ChatMessage,
  ChatParticipant,
  ChatParticipantRequestBatch,
  ChatProviderKind,
  ChatViewMode,
  ConversationMetadata
} from "./types";
import { turnFinishedNoteOf } from "./turnFinishedNoteSource";
import { urgentAlertOfMessage } from "./urgentAlerts";
import { isRequestTo, requestsLeftQueue } from "./waitingMessages";

export const MAIN_SESSION_ROLE_ID = "main-session";
export const MAIN_SESSION_HANDLE = "main";
/** Why a new chat cannot start without its main session's role, said
 *  without naming a main session (the User, 2026-11-22). */
export const MAIN_SESSION_ROLE_MISSING_MESSAGE = "The role new chats start with is missing from Settings. Restart the app and try again.";
export const DEFAULT_CHAT_VIEW: ChatViewMode = "sessions";
export const CHAT_VIEW_MODES: readonly ChatViewMode[] = ["classic", "sessions"];

type ChatMetadataLike = Pick<ConversationMetadata, "mainSessionParticipantId" | "chatView"> & {
  participants?: unknown;
};

/** The Workflow Manager's role. The main session took its place, so it is no
 *  longer offered for new members; members that have it keep it. */
export const WORKFLOW_MANAGER_ROLE_ID = "workflow-manager";

/** Whether a user or an app tool may give a new member this role: not the
 *  main session's own (a chat makes its one main session itself), and not
 *  the Workflow Manager's (the User, 2026-11-20). A member or a saved member
 *  that has one already keeps it. */
export function isRoleOfferedForNewMembers(roleConfigId: string | undefined): boolean {
  return roleConfigId !== MAIN_SESSION_ROLE_ID && roleConfigId !== WORKFLOW_MANAGER_ROLE_ID;
}

/** The main session among these members, told by its role (the phone and
 *  the server know a chat's members, not always its metadata). With more
 *  than one (never made by the app), the one the chat names wins. */
export function mainSessionMemberOf<T extends { id: string; roleConfigId?: string }>(
  participants: readonly T[],
  namedId?: string
): T | undefined {
  const candidates = participants.filter((participant) => participant.roleConfigId === MAIN_SESSION_ROLE_ID);
  return candidates.find((participant) => participant.id === namedId) ?? candidates[0];
}

export function isChatViewMode(value: unknown): value is ChatViewMode {
  return value === "classic" || value === "sessions";
}

function participantsOf(metadata: ChatMetadataLike | undefined): ChatParticipant[] {
  const value = metadata?.participants;
  return Array.isArray(value) ? value.filter((item): item is ChatParticipant => Boolean(item) && typeof item === "object") : [];
}

/** The chat's main session member id, when the chat has one and it is still
 *  a member. */
export function mainSessionParticipantId(metadata: ChatMetadataLike | undefined): string | undefined {
  const id = metadata?.mainSessionParticipantId;
  if (typeof id !== "string" || !id) return undefined;
  return participantsOf(metadata).some((participant) => participant.id === id) ? id : undefined;
}

/** When the chat's main session came in from a CLI thread of the User's own
 *  (ChatParticipant.importOrigin), in ms: anything older is that thread's
 *  history, not work done in the app. 0 for any other chat. */
export function chatImportedAtMs(metadata: ChatMetadataLike | undefined): number {
  const id = mainSessionParticipantId(metadata);
  const importedAt = participantsOf(metadata).find((participant) => participant.id === id)?.importOrigin?.importedAt;
  const ms = importedAt ? Date.parse(importedAt) : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
}

export function isMainSessionChat(metadata: ChatMetadataLike | undefined): boolean {
  return mainSessionParticipantId(metadata) !== undefined;
}

export function isMainSessionParticipant(metadata: ChatMetadataLike | undefined, participantId: string | undefined): boolean {
  return Boolean(participantId) && mainSessionParticipantId(metadata) === participantId;
}

/** The view a new chat opens in: always the sessions view (the User,
 *  2026-11-22). The New chat screen follows it (its controls choose the main
 *  session's provider, model, effort, mode and machine); its classic
 *  branches (the members picker) are no longer reached. */
export function newChatViewFor(): ChatViewMode {
  return DEFAULT_CHAT_VIEW;
}

/** The view the chat is shown in, the only one it has: a chat with a main
 *  session is shown as sessions; the classic view is kept for the chats made
 *  before the main session, which have none (the User, 2026-11-29: no switch
 *  between them). A `chatView` saved by an earlier switch is not read. */
export function chatViewFor(metadata: ChatMetadataLike | undefined): ChatViewMode {
  return isMainSessionChat(metadata) ? "sessions" : "classic";
}

/** The members a User's message was addressed to, as resolved where it was
 *  written (deliveryTargets for the server, askedParticipantIds for the
 *  device's own asks). */
export function chatMessageAddressees(message: Pick<ChatMessage, "metadata">): string[] {
  const metadata = message.metadata as { deliveryTargets?: unknown; askedParticipantIds?: unknown } | undefined;
  const ids: string[] = [];
  for (const value of [metadata?.deliveryTargets, metadata?.askedParticipantIds]) {
    if (!Array.isArray(value)) continue;
    for (const id of value) {
      if (typeof id === "string" && id && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/** What the sessions view needs to know about the whole loaded chat once. */
export interface SessionsViewIndex {
  mainSessionParticipantId: string;
  /** A member's reply to a request, by the reply's id: who asked. */
  requestReplyRequesterById: Map<string, string>;
  /** The main session's continuation after its request was answered, by the
   *  message id: it belongs on the main timeline. */
  autoResumeMessageIds: Set<string>;
  /** Request messages by id, for the task cards and the member panels. */
  requestBatchByMessageId: Map<string, ChatParticipantRequestBatch>;
  /** The app's lines a member goes on from (after a compaction of its own),
   *  by the line's id: the message its turn was answering. */
  goOnSourceById: Map<string, string>;
}

/** The message a system line has the member go on answering. An auto-watch
 *  line names the newest message it watched, which it does not answer. */
function goOnSourceOf(message: ChatMessage | undefined): string | undefined {
  return message?.role === "system" && !message.metadata?.autoWatchTrigger ? message.metadata?.sourceMessageId : undefined;
}

/** The message a reply answers: its source, read through the lines its
 *  member went on from. */
function answeredMessageIdOf(message: ChatMessage, goOnSource: (lineId: string) => string | undefined): string | undefined {
  // The phone is not sent those lines: its rows name the message themselves.
  const metadata = message.metadata as { sourceMessageId?: string; answersMessageId?: string } | undefined;
  let id = metadata?.answersMessageId ?? metadata?.sourceMessageId;
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    id = goOnSource(id) ?? id;
  }
  return id;
}

/** For the phone: the message a reply answers, when its source is a line its
 *  member went on from (`answersMessageId`). */
export function answeredThroughGoOnLines(messages: readonly ChatMessage[], message: ChatMessage): string | undefined {
  const answered = answeredMessageIdOf(message, (lineId) => goOnSourceOf(messages.find((candidate) => candidate.id === lineId)));
  return answered === message.metadata?.sourceMessageId ? undefined : answered;
}

export function buildSessionsViewIndex(messages: readonly ChatMessage[], mainSessionId: string): SessionsViewIndex {
  const requestReplyRequesterById = new Map<string, string>();
  const autoResumeMessageIds = new Set<string>();
  const requestBatchByMessageId = new Map<string, ChatParticipantRequestBatch>();
  const goOnSourceById = new Map<string, string>();
  for (const message of messages) {
    const goOnSource = goOnSourceOf(message);
    if (goOnSource) goOnSourceById.set(message.id, goOnSource);
    const batch = message.metadata?.participantRequest;
    if (!batch) continue;
    requestBatchByMessageId.set(message.id, batch);
    if (batch.autoResumeMessageId) autoResumeMessageIds.add(batch.autoResumeMessageId);
    for (const item of batch.items) {
      if (item.replyMessageId) requestReplyRequesterById.set(item.replyMessageId, batch.requesterParticipantId);
    }
  }
  return { mainSessionParticipantId: mainSessionId, requestReplyRequesterById, autoResumeMessageIds, requestBatchByMessageId, goOnSourceById };
}

export type SessionsViewLane =
  | { kind: "main" }
  | { kind: "member"; participantId: string };

/**
 * Where a message lives in the sessions view.
 *
 * - The User's message: on the main timeline, unless it was addressed only
 *   to other members (written in a member's panel, or with their @handles),
 *   then in the first such member's session.
 * - The main session's message: on the main timeline (its request messages
 *   become task cards there), except its answer to a member's request, which
 *   is part of that member's session; the main timeline shows that answer as
 *   a "Replied" row (mainTimelineMessages, sessionsAnsweredMemberOf). Its
 *   reply to the User stays there whole, whatever else it answered.
 * - Another member's message: in its own session.
 * - The line a compaction of a member left: in that member's session (the
 *   main session's own on the main timeline).
 * - Anything else (system lines, scripts, summaries): on the main timeline;
 *   the timeline's own visibility rules still hide internal lines.
 */
export function sessionsViewLane(message: ChatMessage, index: SessionsViewIndex): SessionsViewLane {
  const mainId = index.mainSessionParticipantId;
  // A scheduled task's post wakes the members it names (askedParticipantIds),
  // the way a User's message addresses them: a wake-up of one member only is
  // part of that member's session.
  if (message.role === "user" || message.role === "script") {
    const others = chatMessageAddressees(message).filter((id) => id !== mainId);
    const addressedMain = chatMessageAddressees(message).includes(mainId);
    if (!addressedMain && others.length > 0) return { kind: "member", participantId: others[0]! };
    return { kind: "main" };
  }
  if (message.role === "participant" && message.participantId) {
    if (message.participantId === mainId) {
      const answered = sessionsAnsweredMemberOf(message, index);
      return answered ? { kind: "member", participantId: answered } : { kind: "main" };
    }
    return { kind: "member", participantId: message.participantId };
  }
  // A task's notice (a comment, a move) and a message from another chat are
  // part of the session of the member they woke.
  const noticed = noticedParticipantId(message);
  if (typeof noticed === "string" && noticed && noticed !== mainId) {
    return { kind: "member", participantId: noticed };
  }
  // So are the lines its finished compaction and its provider switch left.
  const lineOf = message.role === "system" ? message.metadata?.compaction?.participantId ?? message.metadata?.providerSwitch?.participantId : undefined;
  if (typeof lineOf === "string" && lineOf && lineOf !== mainId) return { kind: "member", participantId: lineOf };
  return { kind: "main" };
}

/** The line a finished compaction left (compactSuccessMessage): the sessions
 *  view shows it in the compacted member's session, as Claude Code leaves
 *  "Conversation compacted" in its transcript after `/compact` and after a
 *  compaction of its own (the User agreed on 2026-11-26). A failed one is
 *  said as a warning; one with nothing to compact shows nothing, as before. */
export function sessionsCompactionLineOf(message: Pick<ChatMessage, "role" | "metadata">): { participantId: string; cli?: ChatProviderKind } | undefined {
  const compaction = message.role === "system" ? message.metadata?.compaction : undefined;
  if (compaction?.outcome !== "completed" || typeof compaction.participantId !== "string" || !compaction.participantId) return undefined;
  const cli = COMPACTING_CLIS.find((kind) => kind === compaction.cli);
  return { participantId: compaction.participantId, ...(cli ? { cli } : {}) };
}

const COMPACTING_CLIS: readonly ChatProviderKind[] = ["claude-code", "codex-cli", "gemini-cli", "grok-cli"];

/** That line's words, as the CLI that compacted writes them: Claude Code
 *  2.1.332 and Antigravity 1.5.18 "Conversation compacted", Codex 0.171.0
 *  "Context compacted". The CLI is the one the line names, else the member's
 *  own; a line of neither (an older machine's, of a member no longer in the
 *  chat) reads as Claude Code's. */
export function sessionsCompactionLineText(kind: ChatProviderKind | undefined): string {
  // Grok Build 1.0.92 says "Context compacted: <before> → <after> tokens"
  // after its `/compact`.
  return kind === "codex-cli" || kind === "grok-cli" ? "Context compacted" : "Conversation compacted";
}

/** The words of a message's compaction line, or undefined when it is not
 *  one: the CLI the line names, else the compacted member's own among these
 *  members. One rule for the desktop's line and the phone's. */
export function sessionsCompactionLineWords(
  message: Pick<ChatMessage, "role" | "metadata">,
  members: readonly { id: string; kind?: string }[] | undefined
): string | undefined {
  const line = sessionsCompactionLineOf(message);
  if (!line) return undefined;
  const memberKind = members?.find((member) => member.id === line.participantId)?.kind;
  return sessionsCompactionLineText(line.cli ?? COMPACTING_CLIS.find((kind) => kind === memberKind));
}

/** The member whose request the main session answers with this message. The
 *  answer is part of that member's session, and the main timeline shows it as
 *  a "Replied" row (the User, 2026-11-27: what the main session tells a
 *  member, she sees it was told, without its text in her way). Its
 *  continuation after its own request was answered (autoResumeMessageId)
 *  answers nobody.
 *
 *  Told by the message the reply answers, known from its first token, never
 *  by the reply a request names, which is set as the turn ends: a reply to
 *  the User whose message joined that turn closes the member's request too,
 *  and by that name it left the main timeline as it ended (the User,
 *  2026-12-22: her answer never folds). Only a reply that does not say what
 *  it answers (an old one) is told by the request's. */
export function sessionsAnsweredMemberOf(message: ChatMessage, index: SessionsViewIndex): string | undefined {
  const mainId = index.mainSessionParticipantId;
  if (message.role !== "participant" || message.participantId !== mainId || index.autoResumeMessageIds.has(message.id)) return undefined;
  const closed = index.requestReplyRequesterById.get(message.id);
  const answeredId = answeredMessageIdOf(message, (lineId) => index.goOnSourceById.get(lineId));
  if (!answeredId) return closed === mainId ? undefined : closed;
  const metadata = message.metadata as { participantRequestBatchId?: unknown; participantRequest?: unknown } | undefined;
  // A request it made in that turn is not its answer.
  if (metadata?.participantRequest && !closed) return undefined;
  const batch = index.requestBatchByMessageId.get(answeredId);
  if (!batch || batch.requesterParticipantId === mainId) return undefined;
  if (typeof metadata?.participantRequestBatchId === "string" && metadata.participantRequestBatchId !== batch.id) return undefined;
  return batch.items.some((item) => item.targetParticipantId === mainId) ? batch.requesterParticipantId : undefined;
}

/** The tasks a request message gives, for its card: the main session's
 *  requests to other members. */
export function isMainSessionTaskMessage(message: ChatMessage, index: SessionsViewIndex): boolean {
  return message.role === "participant"
    && message.participantId === index.mainSessionParticipantId
    && Boolean(message.metadata?.participantRequest);
}

/** Every message of one member's session, in order: its own messages, what
 *  was asked of it (requests naming it, the User's messages to it) and the
 *  main session's answers to its questions, a reply to the User that closed
 *  one included. Not a request that left its queue before it took it. */
export function memberSessionMessages(
  messages: readonly ChatMessage[],
  participantId: string,
  index: SessionsViewIndex
): ChatMessage[] {
  const leftQueue = requestsLeftQueue(messages, participantId);
  return messages.filter((message) => {
    const lane = sessionsViewLane(message, index);
    if (lane.kind === "member" && lane.participantId === participantId) return true;
    if (index.requestReplyRequesterById.get(message.id) === participantId && message.participantId === index.mainSessionParticipantId &&
      !index.autoResumeMessageIds.has(message.id)) return true;
    const batch = message.metadata?.participantRequest;
    if (batch && batch.requesterParticipantId !== participantId) return isRequestTo(message, participantId) && !leftQueue.has(message.id);
    if (message.role === "user") {
      return chatMessageAddressees(message).includes(participantId)
        && !(lane.kind === "member" && lane.participantId === participantId);
    }
    return false;
  });
}

/** The task a member's session opens with: the one it was made for, or the
 *  first message there. Its session shows it folded to a line, as it can be
 *  pages long; what the member is asked later stands there in its own words
 *  (the User, 2026-12-26). `session`: its messages in order; `whole`: from
 *  the first. */
export function isOpeningTask(message: Pick<ChatMessage, "id" | "metadata">, session: readonly Pick<ChatMessage, "id">[], whole: boolean): boolean {
  return Boolean(message.metadata?.participantRequest?.delegation) || (whole && session[0]?.id === message.id);
}

/** A note that a member finished answering ("<X> finished answering"): the
 *  sessions view shows none, the main session's own included (the User,
 *  2026-11-21): a member's task row already says it is done, and the main
 *  session's reply is the newest thing on its timeline. The classic view
 *  keeps them. */
export function isSessionsHiddenTurnFinishedNote(message: Pick<ChatMessage, "role" | "metadata">): boolean {
  return turnFinishedNoteOf(message) !== undefined;
}

/** Whether a message is on the main timeline of the sessions view: its own
 *  (sessionsViewLane), a member's urgent alert card (isMainTimelineAlertCard),
 *  or the main session's answer to a member, shown there as a "Replied" row. */
export function isMainTimelineMessage(message: ChatMessage, index: SessionsViewIndex): boolean {
  if (isSessionsHiddenTurnFinishedNote(message)) return false;
  return sessionsViewLane(message, index).kind === "main" || isMainTimelineAlertCard(message) || sessionsAnsweredMemberOf(message, index) !== undefined;
}

/** A member's reply that ended its turn having changed files: the main
 *  timeline of the desktop's sessions view shows its "files changed" card
 *  under who made them (the User, 2026-12-06, as Orca shows an agent's
 *  finished turn). The member's session keeps the whole reply. Not part of
 *  isMainTimelineMessage, which the phone reads too: the phone does not
 *  show a reply's changes yet. */
export function isMainTimelineMemberChanges(message: ChatMessage, index: SessionsViewIndex): boolean {
  return message.role === "participant"
    && message.status !== "pending"
    && message.participantId !== undefined
    && message.participantId !== index.mainSessionParticipantId
    && !message.metadata?.turnContinues
    && (message.metadata?.fileChanges?.files.length ?? 0) > 0;
}

/** An urgent alert's card stands on the main timeline of the sessions view
 *  whichever member raised it, and stays in that member's session too: the
 *  card must reach her in any case, and what she has to see is on the main
 *  timeline (the User, 2026-11-27). The desktop and the phone use this. */
function isMainTimelineAlertCard(message: ChatMessage): boolean {
  return urgentAlertOfMessage(message) !== undefined;
}

/** The messages on the main timeline of the sessions view, in order. */
export function mainTimelineMessages(messages: readonly ChatMessage[], index: SessionsViewIndex): ChatMessage[] {
  return messages.filter((message) => isMainTimelineMessage(message, index));
}

/** Where each of the main session's tasks is shown on the main timeline of
 *  the sessions view: inside the reply of the turn that gave it (its "Worked
 *  for …" fold, or the reply's live activity while it runs), as in T3 Code.
 *  A task and its turn's reply answer the same message (their source). A task
 *  whose reply is not among these messages stays where it is. */
export interface SessionsTaskPlacement {
  /** The task messages shown inside each reply, by the reply's id. */
  tasksByReplyId: Map<string, ChatMessage[]>;
  /** The task messages shown inside a reply, not on their own. */
  placedTaskIds: Set<string>;
}

export function sessionsTaskPlacement(mainMessages: readonly ChatMessage[], index: SessionsViewIndex): SessionsTaskPlacement {
  const tasksByReplyId = new Map<string, ChatMessage[]>();
  const placedTaskIds = new Set<string>();
  const repliesBySource = new Map<string, ChatMessage[]>();
  for (const message of mainMessages) {
    if (message.role !== "participant" || message.participantId !== index.mainSessionParticipantId || message.metadata?.participantRequest) continue;
    const source = message.metadata?.sourceMessageId;
    if (typeof source !== "string" || !source) continue;
    const replies = repliesBySource.get(source) ?? [];
    replies.push(message);
    repliesBySource.set(source, replies);
  }
  for (const message of mainMessages) {
    if (!isMainSessionTaskMessage(message, index)) continue;
    const source = message.metadata?.sourceMessageId ?? message.metadata?.participantRequest?.triggerMessageId;
    const replies = typeof source === "string" ? repliesBySource.get(source) : undefined;
    if (!replies?.length) continue;
    // The reply its turn was writing when it gave the task (a turn's reply
    // starts before its tool calls), else the first one after it.
    const before = replies.filter((reply) => reply.createdAt <= message.createdAt);
    const reply = before[before.length - 1] ?? replies[0]!;
    const tasks = tasksByReplyId.get(reply.id) ?? [];
    tasks.push(message);
    tasksByReplyId.set(reply.id, tasks);
    placedTaskIds.add(message.id);
  }
  return { tasksByReplyId, placedTaskIds };
}

/** A member that wrote in the chat, or was given a task in it, and is no
 *  longer in it (the main session removes the members it made once their
 *  work is done). Its session stays readable. */
export interface SessionsFormerMember {
  id: string;
  handle: string;
  /** Its provider as its newest task named it (targetKind), so its logo
   *  stays once it is gone. */
  kind?: ChatProviderKind;
}

export function sessionsFormerMembers(
  messages: readonly ChatMessage[],
  participants: readonly { id: string }[],
  mainSessionId: string
): SessionsFormerMember[] {
  const current = new Set(participants.map((participant) => participant.id));
  const former = new Map<string, SessionsFormerMember>();
  const note = (id: string | undefined, handle: string | undefined, kind?: ChatProviderKind): void => {
    if (!id || id === mainSessionId || current.has(id)) return;
    const clean = (handle ?? "").trim().replace(/^@/, "");
    const known = former.get(id);
    if (!known) former.set(id, { id, handle: clean, ...(kind ? { kind } : {}) });
    else {
      if (!known.handle && clean) known.handle = clean;
      // Messages are oldest first: the newest task's provider wins.
      if (kind) known.kind = kind;
    }
  };
  for (const message of messages) {
    if (message.role === "participant") note(message.participantId, message.participantLabel);
    for (const item of message.metadata?.participantRequest?.items ?? []) {
      note(item.targetParticipantId, item.targetHandle, isProviderKind(item.targetKind) ? item.targetKind : undefined);
    }
  }
  return [...former.values()];
}

function isProviderKind(value: unknown): value is ChatProviderKind {
  return value === "codex-cli" || value === "claude-code" || value === "gemini-cli" || value === "grok-cli";
}

/** A User's message to the main session as the sessions view shows it: the
 *  leading mention of the main session (the default addressee there) left
 *  out. */
export function withoutLeadingMention(content: string, handle: string | undefined): string {
  const clean = (handle ?? "").trim().replace(/^@/, "");
  if (!clean) return content;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = content.replace(new RegExp(`^\\s*@${escaped}(?![\\w-])[\\s,:;]*`, "i"), "");
  return stripped.trim() ? stripped : content;
}
