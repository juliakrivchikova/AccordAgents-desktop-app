import type { QueueEntry } from "../queue/entry";

/**
 * Whether an answer of the server asked for at `askedAt` may lack what an
 * entry did: it still waits, or was taken only after the answer was asked for.
 * Its being taken is not enough to let go of it: it would blink out until the
 * next page.
 */
export const notYetIn = (entry: QueueEntry, askedAt: string | undefined): boolean =>
  entry.status === "queued" || (entry.status === "acked" && (!askedAt || entry.updatedAt >= askedAt));
