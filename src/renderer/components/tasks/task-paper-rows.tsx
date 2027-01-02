import { LineHead } from "../comments/waiting-rows";
import type { WaitingRow } from "../comments/waiting-rows-model";

/** The papers of a task that hold it: for each the row it has above the
 *  composer, in place of a card for every question (issue #49) and of a card
 *  to sign it (the User, 2027-01-02). Pressed, it opens the paper beside its
 *  chat, where she answers and signs. */
export const TaskPaperRows = ({ rows }: { rows: readonly WaitingRow[] }): JSX.Element => (
  <div className="task-card task-held">
    {rows.map((row) => <div key={row.key} className="task-held-paper" data-testid="task-paper-asks"><LineHead row={row} alone /></div>)}
  </div>
);
