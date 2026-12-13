/** Where a live run's streamed text and its steps stand now. */
export type LiveRunPosition = () => { contentLength: number; activitySequence: number };

/** Each live run's position in this process, by its run id (PendingReplies
 *  keeps it while the run streams): a post or a card made during the turn is
 *  placed in order with its words and steps (interimPosts.ts, replyCards.ts). */
export const liveRunPositions = new Map<string, LiveRunPosition>();
