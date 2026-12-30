import { useRef } from "react";
import { createPortal } from "react-dom";
import { ArrowDownIcon } from "@phosphor-icons/react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { DeferredPopups } from "@/components/ui/deferred-popups";
import { useDelayedFlag } from "@/components/ui/delayed";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { TaskColumn, TaskSummary } from "../../../../shared/tasks";
import { BoardCard } from "./board-card";
import { BoardColumnStrip } from "./board-column-strip";
import { boardName, ColumnIcon } from "./board-icons";
import type { BoardLane, BoardMove } from "./board-lanes";
import type { BoardView } from "./board-view";
import { useCardGlide, useOpenTaskInSight } from "./card-motion";
import { useHeldValue } from "./use-board";
import { useCardDrag } from "./use-card-drag";

export interface BoardColumnsProps {
  /** The columns the filters let through, each with its cards in order; View may leave the empty ones off. */
  lanes: readonly BoardLane[];
  view: BoardView;
  openTaskId?: string;
  onOpenTask: (taskId: string) => void;
  /** More closed tasks of a closed column. */
  onShowMore: () => void;
  /** Where a task dropped on a column goes, or why it cannot. */
  moveTo: (task: TaskSummary, columnId: string) => BoardMove;
  onMove: (task: TaskSummary, columnId: string, target: TaskColumn) => void;
  /** Another answer is on its way (other filters or words). */
  reading?: boolean;
  /** Takes the filters and the search off, while they leave nothing to show. */
  onClearFilters?: () => void;
}

/** The board's columns in the board's order, their cards by the order
 *  chosen (the User, 2026-12-24: by priority), a closed column's newest few;
 *  a card is opened with a click and moved by dragging it to a column. */
export const BoardColumns = (props: BoardColumnsProps): JSX.Element => {
  useLocale();
  const { view, openTaskId, moveTo } = props;
  const lanes = view.showEmpty ? props.lanes : props.lanes.filter((lane) => lane.count > 0);
  const scroller = useRef<HTMLDivElement>(null);
  const cards = lanes.flatMap((lane) => lane.cards);
  const open = openTaskId === undefined ? undefined : cards.find((card) => card.task.id === openTaskId);
  // Before the glide, which measures where the cards stand.
  useOpenTaskInSight(scroller, open?.task.id, JSON.stringify([open?.task.column, open?.priorityRank, view.order, view.compact]));
  const land = useCardGlide(scroller);
  const { drag, held, areaProps } = useCardDrag(scroller, (taskId, columnId, from) => {
    const task = cards.find((card) => card.task.id === taskId)?.task;
    land(taskId, from);
    if (!task || !columnId || columnId === task.column) return;
    const { target, refusal } = moveTo(task, columnId);
    if (refusal) toast.error(refusal);
    else if (target) props.onMove(task, columnId, target);
  });
  const dimmed = useDelayedFlag(props.reading === true);
  // Known once the answer to these very filters and words is here; until then, as the last one was.
  const nothing = useHeldValue(props.reading ? undefined
    : cards.length > 0 ? "" : props.onClearFilters ? "No matching tasks" : lanes.length === 0 ? "No tasks yet" : "", "answer");

  const heldCard = drag && cards.find((card) => card.task.id === drag.taskId);
  const move = heldCard && drag.over && drag.over !== heldCard.task.column ? moveTo(heldCard.task, drag.over) : undefined;
  const dropOn = (columnId: string): string | undefined => move && drag?.over === columnId ? (move.refusal ? "refused" : "ready") : undefined;
  return (
    <div className="tasks-board-work" data-compact={view.compact || undefined} data-dragging={drag ? "" : undefined} data-board-steps {...areaProps}>
      <div ref={scroller} className="tasks-board-columns" aria-busy={dimmed || undefined} data-testid="tasks-board-columns">
        {lanes.map(({ column, cards: shown, count }) => (
          <section key={column.id} className="tasks-board-column" aria-label={boardName(column.name)} data-testid="tasks-board-column" data-column-id={column.id} data-drop={dropOn(column.id)}>
            <h2 className="tasks-board-column-head"><ColumnIcon kind={column.kind} /><span>{boardName(column.name)}</span><span className="tasks-board-count">{count}</span></h2>
            {count === 0 && <p className="tasks-board-column-empty">{t("No tasks")}</p>}
            {shown.map((card) => (
              <DeferredPopups key={card.task.id}>
                <BoardCard card={card} show={view.show} aria-pressed={card.task.id === openTaskId} data-held={card.task.id === drag?.taskId || undefined}
                  onClick={() => props.onOpenTask(card.task.id)} />
              </DeferredPopups>
            ))}
            {count > shown.length && (
              <Button variant="ghost" size="sm" className="text-ui-text-2" onClick={props.onShowMore} data-testid="tasks-board-show-more">
                <ArrowDownIcon aria-hidden="true" />{t("Show more ({count})", { count: count - shown.length })}
              </Button>
            )}
          </section>
        ))}
      </div>
      {nothing && (
        <div className="tasks-board-nothing">
          <p>{t(nothing)}</p>
          {props.onClearFilters && <Button size="sm" variant="outline" onClick={props.onClearFilters}>{t("Clear filters")}</Button>}
        </div>
      )}
      <BoardColumnStrip lanes={lanes} targets={drag ? props.lanes : lanes} scroller={scroller} dropOn={dropOn} />
      <p className="tasks-board-drop-hint" role="status" data-drop={move ? (move.refusal ? "refused" : "ready") : undefined}>
        {move && (move.refusal ?? (move.target && t("Move to {column}", { column: boardName(move.target.name) })))}
      </p>
      {heldCard && createPortal(
        <div ref={held} className="tasks-board-held" data-compact={view.compact || undefined} style={{ width: drag.width }} {...{ inert: "" }}>
          <BoardCard card={heldCard} show={view.show} tabIndex={-1} />
        </div>, document.body)}
    </div>
  );
};
