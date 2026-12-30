import { useLayoutEffect, useRef, type ReactNode } from "react";
import { DotsSixVerticalIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";

import { checklistDropMove, checklistOrderAfterDrop } from "../../../../shared/taskChecklist";
import { t, useLocale } from "@/renderer/lib/i18n";
import { IconButton } from "../../primitives";
import { useChecklistDrag } from "../use-checklist-drag";

/** Where the focus goes once the list has changed: a row by its new place, and what in it. */
interface NextFocus {
  row: number;
  part: "[data-entry-handle]" | "input";
}

/** A list of the board's entries, edited in place: each row is dragged by its
 *  handle (or moved with the arrow keys on it) and removed at its end. A row
 *  `instead` gives something for is shown so, without the controls;
 *  `onRemove` decides a remove. A new one is added under them by `add`, or
 *  by the list's own `foot`. */
export const Entries = <T,>(props: {
  items: T[];
  onChange: (items: T[]) => void;
  row: (item: T, set: (next: T) => void, index: number) => ReactNode;
  testId: string;
  rowTestId?: string;
  /** Rows on the grid of the Fields table. */
  table?: boolean;
  head?: ReactNode;
  add?: { label: string; item: T };
  foot?: ReactNode;
  instead?: (item: T) => ReactNode;
  onRemove?: (index: number) => void;
}): JSX.Element => {
  useLocale();
  const { items, onChange, add } = props;
  const next = useRef<NextFocus>();
  const ids = items.map((_, index) => String(index));
  const { drag, line, list, listProps, handle } = useChecklistDrag(ids, (id, gap) => {
    if (!checklistDropMove(ids, id, gap)) return;
    // Rows are keyed by their place: the focus follows the entry to its new one, and does not stay in what is another's name now.
    if (list.current?.contains(document.activeElement)) next.current = { row: gap > Number(id) ? gap - 1 : gap, part: "[data-entry-handle]" };
    onChange(checklistOrderAfterDrop(ids, id, gap).map((key) => items[Number(key)]));
  });
  useLayoutEffect(() => {
    if (!next.current) return;
    const { row, part } = next.current;
    next.current = undefined;
    list.current?.children[row]?.querySelector<HTMLElement>(part)?.focus();
  });
  const dragState = (index: number): string => {
    if (drag?.id === String(index)) return " is-dragging";
    if (line === index) return " is-before";
    return line === items.length && index === items.length - 1 ? " is-after" : "";
  };
  return (
    <div className={`tasks-settings-list${props.table ? " is-table" : ""}`} data-testid={props.testId}>
      {props.head}
      <ul ref={list} {...listProps}>
        {items.map((item, index) => (
          <li key={index} className={`tasks-settings-entry${dragState(index)}`}>
            {props.instead?.(item) ?? (
              <div className="tasks-settings-row" data-testid={props.rowTestId}>
                <IconButton icon={DotsSixVerticalIcon} size="xs" label={t("Move")} tooltip={t("Drag to move")} aria-keyshortcuts="ArrowUp ArrowDown"
                  className="tasks-settings-handle" data-entry-handle {...handle(String(index))} />
                {props.row(item, (next) => onChange(items.map((entry, at) => at === index ? next : entry)), index)}
                <IconButton icon={TrashIcon} size="xs" tone="danger" label={t("Remove")} tooltip={t("Remove")} className="tasks-settings-remove-button"
                  onClick={() => props.onRemove ? props.onRemove(index) : onChange(items.filter((_, at) => at !== index))} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {add && (
        <button type="button" className="task-add tasks-settings-add"
          onClick={() => { next.current = { row: items.length, part: "input" }; onChange([...items, add.item]); }}>
          <PlusIcon size={14} aria-hidden="true" />{t(add.label)}
        </button>
      )}
      {props.foot}
    </div>
  );
};
