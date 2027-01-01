import { chatMessageAddressees } from "./mainSession";
import type { ChatMessage } from "./types";
import { isRequestTo, isTakeableMessage, isWaitingReply, requestWaitsAs, userQueueOf } from "./waitingMessages";

/**
 * The bottom of a chat's timeline, the same on the desktop (both views) and
 * the phone (the User, 2026-12-13, through the main session):
 *
 * - a reply being written is always last; with several members writing, the
 *   running replies are at the bottom in the order their turns started;
 * - the User's messages a member has not taken yet stand below them, at the
 *   very bottom, until taken, as Claude desktop's queue (the User,
 *   2026-12-18); those she removed from her queue are gone (userQueueOf);
 * - so does a scheduled task's post or a task's notice not taken yet, and,
 *   in the asked member's session, what another member asked of it (the
 *   User, 2026-12-26; the main timeline keeps such a request where it was
 *   made, as its task);
 * - once taken, such a message stands where it was taken, and its reply
 *   where its turn took it: a finished reply stands where its turn started;
 * - a reply still waiting in its member's queue has no place of its own: it
 *   stays with the message it answers (a message to two members that one
 *   took stands where that one took it, the other's waiting reply under it;
 *   the main session, 2026-12-13).
 *
 * Before, the timeline was in the order messages were made, and a reply is
 * made when its message comes in, even while it waits in its member's queue:
 * everything that came later (another member's reply, a scheduled task's
 * post, a notice) stood under the live "Working" row.
 */

type OrderMessage = Pick<ChatMessage, "id" | "role" | "status" | "participantId" | "createdAt" | "metadata">;

/** Where a member's reply stands: when its member took its message (a
 *  Claude Code member takes one mid-turn: takenAt), else when its own turn
 *  began once it waited behind its member's turn before it, else when it
 *  was made. */
export function timelinePlacedAt(message: Pick<ChatMessage, "role" | "createdAt" | "metadata">): string {
  if (message.role !== "participant") return message.createdAt;
  const taken = message.metadata?.takenAt;
  if (typeof taken === "string" && taken > message.createdAt) return taken;
  const started = message.metadata?.turnStartedAt;
  return typeof started === "string" && started > message.createdAt ? started : message.createdAt;
}

/** A reply its member is writing now (not one that waits in the queue). */
export function isReplyBeingWritten(message: Pick<ChatMessage, "role" | "status" | "metadata">): boolean {
  return message.role === "participant" && message.status === "pending" && !message.metadata?.queuedBehind && !message.metadata?.turnQueued;
}

/** Replies still marked running that are over: their member has since
 *  finished a reply of another run made after this one was taken (a crash
 *  or a lost copy left it running), or writes the reply going on with its
 *  turn (continuesRunIds: her message taken mid-turn jumped above its live
 *  row until it was marked done, the User, 2026-12-19). One its member's
 *  later message overtook, which finished first, still runs: that reply was
 *  made before this one was taken (the User's message is not held behind a
 *  queued post, the User, 2026-12-13). */
export function overRunningReplies(messages: readonly Pick<ChatMessage, "id" | "role" | "status" | "participantId" | "createdAt" | "metadata">[]): Set<string> {
  const finished = new Map<string, Array<{ at: string; runId: string }>>();
  for (const message of messages) {
    const runId = message.metadata?.runId;
    if (message.role !== "participant" || !message.participantId || message.status !== "done" || !runId) continue;
    // Where it stands, not when it was made: a reply made while this one waited and taken after it was taken still ends it.
    (finished.get(message.participantId) ?? finished.set(message.participantId, []).get(message.participantId)!).push({ at: timelinePlacedAt(message), runId });
  }
  const continued = new Set(messages.flatMap((message) => (isReplyBeingWritten(message) ? message.metadata?.continuesRunIds ?? [] : [])));
  const over = new Set<string>();
  for (const message of messages) {
    if (!isReplyBeingWritten(message) || !message.participantId) continue;
    const placed = timelinePlacedAt(message);
    const runId = message.metadata?.runId;
    const ended = (finished.get(message.participantId) ?? []).some((done) => done.at > placed && done.runId !== runId);
    if (ended || (runId && continued.has(runId))) over.add(message.id);
  }
  return over;
}

