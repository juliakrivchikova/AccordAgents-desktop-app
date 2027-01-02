import { randomUUID } from "node:crypto";
import { LOCAL_MESSAGE_METADATA_KEYS, SHARED_CONVERSATION_METADATA_KEYS, type ChatChange } from "./chatChanges";
import { HUB_OP_MAX_BYTES, type HubCard, type HubConversationFields, type HubOp, type HubOpEffect, type HubTurn } from "../../shared/hubOps";
import { isServerNotice } from "../../shared/serverNotices";
import type { HubOpOutcome, HubOpWithdrawal } from "./hubOpsClient";
import type { ChatMessage, Conversation } from "../../shared/types";

/**
 * A device's link to the User's server, as ChatService uses it: where its
 * saves go (as operations queued with the save itself), and how a turn waits
 * for the server (agreements Д1–Д5, Д13).
 */
export interface ChatServerLink {
  /** This device's id on the server (the writer of what it writes). */
  deviceId(): string;
  /** Statements that queue operations, committed with the save that made them. */
  queueSql(ops: HubOp[], condition?: string): string;
  /** Queues operations on their own (a Stop, a claim, a finish). */
  enqueue(ops: HubOp[]): Promise<void>;
  /** Sends what is queued now. */
  nudge(): void;
  /** Resolves once the server answered the operation that wrote this
   *  message: undefined when no operation of this device writes it. */
  messageAccepted(conversationId: string, messageId: string, signal?: AbortSignal): Promise<{ status: "accepted"; seq: number } | { status: "rejected"; reason: string } | undefined>;
  /** Resolves once the server answered this operation. */
  opAnswered(opId: string, signal?: AbortSignal): Promise<HubOpOutcome>;
  /** Takes back an operation nothing sent yet, or says where it stands. */
  withdraw?(opId: string): Promise<HubOpWithdrawal>;
  /** Turns asked of this device's members that nobody took yet, and the
   *  ones this device took and never finished (it stopped or restarted). */
  waitingTurns(): Promise<{ requested: HubTurn[]; claimed: HubTurn[] }>;
  /** A machine's name, for "waiting for …". */
  machineName(machineId: string): string | undefined;
  /** The chat moved to the server whole: what was queued for it is in that move. */
  settleMoved?(conversationId: string): Promise<void>;
  /** Cards not settled yet on the server, in every chat (or in one), and
   *  the place in its order they were read at (undefined: not linked yet). */
  openCards?(conversationId?: string): Promise<{ cards: HubCard[]; head: number } | undefined>;
  /** Resolves once this device has read the feed through `seq`, or after
   *  `timeoutMs` (false then). */
  readThrough?(seq: number, timeoutMs: number): Promise<boolean>;
  /** Whether this device holds a settle of this card it has not sent yet
   *  (what it did with the answer is said already). */
  cardSettleQueued?(conversationId: string, cardId: string): Promise<boolean>;
  /** Whether the linked Hub pins and serves generic file attachments; undefined when unknown/unreachable. */
  fileAttachmentsSupported?(): Promise<boolean | undefined>;
  /** The same of files that go with an answer on a card. */
  writtenFilesSupported?(): Promise<boolean | undefined>;
}

/** Where a device's chat changes wait for the User's server while its link
 *  is stopped (the app quitting, or between two links): the queue the link
 *  sends from, so they go once it starts again. A member's reply that ends
 *  in that moment is otherwise saved here only, and the next save diffs
 *  against it: the server kept the reply running for good (2026-11-22). */
export type ChatServerQueue = Pick<ChatServerLink, "deviceId" | "queueSql" | "enqueue">;

/** Message metadata a device keeps for itself about the server: the turns
 *  the message asked for, a refusal, and a placeholder bubble
 *  for a member that runs elsewhere, shown until that device writes the real
 *  one. Never sent. */
export const SERVER_LOCAL_MESSAGE_KEYS = ["serverTurns", "serverPlaceholder", "serverRejected"] as const;

export function newOpId(): string {
  return `op-${randomUUID()}`;
}

/** The chat's own fields, as the server takes them. */
export function conversationFieldsOf(conversation: Conversation): HubConversationFields {
  const metadata: Record<string, unknown> = {};
  for (const key of SHARED_CONVERSATION_METADATA_KEYS) {
    const value = (conversation.metadata as Record<string, unknown>)?.[key];
    if (value !== undefined) metadata[key] = value;
  }
  return {
    title: conversation.title,
    kind: "chat",
    createdAt: conversation.createdAt,
    ...(conversation.repoPath ? { repoPath: conversation.repoPath } : {}),
    metadata
  };
}

/** A message as it is written to the server: this device's bookkeeping out. */
export function messageForServer(message: ChatMessage): ChatMessage {
  const { metadata, ...rest } = message;
  if (!metadata) return { ...rest };
  const shared: Record<string, unknown> = { ...metadata };
  for (const key of LOCAL_MESSAGE_METADATA_KEYS) delete shared[key];
  for (const key of SERVER_LOCAL_MESSAGE_KEYS) delete shared[key];
  delete shared.reactions;
  return Object.keys(shared).length ? { ...rest, metadata: shared as ChatMessage["metadata"] } : { ...rest };
}

