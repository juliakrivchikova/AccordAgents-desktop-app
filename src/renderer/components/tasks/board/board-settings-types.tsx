import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t, useLocale } from "@/renderer/lib/i18n";
import { TASK_BOARD_NAME_MAX_CHARS, type TaskBoardChange, type TaskType } from "../../../../shared/tasks";
import { AppSelect } from "../../primitives";
import { boardName, TypeIcon } from "./board-icons";
import { Entries } from "./board-settings-entries";

type Draft = Required<TaskBoardChange>;
type TypeDraft = Draft["types"][number];
type Replacements = Record<string, string>;

const tasks = (count: number): string => t(count === 1 ? "{count} task" : "{count} tasks", { count });

/** A record's own entry: a type named "Constructor" has the id "constructor". */
export function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

/** Tasks per saved type id; null when the server does not count them (one
 *  not updated yet, which would clear a removed type), undefined while not read. */
export type TypeUse = Record<string, number> | null | undefined;

/** How many tasks a saved type will have once saved: its own and those of
 *  the types removed into it; nothing while the counts are not known. */
function tasksOf(id: string, use: TypeUse, replacements: Replacements): number | undefined {
  if (!use) return undefined;
  return Object.entries(replacements).reduce((sum, [from, to]) => to === id ? sum + (own(use, from) ?? 0) : sum, own(use, id) ?? 0);
}

/** A name as the server compares it (oneLine, lower case). */
function comparedName(name: string): string {
  const flat = name.replace(/\s+/g, " ").trim();
  return (flat.length > TASK_BOARD_NAME_MAX_CHARS ? `${flat.slice(0, TASK_BOARD_NAME_MAX_CHARS - 1)}…` : flat).toLowerCase();
}

/** The saved types a save removes, as the server tells them: no entry keeps
 *  the id, and no new entry (one without an id) takes it back by its name. */
export function removedTypes(types: readonly TypeDraft[], saved: readonly TaskType[]): TaskType[] {
  const kept = new Set(types.map((type) => type.id).filter(Boolean));
  const added = new Set(types.filter((type) => !type.id).map((type) => comparedName(type.name)));
  return saved.filter((type) => !kept.has(type.id) && !added.has(comparedName(type.name)));
}

/** Removed types that tasks have (now) with no type to move them to. */
export function unplacedTypes(types: readonly TypeDraft[], replacements: Replacements, saved: readonly TaskType[], use: Record<string, number>): TaskType[] {
  const sent = sentReplacements(types, replacements, saved);
  return removedTypes(types, saved).filter((type) => (own(use, type.id) ?? 0) > 0 && own(sent, type.id) === undefined);
}

/** The replacements a save sends: only for the types it removes (one added
 *  again under its name keeps its tasks, as the server keeps its id), and to
 *  the types it keeps (one added again and renamed since is a new type). */
export function sentReplacements(types: readonly TypeDraft[], replacements: Replacements, saved: readonly TaskType[]): Replacements {
  const removed = new Set(removedTypes(types, saved).map((type) => type.id));
  const kept = new Set(saved.map((type) => type.id).filter((id) => !removed.has(id)));
  return Object.fromEntries(Object.entries(replacements).filter(([from, to]) => removed.has(from) && kept.has(to)));
}

/** The board's types. Every task keeps a type (the User, 2026-12-02), so
 *  removing a type tasks have asks which type they move to, as Jira does;
 *  the move happens on Save, one line in each task's history. */
