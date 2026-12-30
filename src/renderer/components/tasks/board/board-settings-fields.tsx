import { useState } from "react";
import { PlusIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Fold, FoldCaret } from "@/components/ui/fold";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { t, useLocale, type AppText } from "@/renderer/lib/i18n";
import { TASK_FIELD_KINDS, type TaskBoardChange, type TaskFieldKind } from "../../../../shared/tasks";
import { AppSelect } from "../../primitives";
import { PriorityIcon } from "./board-icons";
import { Entries } from "./board-settings-entries";

type Draft = Required<TaskBoardChange>;
type FieldDraft = Draft["fields"][number];
type PriorityDraft = Draft["priorities"][number];

const FIELD_KIND_LABELS: Record<TaskFieldKind, AppText> = { list: "List of values", number: "Number", text: "Text" };
const FIELD_KINDS = TASK_FIELD_KINDS.map((kind) => ({ value: kind, label: FIELD_KIND_LABELS[kind] }));

// A quote after a comma and a space opens the next value: it does not close this one.
const VALUE = /\s*(?:"((?:[^"]|"")*)(?<!,\s+)"([^",]*)|([^,]*))(?:,|$)/g;

/** A list's values from one line, a comma between them; one with a comma of
 *  its own stands in quotes ("Austin, TX"), as in a CSV file. A quote left
 *  open is a character as any other: it does not take the values after it. */