/** What a save changed, as operations for the server. A message this device
 *  may not write (another device's, a placeholder) stays local; the server's
 *  copy replaces it. */
export function chatChangesToOps(
  conversation: Conversation,
  changes: ChatChange[],
  mayWrite: (message: ChatMessage) => boolean
): HubOp[] {
  const conversationId = conversation.id;
  const ops: HubOp[] = [];
  for (const change of changes) {
    switch (change.type) {
      case "conversation.created":
        ops.push({ opId: newOpId(), kind: "conversation.create", conversationId, conversation: conversationFieldsOf(conversation) });
        break;
      case "conversation.updated":
        ops.push({
          opId: newOpId(), kind: "conversation.update", conversationId,
          ...(change.title !== undefined ? { title: change.title } : {}),
          ...(change.repoPath !== undefined ? { repoPath: change.repoPath } : {}),
          ...(change.metadata ? { metadata: change.metadata } : {}),
          ...(change.removedMetadataKeys?.length ? { removedMetadataKeys: change.removedMetadataKeys } : {})
        });
        break;
      case "message.created": {
        const current = conversation.messages.find((message) => message.id === change.message.id) ?? change.message;
        if (!mayWrite(current)) break;
        ops.push({ opId: newOpId(), kind: "message.create", conversationId, message: messageForServer(current) });
        const reactions = current.metadata?.reactions;
        if (reactions && Object.keys(reactions).length) {
          ops.push({ opId: newOpId(), kind: "message.react", conversationId, messageId: current.id,
            added: Object.entries(reactions).flatMap(([emoji, reactors]) => (reactors ?? []).map((reactor) => ({ emoji, reactor }))), removed: [] });
        }
        break;
      }
      case "message.updated": {
        const current = conversation.messages.find((message) => message.id === change.message.id) ?? change.message;
        if (!mayWrite(current)) break;
        ops.push({ opId: newOpId(), kind: "message.update", conversationId, message: messageForServer(current) });
        break;
      }
      case "message.reactions":
        ops.push({ opId: newOpId(), kind: "message.react", conversationId, messageId: change.messageId, added: change.added, removed: change.removed });
        break;
      case "message.removed":
        ops.push({ opId: newOpId(), kind: "message.remove", conversationId, messageId: change.messageId });
        break;
    }
  }
  return ops;
}

