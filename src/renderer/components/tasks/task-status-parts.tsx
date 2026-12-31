import { tc, type AppText } from "@/renderer/lib/i18n";
import type { TaskStatusView } from "../../../shared/taskView";

/** The app's words about a task's state, for taskView.ts, which puts them
 *  beside the User's (a column she named) and the agent's (its step). */
export const sayTask = (text: AppText): string => tc("task", text);

/** Side-panel task detail without middle-dot separators (keeping board/mobile `taskView.ts` intact). */
export function sidePanelTaskDetail(detail: string): string {
  return detail.replace(/ · /g, ", ");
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
