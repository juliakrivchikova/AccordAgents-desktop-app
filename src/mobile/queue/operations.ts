import { accordClosedLine } from "../../shared/accordProgress";
import { attachedOf } from "../../shared/attached";
import { hubTurnMessageId, hubTurnOfRun, type HubConversationFields, type HubOp } from "../../shared/hubOps";
import { newChatIntro, newChatMetadata } from "../../shared/newChat";
import { ARTIFACT_USER_MEMBER, type ChatMessage, type ChatParticipant, type ChatViewMode, type PhoneConfirmation } from "../../shared/types";
import type { Card } from "../protocol/cards";
import { memberOf, type Chat, type Member } from "../protocol/chats";
import type { TimelineEvent } from "../protocol/timeline";
import { answerOf, withFiles, type CardAnswer } from "./card-answer";
import type { Act, NewEntry, PaperAct, Payloads, PendingFile, TurnName } from "./entry";
import { deliveryOf, handlesOf, messageOf, type FiledEntry, type UploadedFiles } from "./message";

/*
 * Everything she can do to a chat, one builder each: give what it returns to
 * `queue.add`. An operation's id and addressees are fixed here, at the tap;
 * a new attempt never changes them.
 */

/** A message, and behind it the line the computer writes for each `@name` in it that is no member. */
export const sendMessage = (
  chat: Pick<Chat, "id" | "members" | "mainSessionParticipantId">,
  events: readonly TimelineEvent[],
  said: Payloads["message.created"]
): NewEntry[] => {
  const payload = said.attachments ? { ...said, attachments: named(said.attachments) } : said;
  const delivery = deliveryOf(chat, events, payload);
  const message = written({ kind: "message.created", payload }, chat.id, { hubDelivery: delivery }, handlesOf(chat.members, delivery.targets));
  return [message, ...delivery.unknownHandles.map((handle) => systemLine(chat.id, `No member named @${handle}.`, message, {
    threadId: message.eventId,
    parentMessageId: message.eventId,
    ...(payload.threadRootId ? { chatThreadRootId: payload.threadRootId } : {})
  }))];
};

/** Each file by an id of its own, the same wherever it goes. */
const named = (files: readonly PendingFile[]): PendingFile[] => files.map((file) => ({ id: crypto.randomUUID(), ...file }));

/** A new chat and its first message, which are kept together or not at all. A fork has no first message. */
export const startChat = (
  chat: { title: string; participants: ChatParticipant[]; repoPath?: string; chatView?: ChatViewMode },
  first?: Payloads["message.created"]
): NewEntry[] => {
  const conversationId = crypto.randomUUID();
  const { title, participants, repoPath } = chat;
  const metadata = { participants, ...newChatMetadata(participants, chat.chatView), subagentProviders: { entries: [] } };
  const createdAt = new Date().toISOString();
  const conversation: HubConversationFields = { title, kind: "chat", createdAt, ...(repoPath ? { repoPath } : {}), metadata };
  const create = written({ kind: "conversation.create", payload: { conversation } }, conversationId, { createdAt });
  const intro = systemLine(conversationId, newChatIntro(participants.map((participant) => participant.handle)), create, { threadId: "system" });
  if (!first) return [create, intro];
  const messages = sendMessage({ id: conversationId, members: participants.map(memberOf), mainSessionParticipantId: metadata.mainSessionParticipantId }, [], first);
  // The queue knows by the chat what waits for it; the app before this one only by the name.
  return [create, intro, ...messages.map((entry) => entry.dependsOn ? entry : { ...entry, dependsOn: create.eventId })];
};

/** A row's turn as the server names it, which a Stop, a Send now and an edit need. Undefined: the phone cannot tell which message it answers. */
export const turnOf = (row: Pick<TimelineEvent, "runId" | "sourceMessageId" | "participantId">, members: readonly Pick<Member, "id">[]): (TurnName & { rowRunId: string }) | undefined => {
  if (!row.runId) return undefined;
  const turn = { runId: hubTurnOfRun(row.runId), rowRunId: row.runId };
  if (row.sourceMessageId && row.participantId) return { ...turn, messageId: row.sourceMessageId, participantId: row.participantId };
  for (const { id } of members) {
    const messageId = hubTurnMessageId(turn.runId, id);
    if (messageId) return { ...turn, messageId, participantId: id };
  }
  return undefined;
};

/** `rowRunId`: the run as its row names it, which the row is marked by until the server says it stopped. */
export const stopTurn = (conversationId: string, turn: TurnName & { rowRunId?: string; memberStop?: true }): NewEntry[] =>
  [written({ kind: "turn.stop", payload: turn }, conversationId)];

/** Takes a waiting message into the member's running turn. It stops nothing. `waiting`: the turn that message has in the queue. */
export const sendNow = (conversationId: string, turn: TurnName & { rowRunId?: string }, waiting?: TurnName): NewEntry[] =>
  [written({ kind: "turn.stop", payload: { ...turn, sendNow: true, ...(waiting ? { waitingRunId: waiting.runId } : {}) } }, conversationId)];

/** One edit of a queued message, asked of every member it waits for. */
export const editQueued = (conversationId: string, turns: readonly TurnName[], { attachments, ...edit }: Omit<Payloads["turn.edit"], keyof TurnName>): NewEntry[] => {
  const files = attachments?.length ? { attachments: named(attachments) } : {};
  return turns.map((turn) => written({ kind: "turn.edit", payload: { ...turn, ...edit, ...files } }, conversationId));
};