/** Where a message stands in the server's order (absent: not accepted yet). */
export function serverSeqOf(message: ChatMessage): number | undefined {
  const value = message.metadata?.serverSeq;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Messages in the server's order; those it has not accepted yet come last,
 *  in the order they were written here. A member's reply bubble that ended
 *  here without the server ever taking a reply (a run that failed before it
 *  started) never will: it stands where it was written, by its time among the
 *  server's messages. Kept last, it read as the member's newest reply for
 *  good: its status showed Error, and a message without an @ went to it. */
export function sortByServerOrder(messages: ChatMessage[]): ChatMessage[] {
  const entries = messages.map((message, index) => {
    const at = Date.parse(message.createdAt);
    return { message, index, seq: serverSeqOf(message), at, settled: serverSeqOf(message) === undefined && endedHereForGood(message) && Number.isFinite(at) };
  });
  const seqById = new Map(entries.filter((entry) => entry.seq !== undefined).map((entry) => [entry.message.id, entry.seq!]));
  const accepted = entries.filter((entry) => entry.seq !== undefined)
    .sort((left, right) => left.seq! - right.seq! || left.index - right.index);
  // Never above the message it answers, whatever the devices' clocks say.
  const settled = entries.filter((entry) => entry.settled)
    .map((entry) => ({ ...entry, after: seqById.get(entry.message.metadata?.sourceMessageId ?? entry.message.metadata?.parentMessageId ?? "") ?? Number.NEGATIVE_INFINITY }))
    .sort((left, right) => left.at - right.at || left.index - right.index);
  const waiting = entries.filter((entry) => entry.seq === undefined && !entry.settled);
  const ordered: ChatMessage[] = [];
  let next = 0;
  for (const entry of accepted) {
    const at = Number.isFinite(entry.at) ? entry.at : Number.NEGATIVE_INFINITY;
    while (next < settled.length && settled[next].at < at && entry.seq! > settled[next].after) ordered.push(settled[next++].message);
    ordered.push(entry.message);
  }
  while (next < settled.length) ordered.push(settled[next++].message);
  for (const entry of waiting) ordered.push(entry.message);
  return ordered;
}

/** A reply bubble this device made for a turn the server runs, that ended here
 *  (failed or stopped before the turn started): the server never gets it. */
function endedHereForGood(message: ChatMessage): boolean {
  return message.metadata?.serverPlaceholder === true && message.status !== "pending";
}

/** A turn as a message keeps it: what the device needs to show "taken to
 *  work" (Д5) and to stop it. */
export interface ChatServerTurnMark {
  runId: string;
  state: HubTurn["state"];
  executorDeviceId?: string;
  stopRequested?: boolean;
  outcome?: HubTurn["outcome"];
}

export function turnMark(turn: HubTurn): ChatServerTurnMark {
  return {
    runId: turn.runId,
    state: turn.state,
    ...(turn.executorDeviceId ? { executorDeviceId: turn.executorDeviceId } : {}),
    ...(turn.stopRequestedAt ? { stopRequested: true } : {}),
    ...(turn.outcome ? { outcome: turn.outcome } : {})
  };
}

const TURN_STAGE: Record<HubTurn["state"], number> = { requested: 0, claimed: 1, stopped: 2, finished: 2 };

/** A turn on the server only moves forward (requested, claimed, then stopped
 *  or finished): of the stored marks (`a`, written as the feed said) and an
 *  older copy's (`b`), each turn keeps the furthest one, so an older copy of
 *  the message never takes it back; another turn of the same member in the
 *  older copy is an earlier one, and the stored mark stays. */
export function furthestTurnMarks(
  a: Record<string, ChatServerTurnMark> | undefined,
  b: Record<string, ChatServerTurnMark> | undefined
): Record<string, ChatServerTurnMark> | undefined {
  if (!a || !b) return a ?? b;
  const merged: Record<string, ChatServerTurnMark> = { ...a };
  for (const [participantId, mark] of Object.entries(b)) {
    const other = merged[participantId];
    const further = !other || (other.runId === mark.runId && (TURN_STAGE[mark.state] > TURN_STAGE[other.state] ||
      (TURN_STAGE[mark.state] === TURN_STAGE[other.state] && Boolean(mark.stopRequested || mark.outcome) && !(other.stopRequested || other.outcome))));
    if (further) merged[participantId] = mark;
  }
  return merged;
}

/** The turns an effect carries (to keep their marks on the messages). */
export function turnsOfEffect(effect: HubOpEffect): HubTurn[] {
  if (effect.kind === "message.create") return effect.turns ?? [];
  if (effect.kind === "turn.request" || effect.kind === "turn.claim" || effect.kind === "turn.stop" || effect.kind === "turn.withdraw" || effect.kind === "turn.finish") {
    return [effect.turn];
  }
  return [];
}

const IMPORT_PAGE_BYTES = Math.floor(HUB_OP_MAX_BYTES * 0.8);
const IMPORT_PAGE_MESSAGES = 200;

/** A whole chat as the writes that bring it to the User's server at once
 *  (`chat.import`, which only the computer that holds the chat writes, and
 *  which rings nobody): its fields with the first page, its messages in
 *  order, the order with the last page, or alone after it when that page
 *  would be too large. Used for the one-time move of the chats to a server
 *  and for a chat imported from a CLI thread. */
export function chatImportOps(conversation: Conversation, messages: ChatMessage[] = conversation.messages): HubOp[] {
  const fields = { ...conversationFieldsOf(conversation), updatedAt: conversation.updatedAt };
  const moved = messages.map(messageForImport);
  const order = moved.map((message) => message.id);
  const pages: ChatMessage[][] = [];
  let current: ChatMessage[] = [];
  let bytes = 0;
  for (const message of moved) {
    const size = Buffer.byteLength(JSON.stringify(message));
    if (current.length > 0 && (bytes + size > IMPORT_PAGE_BYTES || current.length >= IMPORT_PAGE_MESSAGES)) {
      pages.push(current);
      current = [];
      bytes = 0;
    }
    current.push(message);
    bytes += size;
  }
  pages.push(current);
  const ops: HubOp[] = [];
  for (let index = 0; index < pages.length; index += 1) {
    const last = index === pages.length - 1;
    const withOrder = last && Buffer.byteLength(JSON.stringify(order)) + bytesOf(pages[index]!) < IMPORT_PAGE_BYTES;
    ops.push({
      opId: newOpId(), kind: "chat.import", conversationId: conversation.id, messages: pages[index]!,
      ...(index === 0 ? { conversation: fields } : {}),
      ...(withOrder ? { order } : {})
    });
    if (last && !withOrder) ops.push({ opId: newOpId(), kind: "chat.import", conversationId: conversation.id, messages: [], order });
  }
  return ops;
}

function bytesOf(messages: ChatMessage[]): number {
  return messages.reduce((sum, message) => sum + Buffer.byteLength(JSON.stringify(message)), 0);
}

/** A message as it moves to the server: this device's bookkeeping out,
 *  reactions kept (they are the chat's). */
function messageForImport(message: ChatMessage): ChatMessage {
  const { metadata, ...rest } = message;
  if (!metadata) return { ...rest };
  const shared: Record<string, unknown> = { ...metadata };
  for (const key of LOCAL_MESSAGE_METADATA_KEYS) delete shared[key];
  delete shared.serverSeq;
  // Only a server writes a message from another chat or a task's notice: it says so to the next.
  if (!isServerNotice(message)) delete shared.serverWriter;
  return Object.keys(shared).length ? { ...rest, metadata: shared as ChatMessage["metadata"] } : { ...rest };
}
