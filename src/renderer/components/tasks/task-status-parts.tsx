import type { TaskStatusView } from "../../../shared/taskView";

/** Parts of a line joined by grey dots. */
export function joined(parts: readonly JSX.Element[]): Array<JSX.Element | JSX.Element[]> {
  return parts.map((part, index) => index === 0 ? part : [<span key={`sep-${index}`} className="chat-task-sep" aria-hidden="true">·</span>, part]);
}

/** A status as the parts of its line: the status word in its colour, or in
 *  the side panel the column, grey, then its session's state in its colour
 *  (the User, 2026-12-03: purple is only the word Running). */
export function taskStatusParts(status: TaskStatusView): JSX.Element[] {
  const parts: JSX.Element[] = [];
  if (status.label) parts.push(<span key="status" className={`chat-task-status is-${status.state ? "quiet" : status.tone}`}>{status.label}</span>);
  if (status.state) parts.push(<span key="state" className={`chat-task-status is-${status.tone}`} data-testid="task-session-state">{status.state}</span>);
  return parts;
}
