import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cleanIpcError } from "../../lib/ipc-error";

/** A waiting member's line from the User's Stop until its wait is gone, as
 *  the phone says it. */
export const WAITING_TASK_STOPPING_LABEL = "Stopping…";

const stopKey = (participantId: string, requestMessageId: string): string => `${participantId}\u0000${requestMessageId}`;

/**
 * The User's Stop of members waiting on their own requests in a task (no
 * run; RequestSettling.stopWaitingTasks). `waits`: each waiting member and
 * the task its line shows (sessionsMembersWaitingOnOwnRequests). A member
 * whose shown task's Stop is on its way says "Stopping…" until that wait is
 * gone, as on the phone: a Stop of a task given on another device goes there
 * through her server (request.stop) and ends only once that device takes
 * it; a member's other waiting task, once shown, has its own Stop. A Stop
 * that failed (the server cannot be reached) says why through `onError` and
 * brings the Stop back, for those members only (Stop all asks member by
 * member). A Stop of one task marks the task the member's line shows.
 */
export function useWaitingTaskStops(
  conversationId: string,
  waits: ReadonlyMap<string, { requestMessageId: string }>,
  onError?: (message: string) => void
): {
  stopping: ReadonlySet<string>;
  stop: (request: { participantId?: string; requestMessageId?: string }) => void;
} {
  const [requested, setRequested] = useState<ReadonlySet<string>>(() => new Set());
  const conversationRef = useRef(conversationId);
  conversationRef.current = conversationId;
  const waitsRef = useRef(waits);
  waitsRef.current = waits;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const shownKeys = [...waits].map(([participantId, wait]) => stopKey(participantId, wait.requestMessageId)).sort().join("\n");
  useEffect(() => setRequested(new Set()), [conversationId]);
  // A wait gone (stopped, answered) forgets its Stop.
  useEffect(() => {
    const shown = new Set(shownKeys ? shownKeys.split("\n") : []);
    setRequested((current) => [...current].every((key) => shown.has(key)) ? current : new Set([...current].filter((key) => shown.has(key))));
  }, [shownKeys]);
  const stopping = useMemo(() => new Set([...waits].filter(([participantId, wait]) => requested.has(stopKey(participantId, wait.requestMessageId)))
    .map(([participantId]) => participantId)), [waits, requested]);
  const stop = useCallback((request: { participantId?: string; requestMessageId?: string }) => {
    const members = [...waitsRef.current].filter(([participantId]) => !request.participantId || participantId === request.participantId);
    if (members.length === 0) return;
    const keys = members.map(([participantId, wait]) => stopKey(participantId, (request.participantId && request.requestMessageId) || wait.requestMessageId));
    setRequested((current) => new Set([...current, ...keys]));
    // Each member on its own, so a failure brings back only its Stop.
    // A member's line stops the task it shows; its row in the running list
    // and Stop all, every task it waits in.
    const shown = request.participantId && request.requestMessageId ? { requestMessageId: request.requestMessageId } : {};
    void Promise.allSettled(members.map(([participantId]) => window.consensus.stopWaitingTask({ conversationId, participantId, ...shown }))).then((results) => {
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
