import {
  BugIcon, CellSignalFullIcon, CellSignalHighIcon, CellSignalLowIcon, CellSignalMediumIcon, CheckCircleIcon, CircleDashedIcon, CircleHalfIcon,
  DiamondIcon, DotsThreeCircleIcon, MagnifyingGlassIcon, MinusCircleIcon, PauseCircleIcon, TagIcon, WarningCircleIcon, type Icon
} from "@phosphor-icons/react";

import { t } from "@/renderer/lib/i18n";
import { boardNameText, type TaskBoard, type TaskColumnKind } from "../../../../shared/tasks";
import type { AppSelectOption } from "../../primitives";

const COLUMN_MARKS: Record<TaskColumnKind, { icon: Icon; tone: string; filled?: boolean }> = {
  backlog: { icon: CircleDashedIcon, tone: "text-ui-text-3" },
  working: { icon: CircleHalfIcon, tone: "text-ui-info-dot" },
  paused: { icon: PauseCircleIcon, tone: "text-ui-text-3" },
  blocked: { icon: MinusCircleIcon, tone: "text-ui-danger-dot", filled: true },
  done: { icon: CheckCircleIcon, tone: "text-ui-success-dot", filled: true },
  other: { icon: DotsThreeCircleIcon, tone: "text-ui-info" }
};

/** What a column is for, by its kind. */
export const ColumnIcon = ({ kind }: { kind: TaskColumnKind }): JSX.Element => {
  // A server of another version may name a kind this app does not know.
  const { icon: Mark, tone, filled } = COLUMN_MARKS[kind] ?? COLUMN_MARKS.other;
  return <Mark size={16} weight={filled ? "fill" : "regular"} className={`shrink-0 ${tone}`} aria-hidden="true" />;
};

// A type is the project's own word: the default ones have their marks, any other a tag.
const TYPE_MARKS = new Map<string, Icon>([["bug", BugIcon], ["feature", DiamondIcon], ["analysis", MagnifyingGlassIcon]]);

/** A column's, type's or priority's name: the board's own words as they are, the ones the app gave it in its language. */
export const boardName = (name: string): string => boardNameText(name, t);

export const TypeIcon = ({ name }: { name: string }): JSX.Element => {
  const Mark = TYPE_MARKS.get(name.trim().toLowerCase()) ?? TagIcon;
  return <Mark size={14} className="shrink-0" aria-hidden="true" />;
};

const PRIORITY_MARKS: readonly Icon[] = [WarningCircleIcon, CellSignalFullIcon, CellSignalHighIcon, CellSignalMediumIcon];

/** A priority by its place on the board's list (0 is the most urgent), red when the board says so. */
export const PriorityIcon = ({ rank, red }: { rank: number; red?: boolean }): JSX.Element => {
  const Mark = PRIORITY_MARKS[rank] ?? CellSignalLowIcon;
  return <Mark size={16} weight={rank === 0 ? "fill" : "bold"} className={`shrink-0 ${red ? "text-ui-danger" : "text-ui-text-3"}`} aria-hidden="true" />;
};

export function priorityOptions(board: Pick<TaskBoard, "priorities">): AppSelectOption[] {
  return board.priorities.map(({ id, name, red }, rank) => ({ value: id, label: boardName(name), icon: <PriorityIcon rank={rank} red={red} /> }));
}

export function typeOptions(board: Pick<TaskBoard, "types">): AppSelectOption[] {
  return board.types.map(({ id, name }) => ({ value: id, label: boardName(name), icon: <TypeIcon name={name} /> }));
}

export function columnOptions(board: Pick<TaskBoard, "columns">): AppSelectOption[] {
  return board.columns.map(({ id, name, kind }) => ({ value: id, label: boardName(name), icon: <ColumnIcon kind={kind} /> }));
}
