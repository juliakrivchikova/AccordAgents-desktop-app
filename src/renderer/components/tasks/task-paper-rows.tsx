import { LineHead } from "../comments/waiting-rows";
import type { WaitingRow } from "../comments/waiting-rows-model";

/** The papers of a task that ask the User: for each the row it has above the
 *  composer, in place of a card for every question (issue #49).
 *  Pressed, it opens the paper beside its chat, where all of them stand. */
export const TaskPaperRows = ({ rows }: { rows: readonly WaitingRow[] }): JSX.Element => (
  <>
    {rows.map((row) => <div className="task-card task-paper" key={row.key} data-testid="task-paper-asks"><LineHead row={row} alone /></div>)}
  </>
);
