import { useState, type ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  TASK_COLUMN_KINDS, taskProjectName, type TaskBoard, type TaskBoardChange, type TaskColumnKind
} from "../../../../shared/tasks";
import { AppSelect, IconButton } from "../../primitives";
import { tasksRequest } from "../use-tasks";
import { BoardFieldsTab } from "./board-settings-fields";

const KIND_LABELS: Record<TaskColumnKind, string> = { backlog: "Backlog", open: "Open", blocked: "Blocked", done: "Done" };

type Draft = Required<TaskBoardChange>;
type Column = Draft["columns"][number];

function draftOf(board: TaskBoard): Draft {
  return {
    columns: board.columns.map((column) => ({ ...column })),
    types: board.types.map((type) => ({ ...type })),
    priorities: board.priorities.map((priority) => ({ ...priority })),
    fields: board.fields.map((field) => ({ ...field, ...(field.values ? { values: [...field.values] } : {}) }))
  };
}

function moved<T>(list: readonly T[], index: number, by: number): T[] {
  const next = [...list];
  const to = index + by;
  if (to < 0 || to >= next.length) return next;
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** A list of the board's entries: each row its controls, its place and a
 *  remove; "Add" puts a new one at its end. */
const Entries = <T,>(props: {
  items: T[];
  onChange: (items: T[]) => void;
  row: (item: T, set: (next: T) => void) => ReactNode;
  addLabel: string;
  make: () => T;
  testId: string;
}): JSX.Element => (
  <div className="tasks-settings-list" data-testid={props.testId}>
    {props.items.map((item, index) => (
      <div key={index} className="tasks-settings-row">
        {props.row(item, (next) => props.onChange(props.items.map((entry, at) => at === index ? next : entry)))}
        <IconButton icon={ArrowUpIcon} size="xs" label="Move up" disabled={index === 0} onClick={() => props.onChange(moved(props.items, index, -1))} />
        <IconButton icon={ArrowDownIcon} size="xs" label="Move down" disabled={index === props.items.length - 1} onClick={() => props.onChange(moved(props.items, index, 1))} />
        <IconButton icon={TrashIcon} size="xs" tone="danger" label="Remove" onClick={() => props.onChange(props.items.filter((_, at) => at !== index))} />
      </div>
    ))}
    <button type="button" className="task-add" onClick={() => props.onChange([...props.items, props.make()])}>
      <PlusIcon size={12} aria-hidden="true" />{props.addLabel}
    </button>
  </div>
);

/** A board's settings (mockup v5, 07): its columns with the kind each has,
 *  its types, and its fields with the built-in Priority, saved together. An agent changes the
 *  same with app_tasks_board. */
export const BoardSettingsDialog = (props: { board: TaskBoard; onClose: () => void; onSaved: () => void }): JSX.Element => {
  const [draft, setDraft] = useState<Draft>(() => draftOf(props.board));
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Draft>(key: K) => (items: Draft[K]): void => setDraft((current) => ({ ...current, [key]: items }));
  const save = async (): Promise<void> => {
    setSaving(true);
    const result = await tasksRequest<TaskBoard>({
      action: "board-update", requestId: crypto.randomUUID(), project: props.board.project, baseVersion: props.board.version,
      columns: draft.columns.map((column) => ({ ...column, name: column.name.trim() })),
      types: draft.types.map((type) => ({ ...type, name: type.name.trim() })),
      priorities: draft.priorities.map((priority) => ({ ...priority, name: priority.name.trim() })),
      fields: draft.fields.map((field) => ({ ...field, name: field.name.trim() }))
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    props.onSaved();
    props.onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent className="tasks-settings sm:max-w-[760px]" data-testid="tasks-board-settings">
        <DialogHeader>
          <DialogTitle>Board settings · {taskProjectName(props.board.project)}</DialogTitle>
        </DialogHeader>
        <Tabs defaultValue="columns">
          <TabsList variant="line">
            <TabsTrigger value="columns">Columns</TabsTrigger>
            <TabsTrigger value="types">Types</TabsTrigger>
            <TabsTrigger value="fields">Fields</TabsTrigger>
          </TabsList>
          <TabsContent value="columns">
            <Entries<Column> items={draft.columns} onChange={set("columns")} addLabel="Add column" testId="tasks-settings-columns"
              make={() => ({ name: "", kind: "open" })}
              row={(column, change) => (
                <>
                  <Input aria-label="Column name" value={column.name} onChange={(event) => change({ ...column, name: event.target.value })} />
                  <AppSelect size="sm" value={column.kind} ariaLabel="Kind" placeholder="Kind"
                    options={TASK_COLUMN_KINDS.map((kind) => ({ value: kind, label: KIND_LABELS[kind] }))}
                    onValueChange={(kind) => change({ ...column, kind: kind as TaskColumnKind })} />
                </>
              )} />
            <p className="task-muted">A kind says what a column means: new tasks land in Backlog, delegated work in the first Open one, and the main session hears of a move to Blocked or Done.</p>
          </TabsContent>
          <TabsContent value="types">
            <Entries items={draft.types} onChange={set("types")} addLabel="Add type" testId="tasks-settings-types" make={() => ({ name: "" })}
              row={(type, change) => <Input aria-label="Type name" value={type.name} onChange={(event) => change({ ...type, name: event.target.value })} />} />
          </TabsContent>
          <TabsContent value="fields">
            <BoardFieldsTab fields={draft.fields} priorities={draft.priorities} onFields={set("fields")} onPriorities={set("priorities")} />
          </TabsContent>
        </Tabs>
        {error && <p className="task-error" role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>Cancel</Button>
          <Button onClick={() => void save()} disabled={saving} data-testid="tasks-settings-save">Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
