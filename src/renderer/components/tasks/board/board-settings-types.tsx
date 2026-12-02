import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { TaskBoardChange, TaskType } from "../../../../shared/tasks";
import { AppSelect } from "../../primitives";
import { Entries } from "./board-settings-entries";

type Draft = Required<TaskBoardChange>;
type TypeDraft = Draft["types"][number];
type Replacements = Record<string, string>;

const tasks = (count: number): string => `${count} task${count === 1 ? "" : "s"}`;

/** How many tasks a saved type will have once saved: its own and those of
 *  the types removed into it; nothing while the counts are not read. */
function tasksOf(id: string, use: Record<string, number> | undefined, replacements: Replacements): number | undefined {
  if (!use) return undefined;
  return Object.entries(replacements).reduce((sum, [from, to]) => to === id ? sum + (use[from] ?? 0) : sum, use[id] ?? 0);
}

/** The replacements a save sends: only for types the save removes (one
 *  added again under its name keeps its tasks, as the server keeps its id). */
export function sentReplacements(types: readonly TypeDraft[], replacements: Replacements, saved: readonly TaskType[]): Replacements {
  const names = new Set(types.map((type) => type.name.trim().toLowerCase()));
  return Object.fromEntries(Object.entries(replacements).filter(([from]) => {
    if (types.some((type) => type.id === from)) return false;
    const name = saved.find((type) => type.id === from)?.name.toLowerCase();
    return !name || !names.has(name);
  }));
}

/** The board's types. Every task keeps a type (the User, 2026-12-02), so
 *  removing a type tasks have asks which type they move to, as Jira does;
 *  the move happens on Save, one line in each task's history. */
export const BoardTypesTab = (props: {
  saved: readonly TaskType[];
  types: TypeDraft[];
  replacements: Replacements;
  /** Tasks per saved type id; undefined while not read (every remove asks). */
  use?: Record<string, number>;
  onChange: (types: TypeDraft[], replacements: Replacements) => void;
}): JSX.Element => {
  const [removing, setRemoving] = useState<{ id: string; to?: string }>();
  const name = (id: string): string => props.types.find((type) => type.id === id)?.name || props.saved.find((type) => type.id === id)?.name || id;
  const without = (index: number, replacements: Replacements): void => props.onChange(props.types.filter((_, at) => at !== index), replacements);
  const remove = (index: number): void => {
    const id = props.types[index]?.id;
    const count = id ? tasksOf(id, props.use, props.replacements) : 0;
    if (!id || count === 0) {
      // Nothing moves into a type without tasks.
      without(index, Object.fromEntries(Object.entries(props.replacements).filter(([, to]) => to !== id)));
      return;
    }
    setRemoving({ id });
  };
  const confirm = (): void => {
    if (!removing?.to) return;
    const { id, to } = removing;
    // Tasks already moving into this type move on to the new one.
    const replacements = Object.fromEntries(Object.entries(props.replacements).map(([from, target]) => [from, target === id ? to : target]));
    replacements[id] = to;
    without(props.types.findIndex((type) => type.id === id), replacements);
    setRemoving(undefined);
  };
  const prompt = (type: TypeDraft): JSX.Element | undefined => {
    if (!removing || type.id !== removing.id) return undefined;
    const count = tasksOf(removing.id, props.use, props.replacements);
    const targets = props.types.filter((entry) => entry.id && entry.id !== removing.id).map((entry) => ({ value: entry.id!, label: entry.name.trim() || name(entry.id!) }));
    const label = `“${type.name.trim() || name(removing.id)}”`;
    return (
      <div className="tasks-settings-row tasks-settings-remove" data-testid="tasks-settings-type-remove">
        <span className="grow">
          {targets.length === 0
            ? `${label} is the type of ${count === undefined ? "tasks" : tasks(count)}, and there is no other saved type to move them to.`
            : count === undefined ? `Tasks of type ${label} move to` : `${label} is the type of ${tasks(count)}. Move ${count === 1 ? "it" : "them"} to`}
        </span>
        {targets.length > 0 && (
          <AppSelect size="sm" value={removing.to ?? ""} ariaLabel="Move its tasks to" placeholder="Type" testId="tasks-settings-type-target"
            options={targets} onValueChange={(to) => setRemoving({ ...removing, to })} />
        )}
        <Button size="sm" variant="ghost" onClick={() => setRemoving(undefined)}>Cancel</Button>
        {targets.length > 0 && (
          <Button size="sm" variant="destructive" disabled={!removing.to} onClick={confirm} data-testid="tasks-settings-type-remove-confirm">Remove</Button>
        )}
      </div>
    );
  };
  return (
    <>
      <Entries items={props.types} onChange={(types) => props.onChange(types, props.replacements)} addLabel="Add type" testId="tasks-settings-types"
        make={() => ({ name: "" })} instead={prompt} onRemove={remove}
        row={(type, change) => <Input aria-label="Type name" value={type.name} onChange={(event) => change({ ...type, name: event.target.value })} />} />
      {Object.entries(props.replacements).map(([from, to]) => {
        const count = props.use?.[from];
        if (count === 0) return null;
        return (
          <p key={from} className="task-muted" data-testid="tasks-settings-type-move">
            {count === undefined ? `Tasks of ${name(from)}` : `${tasks(count)} of ${name(from)}`} move to {name(to)} on Save.
          </p>
        );
      })}
    </>
  );
};