/** When the turn a reply is part of began (turnBeganAt: it joined one that ran). */
export const turnStartOf = ({ metadata, createdAt }: OrderMessage): string => metadata?.turnBeganAt || metadata?.turnStartedAt || createdAt;

/** A member's reply to a message (not a request it made in that turn). */
export function isReplyTo(message: OrderMessage): message is OrderMessage & { participantId: string } {
  return message.role === "participant" && Boolean(message.participantId) && typeof message.metadata?.sourceMessageId === "string" && !message.metadata?.participantRequest;
}

/**
 * The rows of a timeline, given in the order they were made, in the order
 * they are shown (see above). `messages` is the whole chat as this copy
 * holds it: a row's replies may be elsewhere (a member's session, a
 * thread), and whether a message waits is read from them. Rows that are no
 * message (`messageOf` gives none: an approval card, a load-older row) keep
 * their time. `sessionOf`: the member whose session these rows are.
 */
export function orderTimelineBottom<T>(
  rows: readonly T[],
  messageOf: (row: T) => OrderMessage | undefined,
  timeOf: (row: T) => string,
  messages: readonly OrderMessage[],
  sessionOf?: string
): T[] {
  const repliesBySource = new Map<string, OrderMessage[]>();
  for (const message of messages.filter(isReplyTo)) {
    // One reply answers every request that went out with its own.
    for (const sourceId of [message.metadata!.sourceMessageId!, ...message.metadata?.combinedRequestMessageIds ?? []]) {
      repliesBySource.set(sourceId, [...(repliesBySource.get(sourceId) ?? []), message]);
    }
  }
  /** The replies of the members this message is taken by, or waits for. */
  const repliesOf = (message: OrderMessage): OrderMessage[] => (repliesBySource.get(message.id) ?? []).filter(({ participantId }) =>
    isTakeableMessage(message, participantId!) || (participantId === sessionOf && isRequestTo(message, participantId!)));
  const over = overRunningReplies(messages);
  const unreplied = queuedBeforeReply(messages);
  // Not taken by any member it asked yet: one that took it places it where it took it (placedAtOf), another's reply waits below.
  const isWaitingSource = (message: OrderMessage): boolean => {
    const replies = repliesOf(message);
    if (replies.length > 0) return replies.every(isWaitingReply);
    return unreplied.has(message.id) || Boolean(sessionOf && requestWaitsAs(message, sessionOf));
  };
  const rest: Array<{ row: T; at: string }> = [];
  const running: Array<{ row: T; message: OrderMessage }> = [];
  const waitingSources: T[] = [];
  const waitingReplies = new Map<string, T[]>();
  const waitingSourceIds = new Set<string>();
  const shownIds = new Set<string>();
  for (const row of rows) {
    const message = messageOf(row);
    if (!message) continue;
    shownIds.add(message.id);
    if (isWaitingSource(message)) waitingSourceIds.add(message.id);
  }
  for (const row of rows) {
    const message = messageOf(row);
    if (!message) {
      rest.push({ row, at: timeOf(row) });
      continue;
    }
    if (isWaitingReply(message)) {
      const sourceId = message.metadata?.sourceMessageId;
      if (sourceId && sourceId !== message.id && shownIds.has(sourceId)) {
        waitingReplies.set(sourceId, [...(waitingReplies.get(sourceId) ?? []), row]);
      } else {
        // Its message is not here (an older page, a thread): it keeps its time.
        rest.push({ row, at: timeOf(row) });
      }
      continue;
    }
    if (waitingSourceIds.has(message.id)) {
      waitingSources.push(row);
      continue;
    }
    if (isReplyBeingWritten(message) && !over.has(message.id)) {
      running.push({ row, message });
      continue;
    }
    rest.push({ row, at: placedAtOf(message, repliesOf(message)) ?? timeOf(row) });
  }
  // Stable: rows that keep their time keep their order; a source and its
  // reply placed at the same moment stay in the order they were made.
  rest.sort((left, right) => left.at.localeCompare(right.at));
  running.sort((left, right) => turnStartOf(left.message).localeCompare(turnStartOf(right.message)));
  const withWaiting = (row: T): T[] => [row, ...(waitingReplies.get(messageOf(row)?.id ?? "") ?? [])];
  return [
    ...rest.flatMap((entry) => withWaiting(entry.row)),
    ...running.flatMap((entry) => withWaiting(entry.row)),
    ...waitingSources.flatMap(withWaiting)
  ];
}

