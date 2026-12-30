import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { Input } from "@/components/ui/input";
import { t, useLocale } from "@/renderer/lib/i18n";
import { checklistHold } from "../../../shared/taskChecklist";
import type { TaskBoard, TaskColumn, TaskField, TaskFieldValue, TaskRecord, TaskSummary } from "../../../shared/tasks";
import { AppSelect, type AppSelectOption } from "../primitives";
import { taskTypeLabel } from "./board/board-icons";
import type { TaskChange } from "./use-tasks";

/** Sends a change; resolves with why it was refused, if it was. */
export type TaskUpdate = (change: TaskChange) => Promise<string | undefined>;

/** A select that shows the new value at once (the press shows through the
 *  control itself) until the server answers; a refusal puts the old one back. */
export const TaskSelect = (props: {
  value: string;
  options: AppSelectOption[];
  placeholder: string;
  ariaLabel: string;
  className?: string;
  testId?: string;
  onChange: (value: string) => Promise<unknown>;
}): JSX.Element => {
  useLocale();
  const [shown, setShown] = useState<string>();
  const pick = (value: string): void => {
    if (value === (shown ?? props.value)) return;
    setShown(value);
    // Another picked meanwhile stays shown until its own answer.
    void props.onChange(value).finally(() => setShown((now) => now === value ? undefined : now));
  };
  return (
    <AppSelect
      variant="ghost"
      size="sm"
      value={shown ?? props.value}
      options={props.options}
      placeholder={t(props.placeholder)}
      ariaLabel={t(props.ariaLabel)}
      className={props.className}
      testId={props.testId}
      onValueChange={pick}
    />
  );
};

/** The board's columns to pick for a task. A done column cannot be picked
 *  while its checklist has items open (the User, 2026-12-03; the server
 *  refuses it too): it says how many. */
export function taskColumnOptions(task: TaskSummary, board: TaskBoard, iconOf?: (column: TaskColumn) => ReactNode): AppSelectOption[] {
  const from = board.columns.find((column) => column.id === task.column)?.kind;
  return board.columns.map((column) => {
    const hint = checklistHold(task.checklistProgress, from, column.kind);
    return { value: column.id, label: t(column.name), ...(iconOf ? { icon: iconOf(column) } : {}), ...(hint ? { disabled: true, hint: t(hint) } : {}) };
  });
}

/** The task's type and column, as pickers under its title. */
export const TaskPickers = (props: { task: TaskRecord; board: TaskBoard; update: TaskUpdate }): JSX.Element => {
  useLocale();
  return (
    <div className="task-pickers">
      <TaskSelect
        value={props.task.type ?? ""}
        // Every task has a type; one made before that shows the picker empty.
        options={props.board.types.map((type) => ({ value: type.id, label: taskTypeLabel(type.name) }))}
        placeholder={t("Type")}
        ariaLabel={t("Type")}
        testId="task-type"
        onChange={(value) => props.update({ type: value })}
      />
      <TaskSelect
        value={props.task.column}
        options={taskColumnOptions(props.task, props.board)}
        placeholder={t("Column")}
        ariaLabel={t("Column")}
        testId="task-column"
        onChange={(value) => props.update({ column: value })}
      />
    </div>
  );
};

/** Priority, then the board's own fields, one row each. */
export const TaskFieldGrid = (props: { task: TaskRecord; board: TaskBoard; update: TaskUpdate }): JSX.Element => {
  useLocale();
  const priority = props.board.priorities.find((entry) => entry.id === props.task.priority);
  return (
    <dl className="task-fields">
      <dt>{t("Priority")}</dt>
      <dd>
        <TaskSelect
          value={props.task.priority ?? ""}
          options={[...props.board.priorities.map((entry) => ({ value: entry.id, label: t(entry.name) })), { value: "", label: t("None") }]}
          placeholder={t("None")}
          ariaLabel={t("Priority")}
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

export const TaskFieldRow = (props: { field: TaskField; value: TaskFieldValue | undefined; update: TaskUpdate }): JSX.Element => {
  useLocale();
  const { field } = props;
  const set = (value: TaskFieldValue | null): Promise<string | undefined> => props.update({ fields: { [field.id]: value } });
  return (
    <>
      <dt>{t(field.name)}</dt>
      <dd>
        {field.kind === "list" ? (
          <TaskSelect
            value={props.value === undefined ? "" : String(props.value)}
            options={[...(field.values ?? []).map((value) => ({ value, label: value })), { value: "", label: t("None") }]}
            placeholder={t("None")}
            ariaLabel={t(field.name)}
            onChange={(value) => set(value || null)}
          />
        ) : (
          <TaskFieldInput field={field} value={props.value} onCommit={set} />
        )}
      </dd>
    </>
  );
};

type TaskFieldCommit = (value: TaskFieldValue | null) => Promise<string | undefined>;

/** A number or text field: written when it loses focus or on Enter; one
 *  refused shows the value kept again. */
const TaskFieldInput = (props: { field: TaskField; value: TaskFieldValue | undefined; onCommit: TaskFieldCommit }): JSX.Element => {
  useLocale();
  const saved = props.value === undefined ? "" : String(props.value);
  /** What is typed, until the server has answered it. */
  const [draft, setDraft] = useState<string>();
  /** The text on its way to the server, over the one saved. */
  const sending = useRef<string>();
  // Escape leaves the field as it was: the blur that follows writes nothing.
  const cancelled = useRef(false);
  const send = async (text: string, value: TaskFieldValue | null): Promise<void> => {
    sending.current = text;
    setDraft(text);
    await props.onCommit(value);
    if (sending.current === text) sending.current = undefined;
    // Typed in again meanwhile, it keeps the newer text.
    setDraft((now) => now === text ? undefined : now);
  };
  const commit = (): void => {
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(undefined);
      return;
    }
    if (draft === undefined) return;
    const text = draft.trim();
    if (text === sending.current) {
      setDraft(text);
      return;
    }
    if (text === saved && sending.current === undefined) {
      setDraft(undefined);
      return;
    }
    if (!text) {
      void send(text, null);
      return;
    }
    if (props.field.kind === "number") {
      const number = Number(text);
      if (!Number.isFinite(number)) {
        toast.error(t('"{text}" is not a number.', { text }));
        setDraft(undefined);
        return;
      }
      void send(text, number);
      return;
    }
    void send(text, text);
  };
  return (
    <Input
      // Reads as a value; a box only while it is edited.
      className="task-field-input h-6.5 max-w-55 border-transparent bg-transparent px-1.5 hover:bg-ui-row-hover focus-visible:border-ui-border focus-visible:bg-ui-bg"
      inputMode={props.field.kind === "number" ? "decimal" : undefined}
      aria-label={t(props.field.name)}
      // Saved as the focus leaves it.
      data-kept=""
      data-in-use={(draft !== undefined && draft !== saved) || undefined}
      value={draft ?? saved}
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
