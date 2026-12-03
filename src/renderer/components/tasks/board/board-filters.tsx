import { Button } from "@/components/ui/button";
import type { TaskBoard } from "../../../../shared/tasks";
import { AppMultiSelect, type AppSelectOption } from "../../primitives";
import { NOT_ASSIGNED, type BoardFilterValues } from "./board-filters-state";

export interface BoardFiltersProps {
  board: TaskBoard;
  /** The values in force (those still on the board). */
  filters: BoardFilterValues;
  onFilters: (next: BoardFilterValues) => void;
  chats: readonly string[];
  chatOptions: AppSelectOption[];
  onChats: (next: string[]) => void;
  /** Handles the assignee filter offers. */
  assignees: readonly string[];
  /** Shown when a filter is on: takes every filter off, the chat's too. */
  onReset?: () => void;
}

/** The board's filters in a row under its title bar (the User, 2026-12-03):
 *  chat, type, priority, assignee, column and each list field, several
 *  values at once; a filter in force is a chip whose × takes it off, and
 *  Reset takes them all off. */
export const BoardFilters = (props: BoardFiltersProps): JSX.Element => {
  const { board, filters } = props;
  const set = (patch: Partial<BoardFilterValues>): void => props.onFilters({ ...filters, ...patch });
  const listFields = board.fields.filter((field) => field.kind === "list" && (field.values?.length ?? 0) > 0);
  return (
    <div className="tasks-board-filters" data-testid="tasks-board-filters">
      <AppMultiSelect prefix="Chat:" ariaLabel="Chat" clearLabel="Show all chats" testId="tasks-board-chat"
        values={props.chats} options={props.chatOptions} onValuesChange={props.onChats} />
      <AppMultiSelect prefix="Type:" ariaLabel="Type" testId="tasks-board-type" values={filters.types}
        options={board.types.map((type) => ({ value: type.id, label: type.name }))} onValuesChange={(types) => set({ types })} />
      <AppMultiSelect prefix="Priority:" ariaLabel="Priority" testId="tasks-board-priority" values={filters.priorities}
        options={board.priorities.map((priority) => ({ value: priority.id, label: priority.name }))} onValuesChange={(priorities) => set({ priorities })} />
      <AppMultiSelect prefix="Assignee:" ariaLabel="Assignee" testId="tasks-board-assignee" values={filters.assignees}
        options={[...props.assignees.map((handle) => ({ value: handle, label: handle })), { value: NOT_ASSIGNED, label: "Not assigned" }]}
        onValuesChange={(assignees) => set({ assignees })} />
      <AppMultiSelect prefix="Column:" ariaLabel="Column" testId="tasks-board-column-filter" values={filters.columns}
        options={board.columns.map((column) => ({ value: column.id, label: column.name }))} onValuesChange={(columns) => set({ columns })} />
      {listFields.map((field) => (
        <AppMultiSelect key={field.id} prefix={`${field.name}:`} ariaLabel={field.name} testId={`tasks-board-field-${field.id}`}
          values={filters.fields[field.id] ?? []} options={(field.values ?? []).map((value) => ({ value, label: value }))}
          onValuesChange={(values) => set({ fields: { ...filters.fields, [field.id]: values } })} />
      ))}
      {props.onReset && (
        <Button size="sm" variant="ghost" onClick={props.onReset} data-testid="tasks-board-filters-reset">Reset</Button>
      )}
    </div>
  );
};
