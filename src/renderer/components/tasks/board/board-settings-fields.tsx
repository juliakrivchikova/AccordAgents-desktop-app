import { useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, PencilSimpleIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { TaskBoardChange, TaskFieldKind } from "../../../../shared/tasks";
import { AppSelect, IconButton } from "../../primitives";

type Draft = Required<TaskBoardChange>;
export type FieldDraft = Draft["fields"][number];
export type PriorityDraft = Draft["priorities"][number];

export const FIELD_KIND_LABELS: Record<TaskFieldKind, string> = { list: "List of values", number: "Number", text: "Text" };
const FIELD_KINDS = (Object.keys(FIELD_KIND_LABELS) as TaskFieldKind[]).map((kind) => ({ value: kind, label: FIELD_KIND_LABELS[kind] }));

function moved<T>(list: readonly T[], index: number, by: number): T[] {
  const next = [...list];
  const to = index + by;
  if (to < 0 || to >= next.length) return next;
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

function splitValues(text: string): string[] {
  return text.split(",").map((value) => value.trim()).filter(Boolean);
}

/** What a field holds, in a few words: "List · S, M, L", "Number", "Text". */
function fieldSummary(field: Pick<FieldDraft, "kind" | "values">): string {
  return field.kind === "list" ? `List · ${(field.values ?? []).join(", ")}` : FIELD_KIND_LABELS[field.kind];
}

/** The board's fields as a table (mockup v5, 07): Priority first, built in,
 *  then the board's own; a row opens its editor with the pencil; New field
 *  adds one at the end. Saved with the rest of the settings. */
export const BoardFieldsTab = (props: {
  fields: FieldDraft[];
  priorities: PriorityDraft[];
  onFields: (fields: FieldDraft[]) => void;
  onPriorities: (priorities: PriorityDraft[]) => void;
}): JSX.Element => {
  // "priority", a field's index, or nothing.
  const [editing, setEditing] = useState<"priority" | number>();
  const toggle = (row: "priority" | number): void => setEditing((current) => current === row ? undefined : row);
  const setField = (index: number, next: FieldDraft): void => props.onFields(props.fields.map((field, at) => at === index ? next : field));
  return (
    <div className="tasks-fields" data-testid="tasks-settings-fields">
      <div className="tasks-fields-row tasks-fields-head" aria-hidden="true">
        <span>Field</span><span>Values</span><span>On cards</span><span />
      </div>
      <div className="tasks-fields-row" data-testid="tasks-settings-priority-row">
        <span className="tasks-fields-name">Priority</span>
        <span className="tasks-fields-values">List · {props.priorities.map((priority) => priority.name).join(", ")}</span>
        <Switch checked disabled aria-label="Priority on cards" />
        <span className="tasks-fields-actions">
          <span className="tasks-fields-note">built in</span>
          <span className="tasks-fields-tools">
            <IconButton icon={PencilSimpleIcon} size="xs" label="Edit priorities" tooltip="Edit priorities" onClick={() => toggle("priority")} />
          </span>
        </span>
      </div>
      {editing === "priority" && <PriorityEditor priorities={props.priorities} onChange={props.onPriorities} />}
      {props.fields.map((field, index) => (
        <div key={index} className="tasks-fields-group">
          <div className="tasks-fields-row" data-testid="tasks-settings-field-row">
            <span className="tasks-fields-name">{field.name || "Untitled"}</span>
            <span className="tasks-fields-values">{fieldSummary(field)}</span>
            <Switch checked={field.onCards === true} aria-label={`${field.name} on cards`}
              onChange={(event) => setField(index, { ...field, onCards: event.target.checked })} />
            <span className="tasks-fields-actions tasks-fields-tools">
              <IconButton icon={PencilSimpleIcon} size="xs" label="Edit field" tooltip="Edit field" onClick={() => toggle(index)} />
              <IconButton icon={ArrowUpIcon} size="xs" label="Move up" disabled={index === 0} onClick={() => props.onFields(moved(props.fields, index, -1))} />
              <IconButton icon={ArrowDownIcon} size="xs" label="Move down" disabled={index === props.fields.length - 1}
                onClick={() => props.onFields(moved(props.fields, index, 1))} />
              <IconButton icon={TrashIcon} size="xs" tone="danger" label="Remove field"
                onClick={() => { setEditing(undefined); props.onFields(props.fields.filter((_, at) => at !== index)); }} />
            </span>
          </div>
          {editing === index && <FieldEditor field={field} onChange={(next) => setField(index, next)} />}
        </div>
      ))}
      <NewField onAdd={(field) => props.onFields([...props.fields, field])} />
    </div>
  );
};

/** One field's name, kind and values, as it is changed. */
const FieldEditor = (props: { field: FieldDraft; onChange: (field: FieldDraft) => void }): JSX.Element => (
  <div className="tasks-fields-editor">
    <Input aria-label="Field name" value={props.field.name} onChange={(event) => props.onChange({ ...props.field, name: event.target.value })} />
    <AppSelect size="sm" value={props.field.kind} ariaLabel="Field kind" placeholder="Kind" options={FIELD_KINDS}
      onValueChange={(kind) => props.onChange({ ...props.field, kind: kind as TaskFieldKind })} />
    {props.field.kind === "list" && (
      <ValuesInput key={(props.field.values ?? []).join(",")} values={props.field.values ?? []}
        onChange={(values) => props.onChange({ ...props.field, values })} />
    )}
  </div>
);

/** The priorities: names in order, and which show in red. */
const PriorityEditor = (props: { priorities: PriorityDraft[]; onChange: (priorities: PriorityDraft[]) => void }): JSX.Element => {
  const set = (index: number, next: PriorityDraft): void => props.onChange(props.priorities.map((priority, at) => at === index ? next : priority));
  return (
    <div className="tasks-fields-editor is-list" data-testid="tasks-settings-priorities">
      {props.priorities.map((priority, index) => (
        <div key={index} className="tasks-settings-row">
          <Input aria-label="Priority name" value={priority.name} onChange={(event) => set(index, { ...priority, name: event.target.value })} />
          <label className="tasks-settings-switch">
            <Switch checked={priority.red === true} onChange={(event) => set(index, { ...priority, red: event.target.checked })} />Red
          </label>
          <IconButton icon={ArrowUpIcon} size="xs" label="Move up" disabled={index === 0} onClick={() => props.onChange(moved(props.priorities, index, -1))} />
          <IconButton icon={ArrowDownIcon} size="xs" label="Move down" disabled={index === props.priorities.length - 1}
            onClick={() => props.onChange(moved(props.priorities, index, 1))} />
          <IconButton icon={TrashIcon} size="xs" tone="danger" label="Remove priority" onClick={() => props.onChange(props.priorities.filter((_, at) => at !== index))} />
        </div>
      ))}
      <button type="button" className="task-add" onClick={() => props.onChange([...props.priorities, { name: "", red: false }])}>
        <PlusIcon size={12} aria-hidden="true" />Add priority
      </button>
    </div>
  );
};

/** A new field: its name, kind, values and whether cards show it. */
const NewField = (props: { onAdd: (field: FieldDraft) => void }): JSX.Element => {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<TaskFieldKind>("list");
  const [values, setValues] = useState("");
  const [onCards, setOnCards] = useState(true);
  const add = (): void => {
    if (!name.trim()) return;
    props.onAdd({ name: name.trim(), kind, ...(kind === "list" ? { values: splitValues(values) } : {}), onCards });
    setName("");
    setValues("");
  };
  return (
    <div className="tasks-fields-new" data-testid="tasks-settings-new-field">
      <span className="tasks-fields-new-title">New field</span>
      <div className="tasks-fields-new-form">
        <Input aria-label="New field name" placeholder="Risk" value={name} onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") add(); }} />
        <AppSelect size="sm" variant="ghost" value={kind} ariaLabel="New field kind" placeholder="Kind" options={FIELD_KINDS}
          onValueChange={(next) => setKind(next as TaskFieldKind)} />
        {kind === "list"
          ? <Input className="grow" aria-label="New field values" placeholder="Low, Medium, High" value={values} onChange={(event) => setValues(event.target.value)} />
          : <span className="grow" />}
        <label className="tasks-settings-switch">
          <Switch checked={onCards} onChange={(event) => setOnCards(event.target.checked)} />On cards
        </label>
        <Button size="sm" variant="outline" disabled={!name.trim()} onClick={add} data-testid="tasks-settings-add-field">Add</Button>
      </div>
      <p className="task-muted">Kinds: list of values, number, text. An agent can do the same: “add a Size field with S, M, L and show it on cards”.</p>
    </div>
  );
};

/** A list field's values as one line, comma-separated; kept as typed until
 *  it loses focus. */
const ValuesInput = (props: { values: string[]; onChange: (values: string[]) => void }): JSX.Element => {
  const [text, setText] = useState(props.values.join(", "));
  return (
    <Input aria-label="Values" placeholder="Low, Medium, High" value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => props.onChange(splitValues(text))} />
  );
};
