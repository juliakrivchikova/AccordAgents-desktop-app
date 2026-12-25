import { orderTimelineBottom, queuedBeforeReply, withoutRemovedMessages } from "../../shared/timelineBottom";
import { buildSessionsViewIndex, sessionsViewLane } from "../../shared/mainSession";
import type { ChatMessage } from "../../shared/types";
import { hubTurnOfRun, hubTurnRunId } from "../../shared/hubOps";
import { isTakeableMessage, isWaitingReply, userQueueOf, waitingMessagesOfAll, type WaitingMessage } from "../../shared/waitingMessages";
import type { Chat, Member } from "../protocol/chats";
import { isKind, type QueueEntry, type TurnName } from "../queue/entry";
import { turnOf } from "../queue/operations";
import { documentsOf } from "./documents";
import { messagesOf } from "./message";
import type { Row } from "./rows";

/** The rows in the order they are read: by their moment, answers being written last, her messages nobody has taken yet under them. */
export const inOrder = (rows: readonly Row[], messages: readonly ChatMessage[]): Row[] => {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const messageOf = (row: Row): ChatMessage | undefined => byId.get(row.id);
  return orderTimelineBottom(withoutRemovedMessages(rows, messageOf, messages), messageOf, (row) => row.createdAt, messages);
};

/** The rows of a chat without a main session, those of its threads among them. One message is one row, whatever holds it twice. */
export const chatRowsOf = (rows: readonly Row[]): Row[] => {
  const messages = messagesOf(rows, []);
  const byId = new Map(messages.map((message) => [message.id, message]));
  const { apart } = documentsOf(rows);
  // One that waits for its member's turn has no row: the message it answers says so.
  const isSaidElsewhere = (row: Row): boolean => {
    const reply = byId.get(row.id);
    const asked = byId.get(row.sourceMessageId ?? "");
    return Boolean(reply && isWaitingReply(reply) && asked && isTakeableMessage(asked, row.participantId ?? ""));
  };
  const seen = new Set<string>();
  return inOrder(rows, messages).filter((row) => {
    if (seen.has(row.id) || row.hidden || row.compaction || apart[row.id] || isSaidElsewhere(row)) return false;
    seen.add(row.id);
    return true;
  });
};

export const isInThread = (row: Row, rootId: string): boolean => row.id === rootId || row.threadRootId === rootId;

/** A message her members have not all taken, or whose device has not begun with it. */
export interface Wait {
  turn: TurnName;
  /** Where it stands: `behind` its member's running turn, `unsent` on this phone, or with the `device` that starts it. */
  at: "behind" | "unsent" | "device";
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
  /** For whom it waits. Nothing can be done with it before the server knows of them. */
  turns: readonly TurnName[];
  isRemoving: boolean;
  /** Under the last one: takes all of them into the running turns. None are left once she has pressed it. */
  sendAll?: { count: number; turns: readonly SendNow[] };
}

/** What stands under a row besides its own words. Absent for a row with nothing to say. */
export interface RowNote {
  queued?: Queued;
  waits?: readonly Wait[];
  /** Her Stop of this answer is on its way. */
  isStopping?: true;
  /** Answers in the thread it begins. */
  replies?: number;
}

/** Her message is not said to wait for a device longer than this: the device may never come back. */
const DEVICE_WAIT_MS = 30 * 60_000;

interface NotesInput {
  chat: Pick<Chat, "members" | "mainSessionParticipantId">;
  rows: readonly Row[];
  entries: readonly QueueEntry[];
  /** The member whose session is on screen. */
  memberId?: string;
  /** A thread shows no queue: what waits there says so under its words. */
  inThread?: boolean;
  now: number;
}

