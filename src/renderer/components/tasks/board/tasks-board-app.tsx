import { useCallback, useRef, type CSSProperties, type ReactNode } from "react";

import { Delayed } from "@/components/ui/delayed";
import { LoadingBar } from "@/components/ui/loading-bar";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { DEFAULT_FONT_SIZE } from "../../../../shared/appearance";
import { isMacPlatform } from "../../../lib/platform";
import { useSidePanelMotion } from "../../../lib/use-panel-motion";
import { SidePanelResizer, useSidePanelWidth } from "../../primitives";
import { useWindowFullScreen } from "../../shell/use-window-full-screen";
import { useAppearanceFontSize } from "../../theme-provider";
import { BoardColumns } from "./board-columns";
import { boardMove } from "./board-lanes";
import { BoardPanel } from "./board-panel";
import { BoardToolbar } from "./board-toolbar";
import { useBoardView } from "./board-view";
import { cardNode, revealCard } from "./card-motion";
import { backToUnsavedText } from "./unsaved-text";
import { useBoardData } from "./use-board-data";

const PANEL_WIDTH = 440;
/** Its four tabs stand in one line, with larger text (Settings, Appearance) too. */
const panelMinWidth = (fontSize: number): number => 360 + 18 * Math.max(0, fontSize - DEFAULT_FONT_SIZE);
const PANEL_WIDTH_KEY = "accordagents.tasks.boardPanelWidth.v1";

interface BoardStageProps {
  /** What is on the board: another choice of projects shows its panel at once, without sliding. */
  scope: string | undefined;
  panel: ReactNode;
  children: ReactNode;
}

/** The columns and, beside them, the task open: the app's right side panel,
 *  resized as the chat's, its width remembered (the User, 2026-12-24). It
 *  holds the width itself, so dragging the edge draws no card again. */
const BoardStage = ({ scope, panel, children }: BoardStageProps): JSX.Element => {
  useLocale();
  const main = useRef<HTMLElement>(null);
  const view = useCallback(() => main.current, []);
  const shown = panel !== null;
  const size = useSidePanelWidth(view, shown, PANEL_WIDTH, PANEL_WIDTH_KEY, panelMinWidth(useAppearanceFontSize()));
  const sliding = useSidePanelMotion({ view: main, scope, content: panel });
  return (
    <main ref={main} className={`tasks-board-main${size.isResizing ? " resizing-thread" : ""}`} data-side-panel-motion={sliding.motion}
      style={{ "--tasks-board-drawer-width": `${size.width}px` } as CSSProperties}>
      {children}
      {shown && <SidePanelResizer onStartResize={size.startResize} controls={{ label: t("Resize task panel"), resize: size }} />}
      {sliding.content}
    </main>
  );
};

/** The task board's window (the User, 2026-12-24): the columns of the
 *  projects chosen, a task opened beside them, the board's settings and New
 *  task. */
export const TasksBoardApp = (): JSX.Element => {
  useLocale();
  const root = useRef<HTMLDivElement>(null);
  const fullScreen = useWindowFullScreen();
  const { view, changeView } = useBoardView();
  const board = useBoardData(view, () => !backToUnsavedText(root.current));
  const { joined, openTaskId } = board;
  // Back to its card, where the arrow keys go on from.
  const closeTask = (): HTMLElement | undefined => {
    const card = openTaskId ? cardNode(root.current, openTaskId) : undefined;
    card?.focus({ preventScroll: true });
    board.closeTask();
    return card;
  };
  // A key goes on from the card, so it has to be seen; a mouse left the board as the User scrolled it.
  const escapeTask = (): void => {
    const card = closeTask();
    if (card) revealCard(card);
  };
  return (
    <div ref={root} className="app-shell-root tasks-board-root" data-platform={isMacPlatform() && !fullScreen ? "mac" : undefined} data-testid="tasks-board">
      <BoardToolbar board={board} root={root} onCloseTask={escapeTask} view={view} changeView={changeView} />
      {board.error && <p className="tasks-board-notice" role="alert">{tMessage(board.error)}</p>}
      <BoardStage scope={joined ? board.scope : undefined}
        panel={joined && openTaskId ? <BoardPanel taskId={openTaskId} board={board} onClose={closeTask} /> : null}>
        {(board.loading || board.reading) && <LoadingBar label={t("Loading tasks")} />}
        {joined ? (
          <BoardColumns lanes={board.lanes} view={view} openTaskId={openTaskId} onOpenTask={board.openTask} onShowMore={board.showMore}
            moveTo={(task, columnId) => boardMove(joined, task, columnId)} onMove={(task, columnId, target) => void board.move(task, columnId, target)}
            reading={board.reading} onClearFilters={board.clearAll} />
        ) : board.noProjects && <Delayed><p className="tasks-board-empty">{t("No projects yet. Tasks appear here once a chat gives one.")}</p></Delayed>}
      </BoardStage>
    </div>
  );
};
