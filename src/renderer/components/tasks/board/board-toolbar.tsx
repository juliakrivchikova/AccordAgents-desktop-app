import { useEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ChatCircleDotsIcon, GearSixIcon, MagnifyingGlassIcon, PlusIcon, XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { TaskBoard, TaskRecord } from "../../../../shared/tasks";
import { AppMultiSelect, IconButton } from "../../primitives";
import { ActiveBoardFilters, BoardFilterMenu, boardFilters } from "./board-filters";
import { offeredFields } from "./board-lanes";
import { BoardSettingsDialog } from "./board-settings";
import type { BoardViewState } from "./board-view";
import { BoardViewMenu } from "./board-view-menu";
import { cardBeside, cardNode, revealCard, type CardStep } from "./card-motion";
import { NewTaskDialog } from "./new-task-dialog";
import { backToUnsavedText } from "./unsaved-text";
import { useBoardShortcuts } from "./use-board-shortcuts";
import type { BoardData } from "./use-board-data";

export interface BoardToolbarProps extends BoardViewState {
  board: BoardData;
  root: RefObject<HTMLElement>;
  onCloseTask: () => void;
}

interface OpenDialog {
  kind: "settings" | "new";
  /** The boards as they were when it opened: a re-read does not change what is being filled in. */
  boards: readonly TaskBoard[];
}

/** The window's title row, from its left edge (the User, 2026-12-24): what is
 *  shown (projects, Filter, View), then Search, what waits for the User, the
 *  board's settings and New task; the filters in force under it. */
export const BoardToolbar = ({ board, root, onCloseTask, view, changeView }: BoardToolbarProps): JSX.Element => {
  useLocale();
  const { joined, lanes, words, setWords, openTaskId } = board;
  const [dialog, setDialog] = useState<OpenDialog>();
  const [filtering, setFiltering] = useState(false);
  const [searching, setSearching] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  /** Words Enter was pressed on before they were answered. */
  const entered = useRef<string>();
  /** The card the arrows go on from when none has the focus. */
  const last = useRef<string>();
  const filters = joined ? boardFilters({
    board: joined.board, filters: board.filters, onFilters: board.setFilters, chats: board.chats, chatOptions: board.chatOptions, onChats: board.setChats,
    assignees: board.assignees
  }) : [];
  const ownBoards = [...joined?.boards.values() ?? []];
  const waiting = lanes.flatMap((lane) => lane.cards).filter((card) => card.status.tone === "wait");
  const nextWaiting = waiting[waiting.findIndex((card) => card.task.id === openTaskId) + 1] ?? waiting[0];

  // Its own only: a save that ends late does not close what was opened after it.
  const closeDialog = (): void => setDialog((now) => now === dialog ? undefined : now);
  // What is on the window once a request is answered, not when it was sent.
  const latest = useRef({ dialog, board });
  latest.current = { dialog, board };
  const showCreated = (task: TaskRecord): void => {
    const now = latest.current;
    now.board.reload();
    // Left meanwhile, or the window opened again on other projects: the task is on its board, not over what is done now.
    if (now.dialog !== dialog || !now.board.joined?.boards.has(task.project)) return;
    // It has no chat yet: under a choice of chats it would not be on the board.
    now.board.setChats([]);
    // Closed first: a dialog keeps the focus in itself, and text not saved gets it back.
    flushSync(closeDialog);
    now.board.openTask(task.id);
  };
  const openDialog = (kind: OpenDialog["kind"]): void => { if (ownBoards.length > 0) setDialog({ kind, boards: ownBoards }); };

  const step = (key: CardStep, from: string | undefined): void => {
    const next = cardBeside(lanes, from, key);
    const card = next === undefined ? undefined : cardNode(root.current, next);
    if (!card) return;
    last.current = next;
    card.focus({ preventScroll: true });
    revealCard(card);
  };
  useEffect(() => {
    if (openTaskId) last.current = openTaskId;
  }, [openTaskId]);
  useEffect(() => {
    if (!board.answered || entered.current === undefined) return;
    const stillThere = entered.current === words && document.activeElement === search.current;
    entered.current = undefined;
    if (stillThere) step("ArrowDown", undefined);
  }, [board.answered, words]);
  const clearSearch = (): void => {
    setWords("");
    setSearching(false);
  };
  useBoardShortcuts(root, {
    onEscape: () => {
      if (!openTaskId) clearSearch();
      else if (!backToUnsavedText(root.current)) onCloseTask();
    },
    onNewTask: () => openDialog("new"),
    onSearch: () => {
      setSearching(true);
      // Open already, with words in it.
      search.current?.focus();
      search.current?.select();
    },
    onFilter: () => { if (joined) setFiltering(true); },
    onStep: (key, from) => step(key, from ?? last.current)
  });
  return (
    <>
      <header className="tasks-board-head" data-titlebar data-board-steps>
        <h1 className="tasks-board-title">{t("Tasks")}</h1>
        {board.projectOptions.length > 0 && (
          <span className="tasks-board-project">
            <AppMultiSelect values={board.chosen} options={board.projectOptions} allLabel={t("All projects")} ariaLabel={t("Project")} clearLabel={t("Show all projects")}
              testId="tasks-board-project" mayOpen={board.mayLeaveTask} onValuesChange={board.chooseProjects} />
          </span>
        )}
        <BoardFilterMenu filters={filters} open={filtering} onOpenChange={setFiltering} onReset={board.resetFilters} />
        <BoardViewMenu view={view} changeView={changeView} fields={offeredFields(ownBoards)} />
        <span className="grow" />
        {searching || words ? (
          <span className="tasks-board-search">
            <Input autoFocus ref={search} className="h-7 pr-7" aria-label={t("Search tasks")} placeholder={t("Search tasks")} value={words}
              onChange={(event) => setWords(event.target.value)} onBlur={() => setSearching(false)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape") clearSearch();
                if (event.key !== "Enter") return;
                // The same press would open the card it goes to.
                event.preventDefault();
                // To the first found, once these words are answered.
                if (board.answered) step("ArrowDown", undefined);
                else entered.current = words;
              }} />
            {/* Pressed without taking the focus first: the empty field would close under it. */}
            <IconButton icon={XIcon} size="xs" label={t("Clear search")} tooltip={t("Clear search")} onPointerDown={(event) => event.preventDefault()} onClick={clearSearch} />
          </span>
        ) : <IconButton icon={MagnifyingGlassIcon} label={t("Search")} tooltip={t("Search (/)")} onClick={() => setSearching(true)} />}
        {nextWaiting && (
          <Button size="sm" variant="ghost" className="text-ui-warning" aria-label={t("{count} waiting for you: open the next one", { count: waiting.length })}
            onClick={() => board.openTask(nextWaiting.task.id)} data-testid="tasks-board-waiting">
            <ChatCircleDotsIcon weight="fill" className="text-ui-warning-dot" aria-hidden="true" />{t("{count} waiting for you", { count: waiting.length })}
          </Button>
        )}
        <IconButton icon={GearSixIcon} label={t("Board settings")} tooltip={t("Board settings")} disabled={!joined} onClick={() => openDialog("settings")}
          data-testid="tasks-board-settings-open" />
        <Button size="sm" className="ml-1" aria-keyshortcuts="N" disabled={!joined} onClick={() => openDialog("new")} data-testid="tasks-board-new">
          <PlusIcon aria-hidden="true" />{t("New task")}
        </Button>
      </header>
      <ActiveBoardFilters key={board.scope} filters={filters} onReset={board.resetFilters} />
      {dialog?.kind === "settings" && <BoardSettingsDialog boards={dialog.boards} onClose={closeDialog} onSaved={board.reload} />}
      {dialog?.kind === "new" && <NewTaskDialog boards={dialog.boards} onClose={closeDialog} onCreated={showCreated} />}
    </>
  );
};
