import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cleanIpcError } from "../../lib/ipc-error";

/** A waiting member's line from the User's Stop until its wait is gone, as
 *  the phone says it. */
export const WAITING_TASK_STOPPING_LABEL = "Stopping…";

/** A Stop of every task a member waits in. */
const memberStopKey = (participantId: string): string => participantId;

/**
 * The User's Stop of members waiting on their own requests in tasks (no
 * run; RequestSettling.stopWaitingTasks). `waits`: each waiting member
 * (sessionsMembersWaitingOnOwnRequests). A Stop of a member stops every
 * task it waits in, as the Stop of a running member stops all its runs, and
 * the member says "Stopping…" until it waits in none, as on the phone: a
 * task given on another device is stopped there through her server
 * (request.stop) and ends only once that device takes it. A Stop that failed
 * (the server cannot be reached) says why through `onError` and brings the
 * Stop back, for those members only (Stop all asks member by member).
 */
export function useWaitingTaskStops(
  conversationId: string,
  waits: ReadonlyMap<string, unknown>,
  onError?: (message: string) => void
): {
  stopping: ReadonlySet<string>;
  stop: (request: { participantId?: string }) => void;
} {
  const [requested, setRequested] = useState<ReadonlySet<string>>(() => new Set());
  const conversationRef = useRef(conversationId);
  conversationRef.current = conversationId;
  const waitsRef = useRef(waits);
  waitsRef.current = waits;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const shownKeys = [...waits.keys()].map(memberStopKey).sort().join("\n");
  // An empty set stays the same one: a new one drew the chat view again as it opened.
  useEffect(() => setRequested((current) => (current.size === 0 ? current : new Set())), [conversationId]);
  // A member that waits in no task any more (stopped, answered) forgets its Stop.
  useEffect(() => {
    const shown = new Set(shownKeys ? shownKeys.split("\n") : []);
    setRequested((current) => [...current].every((key) => shown.has(key)) ? current : new Set([...current].filter((key) => shown.has(key))));
  }, [shownKeys]);
  const stopping = useMemo(() => new Set([...waits.keys()].filter((participantId) => requested.has(memberStopKey(participantId)))), [waits, requested]);
  const stop = useCallback((request: { participantId?: string }) => {
    const members = [...waitsRef.current.keys()].filter((participantId) => !request.participantId || participantId === request.participantId);
    if (members.length === 0) return;
    // Each member on its own, so a failure brings back only its Stop.
    const keys = members.map(memberStopKey);
    setRequested((current) => new Set([...current, ...keys]));
    void Promise.allSettled(members.map((participantId) => window.consensus.stopWaitingTask({ conversationId, participantId }))).then((results) => {
      const failed = results.flatMap((result, index) => result.status === "rejected" ? [{ key: keys[index]!, error: cleanIpcError(result.reason) }] : []);
      if (failed.length === 0) return;
      if (conversationRef.current === conversationId) {
        const back = new Set(failed.map((failure) => failure.key));
        setRequested((current) => new Set([...current].filter((key) => !back.has(key))));
      }
      const reasons = [...new Set(failed.map((failure) => failure.error))].join(" ");
      onErrorRef.current?.(members.length === 1 ? reasons : `${failed.length} of ${members.length} waiting members could not be stopped: ${reasons}`);
    });
  }, [conversationId]);
  return { stopping, stop };
}
