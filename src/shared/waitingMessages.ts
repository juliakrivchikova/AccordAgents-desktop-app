import { noticedParticipantId } from "./serverNotices";
import type { ChatMessage } from "./types";

/**
 * A message of the User's its member has not taken yet, in the sessions view
 * (the User, 2026-11-25: "as Claude does: send it, force it, or just wait
 * until the agent takes it itself", no "Queued" rows): the reply it will get
 * has no row, and the message itself says what can be done with it.
 */
export interface WaitingMessage {
  participantId: string;
  /** The run it waits as: taking the message back stops it. */
  runId: string;
  /** The member's reply being written now. Sending the message now stops it,
   *  as the CLI's own send-now interrupts the step it is in, and the member
   *  takes what waits next. Undefined when the member waits for something
   *  else (a compaction). */
  behind?: { runId: string; messageId?: string };
}

type WaitingSource = Pick<ChatMessage, "id" | "role" | "status" | "participantId" | "metadata">;

/** A reply that has not started: its member still answers something else. */
export function isWaitingReply(message: WaitingSource): boolean {
  return message.role === "participant" && message.status === "pending" &&
    Boolean(message.metadata?.queuedBehind || message.metadata?.turnQueued);
}

/** A reply that ended before its turn began because the User took its
 *  message back while it waited (endQueuedReply): the message left the queue,
 *  nothing was stopped (the User, 2026-12-07: "просто убрать его из очереди",
 *  never "Stopped by user"); no timeline shows it (hiddenFromTimeline). A
 *  reply stopped otherwise before it began keeps its "stopped" and may carry
 *  the takenBack mark only (its message is not given to later turns). */
export function isTakenBackReply(message: Pick<ChatMessage, "role" | "metadata">): boolean {
  return message.role === "participant" && Boolean(message.metadata?.takenBack) && message.metadata?.hiddenFromTimeline === true;
}

/** Whether some member is writing a reply now. One only waiting in the queue
 *  is not (the composer's status line stays then: a compaction it waits
 *  behind says "Compacting.", as the CLI's spinner does). */
export function hasReplyBeingWritten(messages: readonly WaitingSource[]): boolean {
  return messages.some((message) => message.role === "participant" && message.status === "pending" && !isWaitingReply(message));
}

/** Whether a member has a reply to write, started or not: what is sent to it now waits. */
export const hasReplyPending = (messages: readonly WaitingSource[], participantId: string): boolean =>
  messages.some((message) => message.role === "participant" && message.status === "pending" && message.participantId === participantId);

/** The reply a member is writing now (its first one started). */
export function runningReplyOf<T extends WaitingSource>(messages: readonly T[], participantId: string): T | undefined {
  return messages.find((message) => message.role === "participant" && message.status === "pending" && message.participantId === participantId &&
    Boolean(message.metadata?.runId) && !isWaitingReply(message));
}

/** A message the User can take back from a member while it waits (its ×):
 *  hers, a scheduled task's post, a task's notice to that member, or a message
 *  to it from another chat. A notice waits as the User's message does: a
 *  member that cannot take it mid-turn takes it after its running turn,
 *  unless she sends it now. What another member asked waits without a line
 *  on the main timeline, where its task says so; the asked member's session
 *  has one under its card (waitingRequests). */
export function isTakeableMessage(message: Pick<ChatMessage, "role" | "metadata">, participantId: string): boolean {
  return message.role === "user" || message.role === "script" ||
    noticedParticipantId(message) === participantId;
}

/** A request another member (the main session included) made of this one. */
export function isRequestTo(message: Pick<ChatMessage, "metadata">, participantId: string): boolean {
  const batch = message.metadata?.participantRequest;
  return batch !== undefined && batch.requesterParticipantId !== participantId &&
    batch.items.some((item) => item.targetParticipantId === participantId);
}

/** The run a request waits as on the device that asked it of this member
 *  (ChatParticipantRequestItem.waitsAsRunId). A reply to it, once one is in
 *  the chat, says better where it stands. */
export function requestWaitsAs(message: Pick<ChatMessage, "metadata">, participantId: string): string | undefined {
  if (!isRequestTo(message, participantId)) return undefined;
  const item = message.metadata!.participantRequest!.items.find((candidate) => candidate.targetParticipantId === participantId);
  return item?.status === "running" ? item.waitsAsRunId : undefined;
}

/** A request its requester withdrew before its member started on it
 *  (app_chat_change_request), and one it withdrew to deliver it now instead,
 *  as a new request. */
export const PARTICIPANT_REQUEST_WITHDRAWN = "Withdrawn by its requester before the member started on it.";
export const PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW = "Withdrawn by its requester to be delivered now instead, as a new request.";

/** The requests that left this member's queue before it took them: taken
 *  back by the User's × (the hidden mark takenBackLine or isTakenBackReply
 *  leaves) or withdrawn by their requester. Its session shows none of them,
 *  as no timeline shows a message of hers taken back. */
export function requestsLeftQueue(messages: readonly Pick<ChatMessage, "id" | "metadata">[], participantId: string): ReadonlySet<string> {
  return new Set(messages.flatMap((message) => {
    const mark = message.metadata?.takenBack;
    if (mark) return mark.participantId === participantId && message.metadata?.hiddenFromTimeline === true ? [mark.messageId] : [];
    const error = message.metadata?.participantRequest?.items.find((item) => item.targetParticipantId === participantId)?.error;
    return error === PARTICIPANT_REQUEST_WITHDRAWN || error === PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW ? [message.id] : [];
  }));
}

