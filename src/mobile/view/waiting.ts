import type { QueueEntry } from "../queue/entry";

/**
 * Whether an answer of the server asked for at `askedAt` may lack what an
 * entry did: it still waits, or was taken only after the answer was asked for.
 * Its being taken is not enough to let go of it: it would blink out until the
 * next page. While there is no answer at all, `askedAt` is when the app was
 * opened: what was taken in an earlier visit would stand there without all
 * that came after it.
 */
export const notYetIn = (entry: QueueEntry, askedAt: string): boolean =>
  entry.status === "queued" || (entry.status === "acked" && entry.updatedAt >= askedAt);
