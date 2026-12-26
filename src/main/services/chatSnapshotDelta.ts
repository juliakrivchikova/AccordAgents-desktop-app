import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import type { ChatMessage, Conversation, ConversationUpdate } from "../../shared/types";
import { isPendingReply, isWaitingChoice } from "../../shared/chatActiveRuns";
import { isOpenUrgentAlertMessage } from "../../shared/urgentAlerts";
import { chatLastMessageAtOf, chatNewsAtOf } from "../../shared/chatLastMessage";
import { chatWorkWaitsForUser } from "../../shared/chatWaitsForUser";
import { CONVERSATION_UPDATE_TAIL_SIZE } from "../../shared/conversationUpdates";
import type { SavedMessageRow } from "./storage";

/** One message of an emitted snapshot in serialized form. `hash` is what
 *  storage compares, `bytes` the size of its JSON; `message` is the parsed copy
 *  the snapshot holds. `json` is there only on a row serialized for this
 *  snapshot: a row kept for the next one drops it (retainedSnapshotRow), and
 *  storage serializes `message` again if it must write the row. Rows are shared
 *  between consecutive snapshots while the message is unchanged, so nothing may
 *  mutate `message`. */
export interface SnapshotMessageRow extends SavedMessageRow {
  bytes: number;
  message: ChatMessage;
}

export interface ConversationSnapshotBuild {
  /** Immutable copy of the conversation for persistence and the phone paths. */
  snapshot: Conversation;
  rows: SnapshotMessageRow[];
  /** What the renderer receives: the full snapshot when there is no previous
   *  state to diff against, otherwise the changed messages plus the newest
   *  window with a delta descriptor. */
  update: ConversationUpdate;
  /** Diagnostics: which message ids the delta carries as changed or removed. */
  changedMessageIds: string[];
  removedMessageIds: string[];
}

/** Deep copy of everything but the messages. */
export function cloneConversationBody(conversation: Conversation): Conversation {
  return JSON.parse(JSON.stringify({ ...conversation, messages: [] })) as Conversation;
}

/**
 * Builds the snapshot of a conversation that a mutation produced. Canonical messages share their previous rows by reference. A mutable live
 * message may have changed in place, so compare it with its saved copy
 * before reusing its hash. The snapshot never owns a caller's mutable row.
 */
export function buildConversationSnapshot(
  conversation: Conversation,
  previousRows: SnapshotMessageRow[] | undefined,
  tailSize = CONVERSATION_UPDATE_TAIL_SIZE
): ConversationSnapshotBuild {
  const previousById = new Map<string, SnapshotMessageRow>();
  for (const row of previousRows ?? []) {
    previousById.set(row.id, row);
  }
  const changedMessageIds: string[] = [];
  const seenIds = new Set<string>();
  // A message the previous snapshot had that now stands before one it stood
  // after, older than the newest window: a delta cannot say so (the window
  // keeps its order), so the renderer gets the whole order once instead.
  const olderStart = Math.max(0, conversation.messages.length - Math.max(0, tailSize));
  let furthestPrevious = -1;
  let reorderedOlder = false;
  const rows = conversation.messages.map((message, index): SnapshotMessageRow => {
    seenIds.add(message.id);
    const previous = previousById.get(message.id);
    if (previous) {
      if (previous.index < furthestPrevious && index < olderStart) reorderedOlder = true;
      furthestPrevious = Math.max(furthestPrevious, previous.index);
    }
    if (previous && (previous.message === message || isDeepStrictEqual(previous.message, message))) {
      return previous.index === index ? previous : { ...previous, index };
    }
    const json = JSON.stringify(message);
    // A kept row has no JSON to compare: its hash stands for it.
    const hash = createHash("sha1").update(json).digest("hex");
    if (previous && previous.hash === hash) {
      return previous.index === index ? previous : { ...previous, index };
    }
    changedMessageIds.push(message.id);
    return {
      index,
      id: message.id,
      createdAt: message.createdAt,
      json,
      bytes: Buffer.byteLength(json),
      hash,
      message: snapshotMessage(json)
    };
  });
  const removedMessageIds = (previousRows ?? [])
    .filter((row) => !seenIds.has(row.id))
    .map((row) => row.id);
  const body = cloneConversationBody(conversation);
  const snapshot: Conversation = { ...body, messages: rows.map((row) => row.message) };
  if (!previousRows || reorderedOlder) {
    return { snapshot, rows, update: snapshot, changedMessageIds, removedMessageIds };
  }
  const tailStart = Math.max(0, rows.length - Math.max(0, tailSize));
  const changed = new Set(changedMessageIds);
  const changedOlder = rows.slice(0, tailStart).filter((row) => changed.has(row.id));
  const tail = rows.slice(tailStart);
  const newsAt = chatNewsAtOf(body.metadata, rows, (row) => row.message);
  const update: ConversationUpdate = {
    ...body,
    messages: [...changedOlder, ...tail].map((row) => row.message),
    messageDelta: {
      changedIds: changedMessageIds,
      rowHashes: Object.fromEntries([...changedOlder, ...tail].map((row) => [row.id, row.hash])),
      totalMessages: rows.length,
      tailCount: tail.length,
      removedIds: removedMessageIds,
      replyPending: rows.some((row) => isPendingReply(row.message)),
      waitingChoice: rows.some((row) => isWaitingChoice(row.message)),
      waitsForUser: chatWorkWaitsForUser(snapshot),
      openUrgentAlert: rows.some((row) => isOpenUrgentAlertMessage(row.message)),
      ...withLastMessageAt(chatLastMessageAtOf(rows, (row) => row.message)),
      ...(newsAt ? { newsAt } : {})
    }
  };
  return { snapshot, rows, update, changedMessageIds, removedMessageIds };
}

const snapshotMessages = new WeakSet<ChatMessage>();

export function isSnapshotMessage(message: ChatMessage): boolean {
  return snapshotMessages.has(message);
}

function snapshotMessage(json: string): ChatMessage {
  const copy = JSON.parse(json) as ChatMessage;
  snapshotMessages.add(copy);
  if (process.env.NODE_ENV === "development" || process.env.NODE_TEST_CONTEXT) freezeTree(copy);
  return copy;
}

function freezeTree(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) freezeTree(child);
  Object.freeze(value);
}

function withLastMessageAt(lastMessageAt: string | undefined): { lastMessageAt?: string } {
  return lastMessageAt ? { lastMessageAt } : {};
}

/** A row as it is kept for the next snapshot: everything but its JSON, which
 *  storage can serialize again from `message`. The row itself when it has no
 *  JSON already. */
export function retainedSnapshotRow(row: SnapshotMessageRow): SnapshotMessageRow {
  if (row.json === undefined) return row;
  const { json: _json, ...retained } = row;
  return retained;
}

/** Bytes of serialized message JSON a row set stands for, whether or not its
 *  rows still hold that JSON. */
export function snapshotRowsBytes(rows: SnapshotMessageRow[]): number {
  let total = 0;
  for (const row of rows) {
    total += row.bytes;
  }
  return total;
}
