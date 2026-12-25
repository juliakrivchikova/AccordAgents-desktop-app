import { HUB_UNKNOWN_OP_KIND, type HubOp, type HubOpResult } from "../../shared/hubOps";
import { failureOf, type Failure } from "../protocol/failures";
import type { Server } from "../protocol/server";
import { bytesOf, fits, tooLarge } from "./cut";
import { isOwed, type QueueEntry } from "./entry";
import { uploadFiles } from "./message";
import { hasFiles, operationOf } from "./operations";
import type { SendLog } from "./send-log";

export interface SendDeps {
  server: Pick<Server, "sendOps" | "upload" | "health">;
  hubServer: string;
  /** Every entry kept, as it stands now. */
  entries(): readonly QueueEntry[];
  /** Changes an entry that is still owed; one answered or replaced meanwhile stays as it is. */
  change(eventId: string, change: (entry: QueueEntry) => QueueEntry): Promise<void>;
  /** Handles of a chat's members (message.ts). */
  handlesOf(conversationId: string, participantIds: readonly string[]): string[];
  log: Pick<SendLog, "note">;
  /** The phone was closed or paired with another server: nothing more goes from here. */
  isStopped(): boolean;
}

/**
 * Sends what she did, in the order she did it, request after request, until
 * nothing can go: each entry waits for the server's own word about it. Taken,
 * or a repeat of one it took, is sent; rejected is refused with its reason;
 * no answer keeps it waiting. Returns why it stopped, if something failed.
 */
export const sendOwed = async (deps: SendDeps): Promise<Failure | undefined> => {
  const failed = new Set<string>();
  const forOlderServer = new Set<string>();
  let failure: Failure | undefined;

  const refuse = async (entry: QueueEntry, reason: string, logged?: Pick<Failure, "reason"> & { cause: "refused" | "phone" }): Promise<void> => {
    await deps.change(entry.eventId, (kept) => ({ ...kept, status: "refused", lastError: reason, attempts: kept.attempts + 1 }));
    if (logged) deps.log.note(entry, logged);
  };
  const fail = async (entry: QueueEntry, why: Failure): Promise<void> => {
    failed.add(entry.eventId);
    failure = why;
    const attempt = entry.attempts + 1;
    await deps.change(entry.eventId, (kept) => ({ ...kept, attempts: attempt, lastError: why.reason, failedAt: new Date().toISOString() }));
    deps.log.note(entry, { cause: why.cause, reason: why.detail ?? why.reason, attempt });
  };

  /** An entry as it stands now, if it may still go: gone, answered or replaced meanwhile, it does not. */
  const stillOwed = (eventId: string): QueueEntry | undefined => deps.entries().find((item) => item.eventId === eventId && isOwed(item));

  /** The next request: as many ready operations as fit in it. Empty when nothing can go. */
  const nextRequest = async (): Promise<Array<{ entry: QueueEntry; op: HubOp }>> => {
    const request: Array<{ entry: QueueEntry; op: HubOp }> = [];
    // The chats in which something waits for the answer to this request: nothing she did there later overtakes it.
    const waiting = new Set<string>();
    let size = 0;
    for (const { eventId } of deps.entries().filter((item) => isOwed(item) && !failed.has(item.eventId)).sort(inOrder)) {
      // Files went up, or the database was written, since the list was made.
      const entry = stillOwed(eventId);
      if (!entry) continue;
      if (entry.hubServer && entry.hubServer !== deps.hubServer) {
        await refuse(entry, "Written for another server, so it was not sent to this one.");
        continue;
      }
      const parents = parentsOf(entry, deps.entries());
      const refused = parents.find((parent) => parent.status === "refused");
      if (refused) {
        await refuse(entry, refused.kind === "conversation.create" ? `The chat was not created${refused.lastError ? `: ${refused.lastError}` : "."}` : "The message it belongs to was not taken.");
        continue;
      }
      const owed = parents.filter(isOwed);
      // What the phone could not send holds back only what belongs to it.
      if (owed.some((parent) => !failed.has(parent.eventId))) waiting.add(entry.conversationId);
      if (owed.length > 0 || waiting.has(entry.conversationId)) continue;
      // Files take their time to go up: what is ready goes before them.
      if (request.length > 0 && hasFiles(entry) && !entry.op) break;
      let op: HubOp | undefined;
      try {
        op = await readyOp(deps, entry, () => !deps.isStopped() && stillOwed(eventId) !== undefined);
      } catch (error) {
        const why = failureOf(error);
        await fail(entry, why);
        // What the phone itself could not do says nothing about the others. Otherwise nothing she did later goes before this.
        if (why.cause === "phone") continue;
        return [];
      }
      // Taken back while its files went up.
      if (!op || !stillOwed(eventId)) continue;
      if (forOlderServer.has(eventId)) op = asOlderSendNow(op);
      const bytes = bytesOf(op);
      const excess = tooLarge(bytes);
      if (excess) {
        await refuse(entry, excess, { cause: "phone", reason: excess });
        continue;
      }
      if (!fits({ count: request.length, bytes: size }, bytes)) break;
      request.push({ entry, op });
      size += bytes;
    }
    return request.filter(({ entry }) => stillOwed(entry.eventId));
  };

  const settle = async (entry: QueueEntry, op: HubOp, result: HubOpResult | undefined): Promise<void> => {
    if (!result) return fail(entry, { cause: "http", reason: "Your server answered without a word about it." });
    if (result.status !== "rejected") {
      const { seq, status } = result;
      return deps.change(entry.eventId, ({ lastError: _, ...kept }) => ({ ...kept, status: "acked", attempts: kept.attempts + 1, ack: { seq, status } }));
    }
    if (op.kind === "turn.sendNow" && result.reason === HUB_UNKNOWN_OP_KIND) {
      forOlderServer.add(entry.eventId);
      return undefined;
    }
    return refuse(entry, result.reason, { cause: "refused", reason: `Your server did not take it: ${result.reason}` });
  };

  while (!deps.isStopped()) {
    const request = await nextRequest();
    if (request.length === 0 || deps.isStopped()) break;
    let results: HubOpResult[];
    try {
      results = await deps.server.sendOps(request.map((item) => item.op));
    } catch (error) {
      const why = failureOf(error);
      for (const { entry } of request) await fail(entry, why);
      break;
    }
    for (const { entry, op } of request) await settle(entry, op, results.find((result) => result.opId === op.opId));
  }
  return failure;
};