export const BoardTypesTab = (props: {
  saved: readonly TaskType[];
  types: TypeDraft[];
  replacements: Replacements;
  /** Every remove of a saved type asks while the counts are not known. */
  use: TypeUse;
  onChange: (types: TypeDraft[], replacements: Replacements) => void;
}): JSX.Element => {
  useLocale();
  const [removing, setRemoving] = useState<{ id: string; to?: string }>();
  const name = (id: string): string => props.types.find((type) => type.id === id)?.name || props.saved.find((type) => type.id === id)?.name || id;
  const without = (index: number, replacements: Replacements): void => props.onChange(props.types.filter((_, at) => at !== index), replacements);
  // The moves a save makes: a type added again by name keeps its tasks.
  const active = sentReplacements(props.types, props.replacements, props.saved);
  // One added under the name of a type taken off is that type, with its tasks.
  const savedId = (type: TypeDraft): string | undefined => type.id
    ?? props.saved.find((entry) => comparedName(entry.name) === comparedName(type.name) && !props.types.some((kept) => kept.id === entry.id))?.id;
  /** The types tasks can move to: those the board has already. */
  const targetsBut = (removed?: string) => props.types.flatMap((type) => {
    const id = savedId(type);
    return id === undefined || id === removed ? [] : [{ value: id, label: boardName(type.name.trim() || name(id)) }];
  });
  // The type chosen for the tasks of the one being removed, while it is there itself.
  const target = targetsBut(removing?.id).find((type) => type.value === removing?.to)?.value;
  const remove = (index: number): void => {
    const id = savedId(props.types[index]!);
    const count = id ? tasksOf(id, props.use, active) : 0;
    if (!id || count === 0) {
      // Nothing moves into a type without tasks.
      without(index, Object.fromEntries(Object.entries(props.replacements).filter(([, to]) => to !== id)));
      return;
    }
    setRemoving({ id });
  };
  const confirm = (): void => {
    if (!removing || !target) return;
    const { id } = removing;
    // Tasks already moving into this type move on to the new one.
    const replacements = Object.fromEntries(Object.entries(props.replacements).map(([from, to]) => [from, to === id ? target : to]));
    replacements[id] = target;
    without(props.types.findIndex((type) => savedId(type) === id), replacements);
    setRemoving(undefined);
  };
  const prompt = (type: TypeDraft): JSX.Element | undefined => {
    if (!removing || savedId(type) !== removing.id) return undefined;
    const count = tasksOf(removing.id, props.use, active);
    // A server not updated yet would clear the type on its tasks: no Remove until it updates.
    const targets = props.use === null ? [] : targetsBut(removing.id);
    const label = `“${type.name.trim() || name(removing.id)}”`;
    return (
      <div className="tasks-settings-row tasks-settings-remove" data-testid="tasks-settings-type-remove">
        <span className="grow">
          {props.use === null
            ? t("Your server has not updated yet: removing {label} now would leave its tasks without a type. Remove it once the server updates.", { label })
            : targets.length === 0
              ? (count === undefined
                ? t("{label} is the type of tasks, and there is no other saved type to move them to.", { label })
                : t(
                  count === 1
                    ? "{label} is the type of {count} task, and there is no other saved type to move them to."
                    : "{label} is the type of {count} tasks, and there is no other saved type to move them to.",
                  { label, count }
                ))
              : (count === undefined
                ? t("Tasks of type {label} move to", { label })
                : t(
                  count === 1
                    ? "{label} is the type of {count} task. Move it to"
                    : "{label} is the type of {count} tasks. Move them to",
                  { label, count }
                ))}
        </span>
        {targets.length > 0 && (
          <AppSelect size="sm" value={target ?? ""} ariaLabel={t("Move its tasks to")} placeholder={t("Type")} testId="tasks-settings-type-target"
            options={targets} onValueChange={(to) => setRemoving({ ...removing, to })} />
        )}
        <Button size="sm" variant="ghost" onClick={() => setRemoving(undefined)}>{t("Cancel")}</Button>
        {targets.length > 0 && (
          <Button size="sm" variant="destructive" disabled={!target} onClick={confirm} data-testid="tasks-settings-type-remove-confirm">{t("Remove")}</Button>
        )}
      </div>
    );
  };
  // Types removed while they had no tasks that have some by Save's count.
  const unplaced = props.use ? unplacedTypes(props.types, props.replacements, props.saved, props.use) : [];
  const savedTargets = targetsBut();
  return (
    <>
      <Entries<TypeDraft> items={props.types} onChange={(types) => props.onChange(types, props.replacements)} testId="tasks-settings-types"
        add={{ label: t("Add type"), item: { name: "" } }}
        instead={prompt} onRemove={remove}
        row={(type, change) => {
          const id = savedId(type);
          const count = id ? tasksOf(id, props.use, active) : 0;
          return (
            <>
              <span className="tasks-settings-mark"><TypeIcon name={type.name} /></span>
              <Input variant="ghost" aria-label={t("Type name")} placeholder={t("Type name")} value={type.name}
                onChange={(event) => change({ ...type, name: event.target.value })} />
              {count ? <span className="tasks-settings-note">{tasks(count)}</span> : null}
            </>
          );
        }} />
      {unplaced.map((type) => {
        const count = own(props.use ?? {}, type.id) ?? 0;
        return (
          <div key={type.id} className="tasks-settings-row tasks-settings-remove" data-testid="tasks-settings-type-unplaced">
            <span className="grow">
              {savedTargets.length
                ? t(
                  count === 1
                    ? "“{name}” is the type of {count} task now. Move it to"
                    : "“{name}” is the type of {count} tasks now. Move them to",
                  { name: type.name, count }
                )
                : t(
                  count === 1
                    ? "“{name}” is the type of {count} task now, and there is no other saved type to move it to: add “{name}” back, or Cancel to leave the board as it is."
                    : "“{name}” is the type of {count} tasks now, and there is no other saved type to move them to: add “{name}” back, or Cancel to leave the board as it is.",
                  { name: type.name, count }
                )}
            </span>
            {savedTargets.length > 0 && (
              <AppSelect size="sm" value="" ariaLabel={t("Move its tasks to")} placeholder={t("Type")} testId="tasks-settings-type-unplaced-target"
                options={savedTargets} onValueChange={(to) => props.onChange(props.types, { ...props.replacements, [type.id]: to })} />
            )}
          </div>
        );
      })}
      {Object.entries(active).map(([from, to]) => {
        const count = props.use ? own(props.use, from) ?? 0 : undefined;
        if (count === 0) return null;
        return (
          <p key={from} className="task-muted" data-testid="tasks-settings-type-move">
            {count === undefined
              ? t("Tasks of {from} move to {to} on Save.", { from: name(from), to: name(to) })
              : t(
                count === 1
                  ? "{count} task of {from} moves to {to} on Save."
                  : "{count} tasks of {from} move to {to} on Save.",
                { count, from: name(from), to: name(to) }
              )}
          </p>
        );
      })}
    </>
  );
};