export const notesOf = ({ chat, rows, entries, memberId, inThread = false, now }: NotesInput): Record<string, RowNote> => {
  const messages = messagesOf(rows, []);
  const waiting = waitingMessagesOfAll(messages);
  const { queued } = userQueueOf(messages);
  const unanswered = queuedBeforeReply(messages, memberId);
  const { stopped, joined } = pressedIn(entries);
  const members = new Map(chat.members?.map((member) => [member.id, member]));
  const isAbout = ({ participantId }: { participantId: string }): boolean => !memberId || participantId === memberId;
  const waitsFor = (id: string): WaitingMessage[] => (waiting.get(id) ?? []).filter(isAbout);
  const nowOf = (messageId: string, wait: WaitingMessage): SendNow | undefined => wait.behind && {
    running: turnOf({ runId: wait.behind.runId, sourceMessageId: wait.behind.messageId, participantId: wait.participantId }, chat.members ?? []) ??
      { runId: hubTurnOfRun(wait.behind.runId), messageId: "", participantId: wait.participantId },
    waiting: nameOf(messageId, wait)
  };

  const main = chat.mainSessionParticipantId;
  const lanes = main && !memberId ? buildSessionsViewIndex(messages, main) : undefined;
  // One sent in a thread stands there, one to another member alone in its session: the chat does not show them.
  const queue = inThread ? [] : rows.filter(({ id, hidden, threadRootId }, index) =>
    !hidden && (!threadRootId || main) && (unanswered.has(id) || (queued.has(id) && waitsFor(id).length > 0)) &&
    (!lanes || sessionsViewLane(messages[index]!, lanes).kind === "main"));
  const sendable = queue.map(({ id }) => waitsFor(id).flatMap((wait) => nowOf(id, wait) ?? [])).filter((turns) => turns.length > 0);
  const inQueue = new Map(queue.map(({ id }, index): [string, Queued] => {
    // The server does not know of the last ones' turns yet.
    const turns = queued.has(id) ? (waiting.get(id) ?? []).map((wait) => nameOf(id, wait)) : [];
    const sendAll = { count: Math.max(1, sendable.length), turns: sendable.flat().filter((turn) => !joined.has(turn.waiting.runId)) };
    return [id, { turns, isRemoving: turns.some((turn) => stopped.has(turn.runId)), ...(index === queue.length - 1 ? { sendAll } : {}) }];
  }));

  const begun = new Set(rows.map((row) => row.runId && hubTurnOfRun(row.runId)));
  const waitsUnder = (row: Row): Wait[] => {
    const behind = waitsFor(row.id).map((wait) => ({ turn: nameOf(row.id, wait), at: "behind" as const, now: nowOf(row.id, wait) }));
    const asked = now - Date.parse(row.createdAt) > DEVICE_WAIT_MS ? [] : requestedOf(row).filter((turn) => isAbout(turn) && !begun.has(turn.runId))
      .map((turn) => ({ turn, at: row.sending?.status === "queued" ? "unsent" as const : "device" as const }));
    return [...behind, ...asked].flatMap((wait) => {
      const member = members.get(wait.turn.participantId);
      return member ? [{ ...wait, member, pressed: stopped.has(wait.turn.runId) || joined.has(wait.turn.runId) }] : [];
    });
  };
  const replies = repliesIn(rows);
  return Object.fromEntries(rows.filter((row) => !row.hidden).flatMap((row): [string, RowNote][] => {
    const inIt = inQueue.get(row.id);
    const waits = inIt ? [] : waitsUnder(row);
    const note: RowNote = {
      ...(inIt ? { queued: inIt } : {}),
      ...(waits.length > 0 ? { waits } : {}),
      ...(row.status === "pending" && row.runId && stopped.has(hubTurnOfRun(row.runId)) ? { isStopping: true } : {}),
      ...(replies.has(row.id) ? { replies: replies.get(row.id) } : {})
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
const pressedIn = (entries: readonly QueueEntry[]): { stopped: ReadonlySet<string>; joined: ReadonlySet<string> } => {
  const pressed = entries.filter((entry) => isKind(entry, "turn.stop")).filter((entry) => entry.status !== "refused").map((entry) => entry.payload);
  return {
    stopped: new Set(pressed.filter((turn) => !turn.sendNow).map((turn) => turn.runId)),
    joined: new Set(pressed.flatMap((turn) => turn.sendNow && turn.waitingRunId ? hubTurnOfRun(turn.waitingRunId) : []))
  };
};

/** A note that a member has finished stands in a thread too, and is no answer. */
const repliesIn = (rows: readonly Row[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const { threadRootId, finishedNote, hidden } of rows) if (threadRootId && !finishedNote && !hidden) counts.set(threadRootId, (counts.get(threadRootId) ?? 0) + 1);
  return counts;
};

/** Her edit of a message in her queue. While it is open, the message and what she sent after it wait. */
export interface QueueEdit {
  editId: string;
  messageId: string;
  turns: readonly TurnName[];
  /** What it says now, with its page elements. */
  content: string;
  /** Set once she has saved. */
  saved?: string;
}

const TAKEN = "This message was already taken.";
const TOO_LATE = "It was already taken as it was: copy your edit to send it again.";
const SERVER_TOO_OLD = "Your server's program is older than this phone's: update it to edit queued messages here.";

/** How an edit stands: still hers, done, or refused with why. */
export const editState = ({ editId, messageId, saved }: QueueEdit, rows: readonly Row[], entries: readonly QueueEntry[]): "open" | "done" | { refused: string } => {
  const row = rows.find(({ id }) => id === messageId);
  const answer = row?.queueEdit?.editId === editId ? row.queueEdit : undefined;
  const states: string[] = Object.values(answer?.states ?? {});
  if (saved !== undefined && (states.includes("saved") || row?.content.trim() === saved)) return "done";
  const unsent = entries.filter((entry) => isKind(entry, "turn.edit")).find((entry) => entry.payload.editId === editId && entry.status === "refused");
  const isTaken = saved === undefined && !userQueueOf(messagesOf(rows, [])).queued.has(messageId);
  if (!unsent && !isTaken && !states.includes("refused")) return "open";
  const reason = unsent ? unsent.lastError : answer?.reason;
  return { refused: reason === "Unknown operation kind." ? SERVER_TOO_OLD : reason && reason !== TAKEN ? reason : TOO_LATE };
};