/** By the moment she did it; entries of one moment keep the order they were written in. */
const inOrder = (left: QueueEntry, right: QueueEntry): number => left.order - right.order || left.eventId.localeCompare(right.eventId);

/** What has to be taken before this one: the entry it names, and for all she does in a chat started here, that chat. */
const parentsOf = (entry: QueueEntry, entries: readonly QueueEntry[]): QueueEntry[] => entries.filter((item) => item.eventId !== entry.eventId &&
  (item.eventId === entry.dependsOn || (item.kind === "conversation.create" && item.conversationId === entry.conversationId)));

/** A message with files becomes an operation once they are up, and stays that one: a second attempt sends the same bytes and the same ids. Undefined: not `isWanted` any more. */
const readyOp = async (deps: SendDeps, entry: QueueEntry, isWanted: () => boolean): Promise<HubOp | undefined> => {
  if (entry.op) return entry.op;
  const handles = deps.handlesOf(entry.conversationId, entry.hubDelivery?.targets ?? []);
  if (!hasFiles(entry)) return operationOf(entry, handles);
  const files = await uploadFiles(deps.server, entry, isWanted);
  if (!files) return undefined;
  const op = operationOf(entry, handles, files);
  // Another tab may have made it meanwhile: the first one kept is the one sent.
  await deps.change(entry.eventId, (kept) => kept.op ? kept : { ...kept, op });
  return deps.entries().find((item) => item.eventId === entry.eventId)?.op ?? op;
};

/** An older server knows Send now as a mark on a Stop. */
const asOlderSendNow = (op: HubOp): HubOp => op.kind === "turn.sendNow" ? { ...op, kind: "turn.stop", sendNow: true } : op;
