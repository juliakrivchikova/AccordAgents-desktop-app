import { type RefObject, useLayoutEffect, useRef } from "react";
import { CheckIcon } from "@phosphor-icons/react";

import { taskDayLabel, taskFieldChipText, taskMembersLabel, taskStatus } from "../../../../shared/taskView";
import type { TaskBoard, TaskColumn, TaskLive, TaskSummary } from "../../../../shared/tasks";

export interface BoardColumnsProps {
  board: TaskBoard;
  tasks: readonly TaskSummary[];
  /** Closed tasks per closed column, all of them. */
  doneTotals: Record<string, number>;
  live: (task: TaskSummary) => TaskLive | undefined;
  /** A task's chat as the chat list names it. */
  chatTitle: (task: TaskSummary) => string | undefined;
  openTaskId?: string;
  onOpenTask: (taskId: string) => void;
  /** More closed tasks of a closed column. */
  onShowMore: () => void;
}

/** The board's columns in the board's order (mockup v5, 03): cards with
 *  the type in an outline, the priority, the fields shown on cards, the
 *  status in words, the chat and the plan's progress; a card waiting for
 *  the User has a yellow edge. A closed column lists its newest few. */
export const BoardColumns = (props: BoardColumnsProps): JSX.Element => {
  const now = Date.now();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const openListed = props.openTaskId !== undefined && props.tasks.some((task) => task.id === props.openTaskId);
  useOpenTaskInSight(scrollerRef, openListed ? props.openTaskId : undefined);
  return (
    <div ref={scrollerRef} className="tasks-board-columns" data-testid="tasks-board-columns">
      {props.board.columns.map((column) => {
        const cards = props.tasks.filter((task) => task.column === column.id);
        const count = column.kind === "done" ? props.doneTotals[column.id] ?? cards.length : cards.length;
        return (
          <section key={column.id} className="tasks-board-column" data-testid="tasks-board-column" data-column-id={column.id}>
            <h2 className="tasks-board-column-head">
              <span>{column.name}</span>
              <span className={`tasks-board-column-count${column.kind === "blocked" && count > 0 ? " is-blocked" : ""}`}>{count}</span>
            </h2>
            <div className="tasks-board-column-body">
              {count === 0 && <p className="tasks-board-column-empty" aria-label="No tasks">—</p>}
              {column.kind === "done"
                ? <DoneRows column={column} tasks={cards} total={count} now={now} openTaskId={props.openTaskId} onOpenTask={props.onOpenTask} onShowMore={props.onShowMore} />
                : cards.map((task) => (
                  <BoardCard key={task.id} task={task} board={props.board} live={props.live(task)} chatTitle={props.chatTitle(task)} now={now}
                    selected={task.id === props.openTaskId} onOpen={() => props.onOpenTask(task.id)} />
                ))}
            </div>
          </section>
        );
      })}
    </div>
  );
};

const BoardCard = (props: {
  task: TaskSummary;
  board: TaskBoard;
  live?: TaskLive;
  chatTitle?: string;
  now: number;
  selected: boolean;
  onOpen: () => void;
}): JSX.Element => {
  const { task } = props;
  const status = taskStatus(task, props.live, props.now, "board");
  const shownFields = props.board.fields.filter((field) => field.onCards && task.fields[field.id] !== undefined);
  return (
    <button
      type="button"
      className={`tasks-board-card${status.tone === "wait" ? " is-waiting" : ""}`}
      aria-pressed={props.selected}
      onClick={props.onOpen}
      data-testid="tasks-board-card"
      data-task-id={task.id}
    >
      <span className="tasks-board-card-title">{task.title}</span>
      {(task.labels.type || task.labels.priority || shownFields.length > 0) && (
        <span className="tasks-board-chips">
          {task.labels.type && <span className="tasks-board-chip is-type">{task.labels.type}</span>}
          {task.labels.priority && <span className={`tasks-board-chip${task.labels.priorityRed ? " is-red" : ""}`}>{task.labels.priority}</span>}
          {shownFields.map((field) => <span key={field.id} className="tasks-board-chip">{taskFieldChipText(field, task.fields[field.id]!)}</span>)}
        </span>
      )}
      {status.label && (
        <span className="tasks-board-card-status">
          <span className={`chat-task-status is-${status.tone}`}>{status.label}</span>
          {status.detail && <span className="chat-task-detail">{status.detail}</span>}
        </span>
      )}
      {(props.chatTitle || task.progress || task.members?.length || task.checklistProgress) && (
        <span className="tasks-board-card-foot">
          <span className="tasks-board-card-chat">{props.chatTitle ?? ""}</span>
          {/* Split among members: how many, their plans are in the task; no comment count on a card (mockup v7, 13; the User, 2026-12-03). */}
          {task.members?.length
            ? <span className="tabular-nums" data-testid="tasks-board-card-members">{taskMembersLabel(task.members.length)}</span>
            : task.progress && <span className="tabular-nums">{task.progress.done}/{task.progress.total}</span>}
          {/* Its checklist after the plan's count (mockup v7, 10). */}
          {task.checklistProgress && (
            <span className="tasks-board-card-checklist" data-testid="tasks-board-card-checklist">
              <CheckIcon size={10} weight="bold" aria-hidden="true" />{task.checklistProgress.done}/{task.checklistProgress.total}
            </span>
          )}
        </span>
      )}
    </button>
  );
};