/** A message whose member, asked to leave it while it waits, stops nothing:
 *  it only leaves the member's queue. */
export function canLeaveQueue(message: Pick<ChatMessage, "role" | "metadata">, participantId: string): boolean {
  return isTakeableMessage(message, participantId) || isRequestTo(message, participantId);
}

/** The User's messages (and a scheduled task's posts, the server's notices) one member has not
 *  taken yet, by the message's id (a message to several members waits in each one's session on
 *  its own; isTakeableMessage). A placeholder queued on the member's device has no controls until its own bubble. */
export function waitingMessages(messages: readonly WaitingSource[], participantId: string): ReadonlyMap<string, WaitingMessage> {
  return waitingSources(messages, participantId, isTakeableMessage);
}

/** What other members asked of this one that it has not taken yet, by the
 *  request's id: its session draws each as a message from another chat, with
 *  the same Send now and × while it waits (the User, 2026-12-26). One waits
 *  on the device that asked, which its item says, or, once the member's CLI
 *  or its own device has it, by a reply as a message of hers does. */
export function waitingRequests(messages: readonly WaitingSource[], participantId: string): ReadonlyMap<string, WaitingMessage> {
  const replied = new Set(messages.flatMap((message) => (message.participantId === participantId && message.metadata?.sourceMessageId ? [message.metadata.sourceMessageId] : [])));
  const runs = new Map(messages.flatMap((message): [string, string][] => {
    const runId = replied.has(message.id) ? undefined : requestWaitsAs(message, participantId);
    return runId ? [[message.id, runId]] : [];
  }));
  return waitingSources(messages, participantId, isRequestTo, runs);
}

/** `runs`: the run each message known to wait otherwise than by a reply waits as. */
function waitingSources(
  messages: readonly WaitingSource[], participantId: string, counts: (message: WaitingSource, participantId: string) => boolean, runs = new Map<string, string>()
): ReadonlyMap<string, WaitingMessage> {
  const replies = messages.filter((message) => message.participantId === participantId && isWaitingReply(message));
  if (replies.length === 0 && runs.size === 0) return new Map();
  const asked = new Set(messages.filter((message) => counts(message, participantId)).map((message) => message.id));
  for (const { metadata } of replies) {
    if (!metadata?.runId || !metadata.sourceMessageId || !asked.has(metadata.sourceMessageId) || (metadata.serverPlaceholder && !metadata.queuedBehind)) continue;
    runs.set(metadata.sourceMessageId, metadata.runId);
  }
  const running = runningReplyOf(messages, participantId);
  const behind = running ? { behind: { runId: running.metadata!.runId!, ...(running.metadata!.sourceMessageId ? { messageId: running.metadata!.sourceMessageId } : {}) } } : {};
  return new Map([...runs].map(([messageId, runId]) => [messageId, { participantId, runId, ...behind }]));
}

/** The User's queue, as Claude desktop's (the User, 2026-12-18: «сделай все
 *  как в клоде»). `queued`: her messages no member they went to has taken yet;
 *  they stand faded at the bottom of the timeline until one takes them.
 *  `removed`: hers taken back from every member before any took them (its ×):
 *  they left the chat (removeTakenBackMessage), and no timeline shows them
 *  meanwhile. */
export function userQueueOf(messages: readonly WaitingSource[]): { queued: ReadonlySet<string>; removed: ReadonlySet<string> } {
  const hers = new Set(messages.filter((message) => message.role === "user").map((message) => message.id));
  const waiting = new Set<string>();
  const answered = new Set<string>();
  const takenBack = new Set<string>();
  for (const message of messages) {
    const mark = message.metadata?.takenBack;
    const source = message.metadata?.sourceMessageId;
    if (mark && message.metadata?.hiddenFromTimeline === true) takenBack.add(mark.messageId);
    else if (message.role === "participant" && source && hers.has(source) && !message.metadata?.participantRequest) {
      (isWaitingReply(message) ? waiting : answered).add(source);
    }
  }
  return {
    queued: new Set([...waiting].filter((id) => !answered.has(id))),
    removed: new Set([...takenBack].filter((id) => hers.has(id) && !answered.has(id) && !waiting.has(id)))
  };
}

/** Every member's waiting messages, by the message's id, in the order of the
 *  members' waiting replies: a message to several members waits in each one's
 *  session on its own, and the main timeline keeps under the message what can
 *  be done for each one that has not taken it yet, wherever the message
 *  stands (the User via @main, 2026-12-13: no row of its own for a waiting
 *  reply, the controls stay with the message, with who has not taken it). */
export function waitingMessagesOfAll(messages: readonly WaitingSource[]): ReadonlyMap<string, readonly WaitingMessage[]> {
  const all = new Map<string, WaitingMessage[]>();
  const members: string[] = [];
  for (const message of messages) {
    if (message.participantId && isWaitingReply(message) && !members.includes(message.participantId)) members.push(message.participantId);
  }
  for (const participantId of members) {
    for (const [messageId, waiting] of waitingMessages(messages, participantId)) {
      all.set(messageId, [...(all.get(messageId) ?? []), waiting]);
    }
  }
  return all;
}
