import { orderTimelineBottom, overRunningReplies, queuedBeforeReply, withoutRemovedMessages } from "../../shared/timelineBottom";
import { buildSessionsViewIndex, sessionsViewLane } from "../../shared/mainSession";
import type { ChatMessage } from "../../shared/types";
import { hubTurnOfRun, hubTurnRunId } from "../../shared/hubOps";
import { isTakeableMessage, isWaitingReply, userQueueOf, waitingMessagesOfAll, waitingRequests, type WaitingMessage } from "../../shared/waitingMessages";
import type { Chat, Member } from "../protocol/chats";
import { isKind, type QueueEntry, type TurnName } from "../queue/entry";
import { turnOf } from "../queue/operations";
import type { ChatDocuments } from "./documents";
import { messagesOf } from "./message";
import { withListed, type Row } from "./rows";

/** The rows in the order they are read: by their moment, answers being written last, her messages nobody has taken yet under them. `memberId`: whose session it is, where what others ask of it waits there too. */
export const inOrder = (rows: readonly Row[], messages: readonly ChatMessage[], memberId?: string): Row[] => {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const messageOf = (row: Row): ChatMessage | undefined => byId.get(row.id);
  return orderTimelineBottom(withoutRemovedMessages(rows, messageOf, messages), messageOf, (row) => row.createdAt, withoutRefused(rows, messages), memberId);
};

/** One her server refused waits for nobody. The shared rules know no such message: they would keep it in her queue. */
const withoutRefused = (rows: readonly Row[], messages: readonly ChatMessage[]): readonly ChatMessage[] => {
  const refused = new Set(rows.filter(({ sending }) => sending?.status === "refused").map(({ id }) => id));
  return refused.size === 0 ? messages : messages.filter(({ id }) => !refused.has(id));
};

type Apart = ChatDocuments["apart"];

/** The rows that stand in a chat without a main session or in one of its threads. One message is one row, whatever holds it twice. */
const standing = (rows: readonly Row[], messages: readonly ChatMessage[], apart: Apart): Row[] => {
  const byId = new Map(messages.map((message) => [message.id, message]));
  // One that waits for its member's turn has no row: the message it answers says so.
  const isSaidElsewhere = (row: Row): boolean => {
    const reply = byId.get(row.id);
    const asked = byId.get(row.sourceMessageId ?? "");
    return Boolean(reply && isWaitingReply(reply) && asked && isTakeableMessage(asked, row.participantId ?? ""));
  };
  const seen = new Set<string>();
  return withoutRemovedMessages(rows, ({ id }) => byId.get(id), messages).filter((row) => {
    if (seen.has(row.id) || row.hidden || row.compaction || apart[row.id] || isSaidElsewhere(row)) return false;
    seen.add(row.id);
    return true;
  });
};

/** Those rows in their order. `apart`: phone.documents has them. */
export const chatRowsOf = (rows: readonly Row[], apart: Apart): Row[] => {
  const messages = messagesOf(rows, []);
  return inOrder(standing(rows, messages, apart), messages);
};

export const isInThread = (row: Row, rootId: string): boolean => row.id === rootId || row.threadRootId === rootId;

/** A message her members have not all taken, or whose device has not begun with it. */
export interface Wait {
  turn: TurnName;
  /** Where it stands: `behind` its member's running turn, or with the `device` that starts it. */
  at: "behind" | "device";
  member: Member;
  /** Takes it into the running turn. */
  now?: SendNow;
  pressed: boolean;
}

export interface SendNow {
  running: TurnName;
  waiting: TurnName;
}

/** A message of hers nobody has taken yet: it stands in her queue at the bottom. */
export interface Queued {
  /** The turns it waits in, which Send now and an edit are asked of: none before the server knows of them. */
  turns: readonly TurnName[];
  /** These, and those no device has begun: all that Remove takes it back from. */
  asked: readonly TurnName[];
  isRemoving: boolean;
  /** Under the last one: takes all of them into the running turns. None are left once she has pressed it. */
  sendAll?: { count: number; turns: readonly SendNow[] };
}

