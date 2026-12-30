import { useEffect } from "react";

import { Input } from "@/components/ui/input";
import { t, useLocale, type AppText } from "@/renderer/lib/i18n";
import { lostColumnKind, TASK_COLUMN_KINDS, TASK_COLUMN_KIND_NAMES, type TaskBoardChange, type TaskColumnKind } from "../../../../shared/tasks";
import { AppSelect } from "../../primitives";
import { ColumnIcon } from "./board-icons";
import { Entries } from "./board-settings-entries";

type ColumnDraft = Required<TaskBoardChange>["columns"][number];

/** What a kind tells agents and the app, beside its name in the list. */
const KIND_MEANING: Record<TaskColumnKind, AppText> = {
  backlog: "New tasks wait here. One per board.",
  working: "An agent is on the task. When it cannot go on, the app moves the task out. One per board.",
  paused: "The agent has put the task aside. At most one per board.",
  blocked: "The task cannot go on yet, and says why.",
  done: "The task is finished. At least one per board.",
  other: "Means what the project's own rules say."
};

const KINDS = TASK_COLUMN_KINDS.map((kind) => ({
  value: kind, label: TASK_COLUMN_KIND_NAMES[kind], description: KIND_MEANING[kind], icon: <ColumnIcon kind={kind} />
}));

interface BoardColumnsTabProps {
  columns: ColumnDraft[];
  onChange: (columns: ColumnDraft[]) => void;
  /** Why the last change was not made; nothing once one is. */
  onRefused: (why: string | undefined) => void;
}

/** The board's columns in their order, each with its kind. */
export const BoardColumnsTab = (props: BoardColumnsTabProps): JSX.Element => {
  useLocale();
  const { onRefused } = props;
  const kinds = KINDS.map((option) => ({ ...option, label: t(option.label), description: t(option.description) }));
  // Said in the dialog's footer, under every tab: it goes with this one.
  useEffect(() => () => onRefused(undefined), [onRefused]);
  const change = (columns: ColumnDraft[]): void => {
    // The board's last Backlog, Working or Done column stays (its only Done one, say).
    const lost = lostColumnKind(props.columns.map((column) => column.kind), columns.map((column) => column.kind));
    onRefused(lost ? t(lost) : undefined);
    if (!lost) props.onChange(columns);
  };
  return (
    <Entries<ColumnDraft> items={props.columns} onChange={change} testId="tasks-settings-columns" add={{ label: t("Add column"), item: { name: "", kind: "other" } }}
      row={(column, set) => (
        <>
          <ColumnIcon kind={column.kind} />
          <Input variant="ghost" aria-label={t("Column name")} placeholder={t("Column name")} value={column.name}
            onChange={(event) => set({ ...column, name: event.target.value })} />
          <AppSelect size="sm" variant="ghost" value={column.kind} ariaLabel={t("Kind")} placeholder={t("Kind")} className="tasks-settings-kind"
            options={kinds} onValueChange={(kind) => set({ ...column, kind: kind as TaskColumnKind })} />
        </>
      )} />
  );
};
