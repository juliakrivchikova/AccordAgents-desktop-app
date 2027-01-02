import { HUB_UNKNOWN_OP_KIND, QUEUE_EDIT_TOO_LATE } from "../../shared/hubOps";
import { userQueueOf } from "../../shared/waitingMessages";
import { isKind, type NewEntry, type QueueEntry, type TurnName } from "../queue/entry";
import { editQueued } from "../queue/operations";
import { messagesOf } from "./message";
import type { Row } from "./rows";

/** Her edit of a message in her queue. While it is open, the message and what she sent after it wait. */
export interface QueueEdit {
  editId: string;
  chatId: string;
  messageId: string;
  turns: readonly TurnName[];
  /** All it asked for, those no device has taken yet too: removing it stops them. */
  asked: readonly TurnName[];
  /** What it says now, with its page elements. */
  content: string;
  /** Set once she has saved. */
  saved?: string;
  /** With files: its members' answer alone says that it is done. */
  withFiles?: boolean;
  /** Its members were told to go on without her. */
  isReleased?: true;
}

const TOO_LATE = "It was already taken as it was: copy your edit to send it again.";
const SERVER_TOO_OLD = "Your server's program is older than this phone's: update it to edit queued messages here.";

/** How an edit stands: still hers, done, or refused with why. One member that did not take it is enough to tell her. */
export const editState = ({ editId, messageId, saved, withFiles }: QueueEdit, rows: readonly Row[], entries: readonly QueueEntry[]): "open" | "done" | { refused: string } => {
  const row = rows.find(({ id }) => id === messageId);
  const answer = row?.queueEdit?.editId === editId ? row.queueEdit : undefined;
  const states: string[] = Object.values(answer?.states ?? {});
  const unsent = entries.filter((entry) => isKind(entry, "turn.edit")).find((entry) => entry.payload.editId === editId && entry.status === "refused");
  const isTaken = saved === undefined && !userQueueOf(messagesOf(rows, [])).queued.has(messageId);
  if (!unsent && !isTaken && !states.includes("refused")) return saved !== undefined && (states.includes("saved") || (!withFiles && row?.content.trim() === saved)) ? "done" : "open";
  const reason = unsent ? unsent.lastError : answer?.reason;
  return { refused: reason === HUB_UNKNOWN_OP_KIND ? SERVER_TOO_OLD : reason && reason !== QUEUE_EDIT_TOO_LATE ? reason : TOO_LATE };
};

/** Its members go on: with the message as it was, unless she has saved. */
export const releaseOf = (edit: QueueEdit | undefined): NewEntry[] =>
  edit && edit.saved === undefined && !edit.isReleased ? editQueued(edit.chatId, edit.turns, { editId: edit.editId, action: "cancel" }) : [];