const DoneRows = (props: {
  column: TaskColumn;
  tasks: readonly TaskSummary[];
  total: number;
  now: number;
  openTaskId?: string;
  onOpenTask: (taskId: string) => void;
  onShowMore: () => void;
}): JSX.Element => {
  const sorted = [...props.tasks].sort((left, right) => right.columnAt.localeCompare(left.columnAt));
  const more = props.total - sorted.length;
  return (
    <>
      {sorted.map((task) => (
        <button key={task.id} type="button" className="tasks-board-done-row" aria-pressed={task.id === props.openTaskId}
          onClick={() => props.onOpenTask(task.id)} data-testid="tasks-board-done-row" data-task-id={task.id}>
          {task.labels.type && <span className="tasks-board-done-type">{task.labels.type}</span>}
          <span className="tasks-board-done-title">{task.title}</span>
          <span className="tasks-board-done-at">{taskDayLabel(task.columnAt, props.now)}</span>
        </button>
      ))}
      {more > 0 && (
        <button type="button" className="tasks-board-more" onClick={props.onShowMore} data-testid="tasks-board-show-more">Show {more} more</button>
      )}
    </>
  );
};

/** Keeps the task open in the drawer in sight on the board (the User,
 *  2026-12-05): the drawer narrows the board, which would otherwise leave a
 *  task of a right-hand column (Done) under it. Once as the task opens (or
 *  its card first shows, the board read after a chat opened it), and again
 *  whenever the board narrows or widens: the drawer opening or dragged, the
 *  window resized. The User's own scrolling is left alone. */
function useOpenTaskInSight(scrollerRef: RefObject<HTMLElement>, taskId: string | undefined): void {
  const taskIdRef = useRef(taskId);
  useLayoutEffect(() => {
    taskIdRef.current = taskId;
    if (taskId !== undefined && scrollerRef.current) revealTask(scrollerRef.current, taskId);
  }, [scrollerRef, taskId]);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || typeof ResizeObserver === "undefined") return undefined;
    // Called after layout and before paint: the board never shows the card hidden.
    const observer = new ResizeObserver(() => {
      if (taskIdRef.current !== undefined) revealTask(scroller, taskIdRef.current);
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [scrollerRef]);
}

function revealTask(scroller: HTMLElement, taskId: string): void {
  const item = [...scroller.querySelectorAll<HTMLElement>("[data-task-id]")].find((element) => element.dataset.taskId === taskId);
  if (item) revealInScroller(scroller, item);
}

/** Scrolls `scroller` the least that shows `item` whole, with the
 *  scroller's own padding around it, as `scrollIntoView` "nearest" would,
 *  but without scrolling anything around the board. An item wider or taller
 *  than the board shows its start. */
export function revealInScroller(scroller: HTMLElement, item: HTMLElement): void {
  const style = getComputedStyle(scroller);
  const view = scroller.getBoundingClientRect();
  const box = item.getBoundingClientRect();
  const viewLeft = view.left + scroller.clientLeft;
  const viewTop = view.top + scroller.clientTop;
  const dx = nearestShift(box.left, box.right, viewLeft, viewLeft + scroller.clientWidth, parseFloat(style.paddingLeft) || 0, parseFloat(style.paddingRight) || 0);
  const dy = nearestShift(box.top, box.bottom, viewTop, viewTop + scroller.clientHeight, parseFloat(style.paddingTop) || 0, parseFloat(style.paddingBottom) || 0);
  if (dx !== 0) scroller.scrollLeft += dx;
  if (dy !== 0) scroller.scrollTop += dy;
}

function nearestShift(start: number, end: number, viewStart: number, viewEnd: number, padStart: number, padEnd: number): number {
  if (start - padStart < viewStart) return start - padStart - viewStart;
  if (end + padEnd > viewEnd) return Math.min(end + padEnd - viewEnd, start - padStart - viewStart);
  return 0;
}
