import { useEffect, useReducer, useState } from "react";
import type { AwsWorkerStatus } from "../../../shared/types";
import { isLiveAwsPhase } from "./use-aws-worker-control";

/** What the app measures on the AWS instance (the disk, the setup checks,
 *  the program's updates) is reported here, so Settings can mark Machines
 *  while the User is elsewhere in Settings. */
export type AwsAttentionTopic = "program" | "disk" | "setup";
const published = new Map<AwsAttentionTopic, boolean>();
const listeners = new Set<() => void>();
const STATUS_POLL_MS = 60_000;

export function publishAwsAttention(topic: AwsAttentionTopic, needed: boolean): void {
  if ((published.get(topic) ?? false) === needed) return;
  published.set(topic, needed);
  for (const listener of listeners) listener();
}

/** Without an instance nothing measured on it still applies. */
export function clearAwsAttention(): void {
  for (const topic of [...published.keys()]) publishAwsAttention(topic, false);
}

/** A problem the instance status itself reports. */
export function awsStatusNeedsAttention(status: AwsWorkerStatus): boolean {
  // While a setup runs, what it has not reached yet is not a problem.
  const settingUp = isLiveAwsPhase(status.operation?.phase);
  return Boolean(status.configured && !settingUp && (status.machineProblem || status.autoStop?.problem
    || status.operation?.phase === "error" && status.operation.remediation === "refresh-aws-authorization"));
}

/** True when something measured on the instance needs the User. */
export function usePublishedAwsAttention(): boolean {
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    listeners.add(rerender);
    return () => { listeners.delete(rerender); };
  }, []);
  return [...published.values()].some(Boolean);
}

/** True when something about the AWS instance needs the User: a problem its
 *  status reports, or one measured on it, for screens that do not watch the
 *  instance themselves (Machines has the status already). */
export function useAwsAttention(): boolean {
  const measured = usePublishedAwsAttention();
  const [statusProblem, setStatusProblem] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const read = (): void => {
      void window.consensus.getAwsWorkerStatus().then((status) => {
        if (cancelled) return;
        setStatusProblem(awsStatusNeedsAttention(status));
      }).catch(() => undefined);
    };
    read();
    const timer = setInterval(read, STATUS_POLL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);
  return statusProblem || measured;
}
