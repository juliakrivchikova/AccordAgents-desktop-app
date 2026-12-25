import { SESSIONS_WORK_STATUS_LABELS, type SessionsWorkStatus } from "../../../shared/mainSessionView";
import { formatWorkedDuration } from "../../../shared/timeWords";
import { useStreamingElapsedSeconds } from "./chat-worked-row";

/** A running time that counts up every second, like a streaming reply's;
 *  nothing until it reaches `minSeconds`. */
export function ChatElapsed(props: { since: string; className?: string; minSeconds?: number }): JSX.Element | null {
  const seconds = useStreamingElapsedSeconds(props.since);
  return seconds < (props.minSeconds ?? 0) ? null : <span className={props.className ?? "chat-elapsed"}>{formatWorkedDuration(seconds * 1000)}</span>;
}

export function ChatWorkStatusLabel(props: { status: SessionsWorkStatus }): JSX.Element {
  return (
    <span className={`chat-work-status is-${props.status}`} data-work-status={props.status}>
      <span className="chat-work-status-dot" aria-hidden="true" />
      {SESSIONS_WORK_STATUS_LABELS[props.status]}
    </span>
  );
}