/** What stands under a row besides its own words. Absent for a row with nothing to say. */
export interface RowNote {
  queued?: Queued;
  waits?: readonly Wait[];
  /** Still on this phone: the turns it asks for, which are what is taken back. */
  unsent?: readonly TurnName[];
  /** Names in it that are no member's. */
  unknown?: readonly string[];
  /** Her Stop of this answer is on its way. */
  isStopping?: true;
  /** Answers in the thread it begins. */
  replies?: number;
}

/** A turn her message asked for is waited for so long: its member's device may never come back. */
const ASKED_KEPT_MS = 30 * 60_000;

/** A message still on this phone waits for as long as it takes. */
export const isAwaited = ({ turns, createdAt }: Row, now: number): boolean => !turns || now - Date.parse(createdAt) < ASKED_KEPT_MS;

/** The turns a message of hers asks for of which no row speaks yet: the member's device has not taken them, or the message itself is still on its way. */
export const notBegunIn = (rows: readonly Row[]): (row: Row) => TurnName[] => {
  const begun = new Set(rows.map((row) => row.runId && hubTurnOfRun(row.runId)));
  return (row) => requestedOf(row).filter((turn) => !begun.has(turn.runId));
};

interface NotesInput {
  chat: Pick<Chat, "members" | "mainSessionParticipantId" | "activity">;
  rows: readonly Row[];
  apart: Apart;
  entries: readonly QueueEntry[];
  /** The member whose session is on screen. */
  memberId?: string;
  /** A thread shows no queue: what waits there says so under its words. */
  inThread?: boolean;
  now: number;
}

export const notesOf = ({ chat, rows, apart, entries, memberId, inThread = false, now }: NotesInput): Record<string, RowNote> => {
  const messages = messagesOf(rows, []);
  // The turn a message waits for can have begun above the page.
  const all = withListed(rows, chat);
  const known = messagesOf(all, []);
  // One that is over by what came after it is not what her message waits for.
  const over = overRunningReplies(known);
  const current = known.filter(({ id }) => !over.has(id));
  const waiting = waitingMessagesOfAll(current);
  const requests = memberId ? waitingRequests(current, memberId) : undefined;
  const { queued } = userQueueOf(known);
  const unanswered = queuedBeforeReply(withoutRefused(rows, known), memberId);
  const { stopped, joined } = pressedIn(entries);
  const members = new Map(chat.members?.map((member) => [member.id, member]));
  const isAbout = ({ participantId }: { participantId: string }): boolean => !memberId || participantId === memberId;
  const waitsFor = (id: string): readonly WaitingMessage[] => {
    const request = requests?.get(id);
    return request ? [request] : (waiting.get(id) ?? []).filter(isAbout);
  };
  const nowOf = (messageId: string, wait: WaitingMessage): SendNow | undefined => wait.behind && {
    running: turnOf({ runId: wait.behind.runId, sourceMessageId: wait.behind.messageId, participantId: wait.participantId }, chat.members ?? []) ??
      { runId: hubTurnOfRun(wait.behind.runId), messageId: "", participantId: wait.participantId },
    waiting: nameOf(messageId, wait)
  };
  const notBegun = notBegunIn(all);

  const main = chat.mainSessionParticipantId;
  const lanes = main && !memberId ? buildSessionsViewIndex(messages, main) : undefined;
  // One sent in a thread stands there, one to another member alone in its session: the chat does not show them.
  const queue = inThread ? [] : rows.filter(({ id, hidden, threadRootId }, index) =>
    !hidden && (!threadRootId || main) && (unanswered.has(id) || (queued.has(id) && waitsFor(id).length > 0)) &&
    (!lanes || sessionsViewLane(messages[index]!, lanes).kind === "main"));
  const inQueue = new Map(queue.map((row): [string, Queued] => {
    const turns = queued.has(row.id) ? (waiting.get(row.id) ?? []).map((wait) => nameOf(row.id, wait)) : [];
    const asked = [...turns, ...notBegun(row)];
    return [row.id, { turns, asked, isRemoving: asked.length > 0 && asked.every(({ runId }) => stopped.has(runId)) }];
  }));
  const sendable = queue.filter(({ id }) => !inQueue.get(id)!.isRemoving).map(({ id }) => waitsFor(id).flatMap((wait) => nowOf(id, wait) ?? [])).filter((turns) => turns.length > 0);
  const last = queue.at(-1)?.id;
  if (last) inQueue.set(last, { ...inQueue.get(last)!, sendAll: { count: Math.max(1, sendable.length), turns: sendable.flat().filter((turn) => !joined.has(turn.waiting.runId)) } });

  const waitsUnder = (row: Row): Wait[] => {
    const behind = waitsFor(row.id).map((wait) => ({ turn: nameOf(row.id, wait), at: "behind" as const, now: nowOf(row.id, wait) }));
    const asked = isAwaited(row, now) ? notBegun(row).filter(isAbout).map((turn) => ({ turn, at: "device" as const })) : [];
    return [...behind, ...asked].flatMap((wait) => {
      const member = members.get(wait.turn.participantId);
      return member ? [{ ...wait, member, pressed: stopped.has(wait.turn.runId) || joined.has(wait.turn.runId) }] : [];
    });
  };
  const unknown = new Map(entries.filter((entry) => isKind(entry, "message.created")).map(({ eventId, hubDelivery }) => [eventId, hubDelivery?.unknownHandles]));
  const replies = main ? undefined : repliesIn(standing(rows, messages, apart));
  return Object.fromEntries(rows.filter((row) => !row.hidden).flatMap((row): [string, RowNote][] => {
    const inIt = inQueue.get(row.id);
    const isUnsent = row.sending?.status === "queued";
    const waits = inIt || isUnsent ? [] : waitsUnder(row);
    const note: RowNote = {
      ...(inIt ? { queued: inIt } : {}),
      ...(isUnsent ? { unsent: requestedOf(row) } : {}),
      ...(waits.length > 0 ? { waits } : {}),
      ...(unknown.get(row.id)?.length ? { unknown: unknown.get(row.id) } : {}),
      ...(row.status === "pending" && row.runId && stopped.has(hubTurnOfRun(row.runId)) ? { isStopping: true } : {}),
      ...(replies?.has(row.id) ? { replies: replies.get(row.id) } : {})
    };
    return Object.keys(note).length > 0 ? [[row.id, note]] : [];
  }));
};

