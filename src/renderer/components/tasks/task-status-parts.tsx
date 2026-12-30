import { t, tc } from "@/renderer/lib/i18n";
import type { TaskStatusView } from "../../../shared/taskView";

/** Side-panel task detail without middle-dot separators (keeping board/mobile `taskView.ts` intact). */
export function sidePanelTaskDetail(detail: string): string {
  return t(detail).replace(/ · /g, ", ");
}

/** A status as the parts of its line: the status word in its colour, or in
 *  the side panel the column, grey, then its session's state in its colour
 *  (the User, 2026-12-03: purple is only the word Running). */
export function taskStatusParts(status: TaskStatusView): JSX.Element[] {
  const parts: JSX.Element[] = [];
  if (status.label) parts.push(<span key="status" className={`chat-task-status is-${status.state ? "quiet" : status.tone}`}>{tc("task", status.label)}</span>);
  if (status.state) parts.push(<span key="state" className={`chat-task-status is-${status.tone}`} data-testid="task-session-state">{tc("task", status.state)}</span>);
  return parts;
}