/** Her messages with no reply made yet, to members all writing one begun before them: in her queue at the bottom from
 *  the moment she sends them. Until their replies were made they stood above the live rows, then jumped under them, and
 *  looked sent, then queued (the User, 2026-12-19); a placeholder is no reply. `askedOf`: only those asked of that member. */
export function queuedBeforeReply(messages: readonly OrderMessage[], askedOf?: string): ReadonlySet<string> {
  const since = writingSince(messages);
  const replied = new Set(messages.flatMap((message) => (isReplyTo(message) && !message.metadata?.serverPlaceholder ? [message.metadata!.sourceMessageId!, ...message.metadata?.combinedRequestMessageIds ?? []] : [])));
  return new Set(messages.filter((message) => {
    const asked = message.role === "user" && !replied.has(message.id) ? chatMessageAddressees(message) : [];
    return asked.length > 0 && (!askedOf || asked.includes(askedOf)) && asked.every((id) => (since.get(id) ?? message.createdAt) < message.createdAt);
  }).map((message) => message.id));
}

/** When each member began the reply it writes now (not one marked running that is over); the earliest: a placeholder can come after it. */
function writingSince(messages: readonly OrderMessage[]): Map<string, string> {
  const over = overRunningReplies(messages);
  return new Map(messages.filter((message) => isReplyBeingWritten(message) && message.participantId && !over.has(message.id))
    .map((message) => [message.participantId!, turnStartOf(message)] as const).sort(([, left], [, right]) => right.localeCompare(left)));
}

/** Whether a member writes a reply begun before `message` came: the message waits in its queue (queuedBeforeReply). */
export function writesReplyBegunBefore(messages: readonly OrderMessage[], participantId: string, message: Pick<ChatMessage, "createdAt">): boolean {
  return (writingSince(messages).get(participantId) ?? message.createdAt) < message.createdAt;
}

/** The rows without her messages she removed from her queue (userQueueOf),
 *  wherever a timeline is drawn: they left the chat. */
export function withoutRemovedMessages<T>(rows: readonly T[], messageOf: (row: T) => OrderMessage | undefined, messages: readonly OrderMessage[]): T[] {
  const { removed } = userQueueOf(messages);
  if (removed.size === 0) return [...rows];
  return rows.filter((row) => !removed.has(messageOf(row)?.id ?? ""));
}

/** A row's place when it is not when it was made: a reply's (timelinePlacedAt),
 *  or a message that waited (`replies`: repliesOf), once its members took
 *  it, where the first of them took it. */
function placedAtOf(message: OrderMessage, replies: readonly OrderMessage[]): string | undefined {
  // A member still waiting has not taken it: only those that took it count.
  const taken = replies.filter((reply) => !isWaitingReply(reply));
  if (taken.length === 0) {
    const placed = timelinePlacedAt(message);
    return placed === message.createdAt ? undefined : placed;
  }
  const first = taken.map(timelinePlacedAt).reduce((earliest, at) => (at < earliest ? at : earliest));
  return first > message.createdAt ? first : undefined;
}