const nameOf = (messageId: string, { runId, participantId }: WaitingMessage): TurnName => ({ runId: hubTurnOfRun(runId), messageId, participantId });

/** The turns her message asks for that no device has taken: as the server says, or, before its page does, as the phone sent it. */
const requestedOf = ({ id, role, turns, addressees, sending }: Row): TurnName[] => {
  if (role !== "you" || sending?.status === "refused") return [];
  if (turns) return turns.filter((turn) => turn.state === "requested").map(({ runId, participantId }) => ({ runId, messageId: id, participantId }));
  return sending ? (addressees ?? []).map((participantId) => ({ runId: hubTurnRunId(id, participantId), messageId: id, participantId })) : [];
};

/** What she has pressed that her server did not refuse: the turns she stops, and the waiting ones she lets join a running turn. */
export const pressedIn = (entries: readonly QueueEntry[]): { stopped: ReadonlySet<string>; joined: ReadonlySet<string> } => {
  const pressed = entries.filter((entry) => isKind(entry, "turn.stop")).filter((entry) => entry.status !== "refused").map((entry) => entry.payload);
  return {
    stopped: new Set(pressed.filter((turn) => !turn.sendNow).map((turn) => turn.runId)),
    joined: new Set(pressed.flatMap((turn) => turn.sendNow && turn.waitingRunId ? hubTurnOfRun(turn.waitingRunId) : []))
  };
};

/** A note that a member has finished stands in a thread too, and is no answer. */
const repliesIn = (rows: readonly Row[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const { threadRootId, finishedNote } of rows) if (threadRootId && !finishedNote) counts.set(threadRootId, (counts.get(threadRootId) ?? 0) + 1);
  return counts;
};