/** Stops a member that only waits for answers to its own requests: it has no turn to stop. */
export const stopRequest = (conversationId: string, requestMessageId: string, participantId: string): NewEntry[] =>
  [written({ kind: "request.stop", payload: { requestMessageId, participantId } }, conversationId)];

/** Her answer to a card a member waits on. `confirmation`: the phone's word that it is she, where the answer needs it. */
export const answerCard = (card: Card, given: CardAnswer, confirmation?: PhoneConfirmation, files: readonly PendingFile[] = []): NewEntry[] => {
  const { answer, label } = answerOf(card, given, files);
  return [written({ kind: "card.answer", payload: {
    cardId: card.id, cardKind: card.kind, answer: { ...answer, ...(confirmation ? { confirmation } : {}) }, label, ...(files.length ? { attachments: named(files) } : {})
  } }, card.conversationId)];
};

/** One thing she does to a paper: nothing of it is a message. */
export const actOnPaper = (conversationId: string, act: PaperAct): NewEntry[] => [written({ kind: "paper.act", payload: act }, conversationId)];

export const removeNote = (conversationId: string, messageId: string): NewEntry[] => [written({ kind: "message.remove", payload: { messageId } }, conversationId)];

/** Folds an Accord into the chat for every device: the line it leaves there, at the end as the chat stands now. */
export const closeAccord = (conversationId: string, accord: { launchId: string; title: string }): NewEntry[] => {
  const named = { eventId: crypto.randomUUID(), createdAt: new Date().toISOString() };
  const message = accordClosedLine({ id: named.eventId, launchMessageId: accord.launchId, title: accord.title, createdAt: named.createdAt });
  return [written({ kind: "message.system", payload: { message } }, conversationId, named)];
};

export const pinChat = (conversationId: string, pinned: boolean): NewEntry[] =>
  [written({ kind: "conversation.pin", payload: pinned ? { pinned, pinnedAt: new Date().toISOString() } : { pinned } }, conversationId)];

const systemLine = (conversationId: string, content: string, after: NewEntry, metadata: ChatMessage["metadata"]): NewEntry => {
  const eventId = crypto.randomUUID();
  const { createdAt } = after;
  const message: ChatMessage = { id: eventId, role: "system", content, createdAt, status: "done", metadata };
  return written({ kind: "message.system", payload: { message } }, conversationId, { eventId, createdAt, dependsOn: after.eventId });
};

const written = (
  act: Act,
  conversationId: string,
  given: Partial<Pick<NewEntry, "eventId" | "createdAt" | "dependsOn" | "hubDelivery">> = {},
  handles: readonly string[] = []
): NewEntry => {
  const entry = { eventId: crypto.randomUUID(), createdAt: new Date().toISOString(), conversationId, ...given, ...act };
  return hasFiles(entry) ? entry : { ...entry, op: operationOf(entry, handles) };
};

export const hasFiles = <Entry extends NewEntry>(entry: Entry): entry is Entry & FiledEntry =>
  (entry.kind === "message.created" || entry.kind === "card.answer" || entry.kind === "turn.edit") && Boolean(entry.payload.attachments?.length);

/** The operation an entry is, also for one the old app wrote without it. `handles` belong to a message; `files` are what went up for it. */
export const operationOf = (entry: NewEntry, handles: readonly string[] = [], files?: UploadedFiles): HubOp => {
  const base = { opId: entry.eventId, conversationId: entry.conversationId };
  switch (entry.kind) {
    case "message.created":
      return { ...base, kind: "message.create", message: messageOf(entry, handles, files) };
    case "message.system":
      return { ...base, kind: "message.create", message: entry.payload.message };
    case "conversation.create":
      return { ...base, kind: "conversation.create", conversation: entry.payload.conversation };
    case "turn.stop": {
      const { runId, messageId, participantId, sendNow: now, waitingRunId, memberStop } = entry.payload;
      const turn = { ...base, runId, messageId, participantId };
      return now
        ? { ...turn, kind: "turn.sendNow", ...(waitingRunId ? { waitingRunId } : {}) }
        : { ...turn, kind: "turn.stop", ...(memberStop ? { memberStop } : {}) };
    }
    case "turn.edit": {
      const { runId, messageId, participantId, editId, action, content } = entry.payload;
      return { ...base, kind: "turn.edit", runId, messageId, participantId, editId, action, ...(content !== undefined ? { content } : {}), ...(files ? { attached: attachedOf(files.imageAttachments, files.fileAttachments) } : {}) };
    }
    case "request.stop":
      return { ...base, kind: "request.stop", requestMessageId: entry.payload.requestMessageId, participantId: entry.payload.participantId };
    case "card.answer":
      return { ...base, kind: "card.answer", cardId: entry.payload.cardId, answer: files ? withFiles(entry.payload, files) : entry.payload.answer };
    case "message.remove":
      return { ...base, kind: "message.remove", messageId: entry.payload.messageId };
    case "paper.act": {
      const { op, artifactId, request } = entry.payload;
      return { ...base, kind: op, actor: ARTIFACT_USER_MEMBER, request: { conversationId: entry.conversationId, artifactId, ...request } };
    }
    case "conversation.pin":
      return entry.payload.pinned
        ? { ...base, kind: "conversation.update", metadata: { pinned: true, pinnedAt: entry.payload.pinnedAt } }
        : { ...base, kind: "conversation.update", removedMetadataKeys: ["pinned", "pinnedAt"] };
    case "conversation.view":
      return { ...base, kind: "conversation.update", metadata: { chatView: entry.payload.view } };
  }
};
