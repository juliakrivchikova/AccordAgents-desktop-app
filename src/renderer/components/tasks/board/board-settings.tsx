import { useState, type ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  TASK_COLUMN_KINDS, taskProjectName, type TaskBoard, type TaskBoardChange, type TaskColumnKind, type TaskFieldKind
} from "../../../../shared/tasks";
import { AppSelect, IconButton } from "../../primitives";
import { tasksRequest } from "../use-tasks";

const KIND_LABELS: Record<TaskColumnKind, string> = { backlog: "Backlog", open: "Open", blocked: "Blocked", done: "Done" };
const FIELD_KIND_LABELS: Record<TaskFieldKind, string> = { list: "List of values", number: "Number", text: "Text" };

type Draft = Required<TaskBoardChange>;
type Column = Draft["columns"][number];
type Field = Draft["fields"][number];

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
 *  its types, priorities and fields, saved together. An agent changes the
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
      <DialogContent className="tasks-settings sm:max-w-[720px]" data-testid="tasks-board-settings">
        <DialogHeader>
          <DialogTitle>Board settings: {taskProjectName(props.board.project)}</DialogTitle>
        </DialogHeader>
        <Tabs defaultValue="columns">
          <TabsList variant="line">
            <TabsTrigger value="columns">Columns</TabsTrigger>
            <TabsTrigger value="types">Types</TabsTrigger>
            <TabsTrigger value="priorities">Priorities</TabsTrigger>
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
          <TabsContent value="priorities">
            <Entries items={draft.priorities} onChange={set("priorities")} addLabel="Add priority" testId="tasks-settings-priorities"
              make={() => ({ name: "", red: false })}
              row={(priority, change) => (
                <>
                  <Input aria-label="Priority name" value={priority.name} onChange={(event) => change({ ...priority, name: event.target.value })} />
                  <label className="tasks-settings-switch">
                    <Switch checked={priority.red === true} onChange={(event) => change({ ...priority, red: event.target.checked })} />Red
                  </label>
                </>
              )} />
          </TabsContent>
          <TabsContent value="fields">
            <Entries<Field> items={draft.fields} onChange={set("fields")} addLabel="Add field" testId="tasks-settings-fields"
              make={() => ({ name: "", kind: "list", values: [], onCards: true })}
              row={(field, change) => (
                <>
                  <Input aria-label="Field name" value={field.name} onChange={(event) => change({ ...field, name: event.target.value })} />
                  <AppSelect size="sm" value={field.kind} ariaLabel="Field kind" placeholder="Kind"
                    options={(Object.keys(FIELD_KIND_LABELS) as TaskFieldKind[]).map((kind) => ({ value: kind, label: FIELD_KIND_LABELS[kind] }))}
                    onValueChange={(kind) => change({ ...field, kind: kind as TaskFieldKind })} />
                  {field.kind === "list"
                    ? <ValuesInput key={(field.values ?? []).join(",")} values={field.values ?? []} onChange={(values) => change({ ...field, values })} />
                    : <span className="grow" />}
                  <label className="tasks-settings-switch">
                    <Switch checked={field.onCards === true} onChange={(event) => change({ ...field, onCards: event.target.checked })} />On cards
                  </label>
                </>
              )} />
            <p className="task-muted">An agent can do the same: “add a Size field with S, M, L and show it on cards”.</p>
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

/** A list field's values as one line, comma-separated; kept as typed until
 *  it loses focus. */
const ValuesInput = (props: { values: string[]; onChange: (values: string[]) => void }): JSX.Element => {
  const [text, setText] = useState(props.values.join(", "));
  return (
    <Input aria-label="Values" placeholder="Low, Medium, High" value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => props.onChange(text.split(",").map((value) => value.trim()).filter(Boolean))} />
  );
};