function splitValues(text: string): string[] {
  const values = [...text.matchAll(VALUE)].map(([, quoted, after, plain]) => quoted === undefined ? plain : quoted.replace(/""/g, '"') + after);
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function valuesLine(values: readonly string[]): string {
  return values.map((value) => value.includes(",") || value.startsWith('"') ? `"${value.replace(/"/g, '""')}"` : value).join(", ");
}

/** The field being typed in the table's last row. */
export interface NewFieldDraft {
  name: string;
  kind: TaskFieldKind;
  values: string;
  onCards: boolean;
}

export const NEW_FIELD: NewFieldDraft = { name: "", kind: "list", values: "", onCards: true };

/** The field that row makes, once it has a name. */
export function addedField({ name, kind, values, onCards }: NewFieldDraft): FieldDraft | undefined {
  return name.trim() ? { name: name.trim(), kind, ...(kind === "list" ? { values: splitValues(values) } : {}), onCards } : undefined;
}

/** The board's fields as a table edited in place (mockup v5, 07): Priority
 *  first, built in, its values in a fold; then the board's own; the last row
 *  adds one. Saved with the rest of the settings. */
export const BoardFieldsTab = (props: {
  fields: FieldDraft[];
  priorities: PriorityDraft[];
  onFields: (fields: FieldDraft[]) => void;
  onPriorities: (priorities: PriorityDraft[]) => void;
  adding: NewFieldDraft;
  onAdding: (adding: NewFieldDraft) => void;
}): JSX.Element => {
  useLocale();
  const [openPriorities, setOpenPriorities] = useState(false);
  return (
    <Entries<FieldDraft> items={props.fields} onChange={props.onFields} table testId="tasks-settings-fields" rowTestId="tasks-settings-field-row"
      head={
        <>
          <div className="tasks-settings-row tasks-settings-table-head" aria-hidden="true">
            <span /><span>{t("Field")}</span><span>{t("Kind")}</span><span>{t("Values")}</span><span>{t("On cards")}</span><span />
          </div>
          <div className="tasks-settings-row" data-testid="tasks-settings-priority-row">
            <span />
            <span className="tasks-settings-fixed">{t("Priority")}</span>
            <span className="tasks-settings-fixed">{t(FIELD_KIND_LABELS.list)}</span>
            <Button size="sm" variant="ghost" className="tasks-settings-values min-w-0 justify-start font-normal" aria-label={t("Edit priorities")} aria-expanded={openPriorities}
              onClick={() => setOpenPriorities((open) => !open)}>
              <span>{props.priorities.map((priority) => priority.name).join(", ")}</span><FoldCaret />
            </Button>
            <Switch checked disabled aria-label={t("Priority on cards")} />
            <span className="tasks-settings-note">{t("Built in")}</span>
          </div>
          <Fold open={openPriorities} className="tasks-settings-nested">
            <PriorityEditor priorities={props.priorities} onChange={props.onPriorities} />
          </Fold>
        </>
      }
      row={(field, change) => (
        <>
          <Input variant="ghost" aria-label={t("Field name")} placeholder={t("Field name")} value={field.name}
            onChange={(event) => change({ ...field, name: event.target.value })} />
          <KindSelect label={t("Field kind")} kind={field.kind} onChange={(kind) => change({ ...field, kind })} />
          {field.kind === "list"
            ? <ValuesInput values={field.values ?? []} onChange={(values) => change({ ...field, values })} />
            : <span />}
          <Switch checked={field.onCards === true} aria-label={t("{name} on cards", { name: field.name })}
            onChange={(event) => change({ ...field, onCards: event.target.checked })} />
        </>
      )}
      foot={<NewField draft={props.adding} onChange={props.onAdding} onAdd={(field) => {
        props.onFields([...props.fields, field]);
        props.onAdding({ ...props.adding, name: "", values: "" });
      }} />} />
  );
};

const KindSelect = (props: { label: string; kind: TaskFieldKind; onChange: (kind: TaskFieldKind) => void }): JSX.Element => {
  useLocale();
  return (
    <AppSelect size="sm" variant="ghost" value={props.kind} ariaLabel={props.label} placeholder={t("Kind")}
      options={FIELD_KINDS.map((option) => ({ ...option, label: t(option.label) }))}
      onValueChange={(kind) => props.onChange(kind as TaskFieldKind)} />
  );
};

/** The priorities: names in order, the most urgent first, and which show in red. */
const PriorityEditor = (props: { priorities: PriorityDraft[]; onChange: (priorities: PriorityDraft[]) => void }): JSX.Element => {
  useLocale();
  return (
    <Entries<PriorityDraft> items={props.priorities} onChange={props.onChange} testId="tasks-settings-priorities" add={{ label: t("Add priority"), item: { name: "", red: false } }}
      row={(priority, change, rank) => (
        <>
          <PriorityIcon rank={rank} red={priority.red} />
          <Input variant="ghost" aria-label={t("Priority name")} placeholder={t("Priority name")} value={priority.name}
            onChange={(event) => change({ ...priority, name: event.target.value })} />
          <span className="tasks-settings-note">{t("Red")}</span>
          <Switch checked={priority.red === true} aria-label={t("{name} in red", { name: priority.name })} onChange={(event) => change({ ...priority, red: event.target.checked })} />
        </>
      )} />
  );
};

interface NewFieldProps {
  draft: NewFieldDraft;
  onChange: (draft: NewFieldDraft) => void;
  onAdd: (field: FieldDraft) => void;
}

/** The table's last row: a new field's name, kind, values and whether cards show it. */
const NewField = ({ draft, onChange, onAdd }: NewFieldProps): JSX.Element => {
  useLocale();
  const { name, kind, values, onCards } = draft;
  const field = addedField(draft);
  return (
    <form className="tasks-settings-row tasks-settings-new" data-testid="tasks-settings-new-field"
      onSubmit={(event) => { event.preventDefault(); if (field) onAdd(field); }}>
      <PlusIcon size={14} aria-hidden="true" />
      <Input variant="ghost" aria-label={t("New field name")} placeholder={t("New field")} value={name} onChange={(event) => onChange({ ...draft, name: event.target.value })} />
      <KindSelect label={t("New field kind")} kind={kind} onChange={(next) => onChange({ ...draft, kind: next })} />
      {kind === "list"
        ? <Input variant="ghost" aria-label={t("New field values")} placeholder={t("Low, Medium, High")} value={values} onChange={(event) => onChange({ ...draft, values: event.target.value })} />
        : <span />}
      <Switch checked={onCards} aria-label={t("New field on cards")} onChange={(event) => onChange({ ...draft, onCards: event.target.checked })} />
      <Button type="submit" size="xs" variant="outline" disabled={!field} data-testid="tasks-settings-add-field">{t("Add")}</Button>
    </form>
  );
};

/** A list field's values as one line. */
const ValuesInput = (props: { values: string[]; onChange: (values: string[]) => void }): JSX.Element => {
  useLocale();
  const [typed, setTyped] = useState("");
  // As typed while it says these values; a field moved into this row shows its own.
  const text = splitValues(typed).join("\n") === props.values.join("\n") ? typed : valuesLine(props.values);
  return (
    <Input variant="ghost" aria-label={t("Values")} placeholder={t("Low, Medium, High")} value={text}
      onChange={(event) => {
        setTyped(event.target.value);
        props.onChange(splitValues(event.target.value));
      }} />
  );
};
