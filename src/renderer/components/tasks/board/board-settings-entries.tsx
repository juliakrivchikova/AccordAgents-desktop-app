import { Fragment, type ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";

import { IconButton } from "../../primitives";

function moved<T>(list: readonly T[], index: number, by: number): T[] {
  const next = [...list];
  const to = index + by;
  if (to < 0 || to >= next.length) return next;
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** A list of the board's entries: each row its controls, its place and a
 *  remove; "Add" puts a new one at its end. A row `instead` gives something
 *  for is shown so, without the controls; `onRemove` decides a remove. */
export const Entries = <T,>(props: {
  items: T[];
  onChange: (items: T[]) => void;
  row: (item: T, set: (next: T) => void) => ReactNode;
  addLabel: string;
  make: () => T;
  testId: string;
  instead?: (item: T) => ReactNode;
  onRemove?: (index: number) => void;
}): JSX.Element => (
  <div className="tasks-settings-list" data-testid={props.testId}>
    {props.items.map((item, index) => <Fragment key={index}>{props.instead?.(item) ?? (
      <div className="tasks-settings-row">
        {props.row(item, (next) => props.onChange(props.items.map((entry, at) => at === index ? next : entry)))}
        <IconButton icon={ArrowUpIcon} size="xs" label="Move up" disabled={index === 0} onClick={() => props.onChange(moved(props.items, index, -1))} />
        <IconButton icon={ArrowDownIcon} size="xs" label="Move down" disabled={index === props.items.length - 1} onClick={() => props.onChange(moved(props.items, index, 1))} />
        <IconButton icon={TrashIcon} size="xs" tone="danger" label="Remove"
          onClick={() => props.onRemove ? props.onRemove(index) : props.onChange(props.items.filter((_, at) => at !== index))} />
      </div>
    )}</Fragment>)}
    <button type="button" className="task-add" onClick={() => props.onChange([...props.items, props.make()])}>
      <PlusIcon size={12} aria-hidden="true" />{props.addLabel}
    </button>
  </div>
);
