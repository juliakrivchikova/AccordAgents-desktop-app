import { useEffect, useRef, useState } from "react";

import { Input } from "@/components/ui/input";
import { movesIntoDone, openChecklistCount, openChecklistLabel } from "../../../shared/taskChecklist";
import type { TaskBoard, TaskField, TaskFieldValue, TaskRecord } from "../../../shared/tasks";
import { AppSelect, type AppSelectOption } from "../primitives";
import type { TaskChange } from "./use-tasks";

/** Sends a change; resolves with why it was refused, if it was. */
export type TaskUpdate = (change: TaskChange) => Promise<string | undefined>;

/** A select that shows the new value at once (the press shows through the
 *  control itself) until the server answers; a refusal puts the old one back. */
const TaskSelect = (props: {
  value: string;
  options: AppSelectOption[];
  placeholder: string;
  ariaLabel: string;
  className?: string;
  testId?: string;
  onChange: (value: string) => Promise<unknown>;
}): JSX.Element => {
  const [shown, setShown] = useState<string>();
  const pick = (value: string): void => {
    if (value === props.value) return;
    setShown(value);
    void props.onChange(value).finally(() => setShown(undefined));
  };
  return (
    <AppSelect
      variant="ghost"
      size="sm"
      value={shown ?? props.value}
      options={props.options}
      placeholder={props.placeholder}
      ariaLabel={props.ariaLabel}
      className={props.className}
      testId={props.testId}
      onValueChange={pick}
    />
  );
};

/** The task's type and column, as pickers under its title. A done column
 *  cannot be picked while its checklist has items open (the User,
 *  2026-12-03; the server refuses it too): it says how many. */
export const TaskPickers = (props: { task: TaskRecord; board: TaskBoard; update: TaskUpdate }): JSX.Element => {
  const open = openChecklistCount(props.task.checklistProgress);
  const from = props.board.columns.find((column) => column.id === props.task.column)?.kind;
  const held = (kind: string): Partial<AppSelectOption> => open && movesIntoDone(from, kind) ? { disabled: true, hint: openChecklistLabel(open) } : {};
  return (
    <div className="task-pickers">
      <TaskSelect
        value={props.task.type ?? ""}
        // Every task has a type; one made before that shows the picker empty.
        options={props.board.types.map((type) => ({ value: type.id, label: type.name }))}
        placeholder="Type"
        ariaLabel="Type"
        testId="task-type"
        onChange={(value) => props.update({ type: value })}
      />
      <TaskSelect
        value={props.task.column}
        options={props.board.columns.map((column) => ({ value: column.id, label: column.name, ...held(column.kind) }))}
        placeholder="Column"
        ariaLabel="Column"
        testId="task-column"
        onChange={(value) => props.update({ column: value })}
      />
    </div>
  );
};

/** Priority, then the board's own fields, one row each. */
export const TaskFieldGrid = (props: { task: TaskRecord; board: TaskBoard; update: TaskUpdate }): JSX.Element => {
  const priority = props.board.priorities.find((entry) => entry.id === props.task.priority);
  return (
    <dl className="task-fields">
      <dt>Priority</dt>
      <dd>
        <TaskSelect
          value={props.task.priority ?? ""}
          options={[...props.board.priorities.map((entry) => ({ value: entry.id, label: entry.name })), { value: "", label: "None" }]}
          placeholder="None"
          ariaLabel="Priority"
          className={priority?.red ? "is-red text-ui-danger" : undefined}
          testId="task-priority"
          onChange={(value) => props.update({ priority: value || null })}
        />
      </dd>
      {props.board.fields.map((field) => (
        <TaskFieldRow key={field.id} field={field} value={props.task.fields[field.id]} update={props.update} />
      ))}
    </dl>
  );
};

const TaskFieldRow = (props: { field: TaskField; value: TaskFieldValue | undefined; update: TaskUpdate }): JSX.Element => {
  const { field } = props;
  const set = (value: TaskFieldValue | null): Promise<string | undefined> => props.update({ fields: { [field.id]: value } });
  return (
    <>
      <dt>{field.name}</dt>
      <dd>
        {field.kind === "list" ? (
          <TaskSelect
            value={props.value === undefined ? "" : String(props.value)}
            options={[...(field.values ?? []).map((value) => ({ value, label: value })), { value: "", label: "None" }]}
            placeholder="None"
            ariaLabel={field.name}
            onChange={(value) => set(value || null)}
          />
        ) : (
          <TaskFieldInput field={field} value={props.value} onCommit={set} />
        )}
      </dd>
    </>
  );
};

/** A number or text field: written when it loses focus or on Enter. */
const TaskFieldInput = (props: { field: TaskField; value: TaskFieldValue | undefined; onCommit: (value: TaskFieldValue | null) => Promise<unknown> }): JSX.Element => {
  const saved = props.value === undefined ? "" : String(props.value);
  const [draft, setDraft] = useState(saved);
  // Escape leaves the field as it was: the blur that follows writes nothing.
  const cancelled = useRef(false);
  useEffect(() => setDraft(saved), [saved]);
  const commit = (): void => {
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(saved);
      return;
    }
    const text = draft.trim();
    if (text === saved) return;
    if (!text) {
      void props.onCommit(null);
      return;
    }
    if (props.field.kind === "number") {
      const number = Number(text);
      if (!Number.isFinite(number)) {
        setDraft(saved);
        return;
      }
      void props.onCommit(number);
      return;
    }
    void props.onCommit(text);
  };
  return (
    <Input
      // Reads as a value; a box only while it is edited.
      className="task-field-input h-6.5 max-w-55 border-transparent bg-transparent px-1.5 hover:bg-ui-row-hover focus-visible:border-ui-border focus-visible:bg-ui-bg"
      inputMode={props.field.kind === "number" ? "decimal" : undefined}
      aria-label={props.field.name}
      value={draft}
      placeholder="—"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          cancelled.current = true;
          event.currentTarget.blur();
        }
      }}
    />
  );
};
