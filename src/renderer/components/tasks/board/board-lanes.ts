import { checklistHold } from "../../../../shared/taskChecklist";
import { TASK_TONE_ORDER, taskStatus, type TaskStatusView } from "../../../../shared/taskView";
import type { TaskBoard, TaskColumn, TaskField, TaskLive, TaskSummary } from "../../../../shared/tasks";
import type { ConversationSummary } from "../../../../shared/types";
import { boardProjectLabel, nameKey, type JoinedBoard } from "./board-projects";
import type { BoardOrder, BoardView } from "./board-view";
import { t } from "@/renderer/lib/i18n";
import { sayTask } from "../task-status-parts";
import { boardName } from "./board-icons";
import { boardTaskLive } from "./use-board";

/** A task as its card shows it. */
export interface BoardCardData {
  task: TaskSummary;
  status: TaskStatusView;
  live?: TaskLive;
  /** Its chat, as this computer lists it. */
  chat?: ConversationSummary;
  /** Its place on the board's list of priorities, 0 the most urgent; after them all for none. */
  priorityRank: number;
  /** Its project's fields shown on cards, with the ids its values have. */
  fields: readonly TaskField[];
  /** Its project, while the board shows several. */
  projectName?: string;
}

export interface BoardLane {
  column: TaskColumn;
  cards: BoardCardData[];
  /** Every task of the column: of its closed ones it lists the newest few. */
  count: number;
}

/** The latest to come to the column first; a title or a comment changed
 *  leaves a card where it stands. */
function byMove(left: BoardCardData, right: BoardCardData): number {
  return right.task.columnAt.localeCompare(left.task.columnAt) || right.task.columnSeq - left.task.columnSeq
    || left.task.id.localeCompare(right.task.id);
}

/** Of one priority, what needs the User first, then what is at work. */
function byPriority(left: BoardCardData, right: BoardCardData): number {
  return left.priorityRank - right.priorityRank || TASK_TONE_ORDER[left.status.tone] - TASK_TONE_ORDER[right.status.tone] || byMove(left, right);
}

function byUpdate(left: BoardCardData, right: BoardCardData): number {
  return right.task.updatedAt.localeCompare(left.task.updatedAt) || byMove(left, right);
}

/** What needs the User first, then what is at work, as the chat's side panel lists its tasks. */
function byActivity(left: BoardCardData, right: BoardCardData): number {
  return TASK_TONE_ORDER[left.status.tone] - TASK_TONE_ORDER[right.status.tone] || byUpdate(left, right);
}

const ORDERS: Record<BoardOrder, (left: BoardCardData, right: BoardCardData) => number> = { priority: byPriority, activity: byActivity, updated: byUpdate };

const isClosed = ({ task }: BoardCardData): boolean => task.labels.columnKind === "done";

/** The fields each project's cards show, under the ids of the joined board. */
function cardFields(joined: Pick<JoinedBoard, "boards" | "ids">, hidden: readonly string[]): Map<string, TaskField[]> {
  return new Map([...joined.boards].map(([project, board]) => {
    const ids = joined.ids.fields.get(project);
    return [project, board.fields.filter((field) => field.onCards && !hidden.includes(nameKey(field)))
      .map((field) => ({ ...field, id: ids?.get(field.id) ?? field.id }))];
  }));
}

/** The fields the View menu offers: every one some project shows on cards, by key and name. */
export function offeredFields(boards: Iterable<TaskBoard>): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const board of boards) for (const field of board.fields) if (field.onCards) names.set(nameKey(field), field.name);
  return names;
}

export interface BoardLanesInput {
  joined: JoinedBoard;
  /** The tasks the filters let through. */
  tasks: readonly TaskSummary[];
  /** The columns shown. */
  columns: readonly TaskColumn[];
  summaries: ReadonlyMap<string, ConversationSummary>;
  view: BoardView;
  /** The most cards a done column lists. */
  doneLimit: number;
  now: number;
}

/** The board's columns with their cards in the order chosen. Closed tasks
 *  come after, always the newest first, and only the newest few: columns
 *  joined by name may be a closed one in some projects only. */
export function boardLanes({ joined, tasks, columns, summaries, view, doneLimit, now }: BoardLanesInput): BoardLane[] {
  const ranks = new Map(joined.board.priorities.map((priority, index) => [priority.id, index]));
  const fields = cardFields(joined, view.hiddenFields);
  const cards = tasks.map((task): BoardCardData => {
    const chat = task.conversationId ? summaries.get(task.conversationId) : undefined;
    const live = boardTaskLive(task, chat);
    return {
      task, live, chat, status: taskStatus(task, live, now, "board", sayTask),
      priorityRank: (task.priority === undefined ? undefined : ranks.get(task.priority)) ?? ranks.size,
      fields: fields.get(task.project) ?? [],
      ...(joined.boards.size > 1 ? { projectName: boardProjectLabel(task.project) } : {})
    };
  });
  return columns.map((column): BoardLane => {
    const own = cards.filter((card) => card.task.column === column.id);
    const closed = own.filter(isClosed).sort(byMove);
    const open = own.filter((card) => !isClosed(card)).sort(ORDERS[view.order]);
    return { column, cards: [...open, ...closed.slice(0, doneLimit)], count: open.length + Math.max(closed.length, joined.doneTotals[column.id] ?? 0) };
  });
}

export interface BoardMove {
  /** The column in its own project's board: what the server is asked for. */
  target?: TaskColumn;
  /** Why the task cannot go there, as it is shown. */
  refusal?: string;
}

/** Where a task goes when it is dropped on a column of the joined board. */
export function boardMove(joined: JoinedBoard, task: TaskSummary, columnId: string): BoardMove {
  const ids = joined.ids.columns.get(task.project);
  const target = joined.boards.get(task.project)?.columns.find((column) => (ids?.get(column.id) ?? column.id) === columnId);
  if (!target) {
    const column = joined.board.columns.find((entry) => entry.id === columnId);
    const project = boardProjectLabel(task.project);
    return { refusal: column ? t("{project} has no {column} column", { project, column: boardName(column.name) }) : t("{project} has no such column", { project }) };
  }
  const held = checklistHold(task.checklistProgress, task.labels.columnKind, target.kind);
  return { target, ...(held ? { refusal: t("Cannot move to {column}: {reason}", { column: boardName(target.name), reason: t(held) }) } : {}) };
}

/** A card dropped on another column, shown there until the server's list has it. */
export interface PendingMove {
  column: string;
  target: TaskColumn;
  /** The task's version with this move, once the server gives it: a list that has it is the server's word. */
  version?: number;
  at: string;
}

/** The board with the cards dropped on another column there already, its counts of closed tasks too. */
export function withMoves(joined: JoinedBoard, moves: ReadonlyMap<string, PendingMove>): JoinedBoard {
  if (moves.size === 0) return joined;
  const doneTotals = { ...joined.doneTotals };
  const tasks = joined.tasks.map((task) => {
    const move = moves.get(task.id);
    if (!move || (move.version !== undefined && task.version >= move.version)) return task;
    if (task.labels.columnKind === "done") doneTotals[task.column] = Math.max(0, (doneTotals[task.column] ?? 0) - 1);
    if (move.target.kind === "done") doneTotals[move.column] = (doneTotals[move.column] ?? 0) + 1;
    const { columnNote: _note, cards, ...rest } = task;
    return { ...rest, ...(cards && move.target.kind === "blocked" ? { cards } : {}), column: move.column, columnAt: move.at, updatedAt: move.at, labels: { ...task.labels, column: move.target.name, columnKind: move.target.kind } };
  });
  return { ...joined, tasks, doneTotals };
}
