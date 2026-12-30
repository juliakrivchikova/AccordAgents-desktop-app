import type { ReactNode } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";

import { Fold } from "@/components/ui/fold";
import { LoadingBar } from "@/components/ui/loading-bar";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { SidePanelFoldState } from "../tasks/side-panel-folds";

export const SIDE_PANEL_PREVIEW_LIMIT = 4;

export interface SidePanelSectionProps {
  title: string;
  count?: number;
  fold?: SidePanelFoldState;
  /** Quiet semantic status rendered to the right of the fold toggle. */
  status?: ReactNode;
  /** Optional xs IconButton action pinned to the far right of the header. */
  action?: ReactNode;
  /** Shows a delayed top LoadingBar while refreshing existing content. */
  loading?: boolean;
  /** Disable folding when a section collapses to a static header (e.g. empty Artifacts). */
  staticHeader?: boolean;
  testId?: string;
  foldTestId?: string;
  className?: string;
  children?: ReactNode;
}

export const SidePanelSection = ({
  title,
  count,
  fold,
  status,
  action,
  loading,
  staticHeader,
  testId,
  foldTestId,
  className,
  children
}: SidePanelSectionProps): JSX.Element => {
  useLocale();
  const open = staticHeader ? false : (fold?.open ?? true);
  const localizedTitle = t(title);
  return (
    <div className={className ? `chat-side-section ${className}` : "chat-side-section"} data-testid={testId}>
      {loading && <LoadingBar label={t("Loading {section}", { section: localizedTitle.toLowerCase() })} />}
      <div className="chat-side-section-head">
        {fold && !staticHeader ? (
          <button
            type="button"
            className="chat-side-fold"
            aria-expanded={open}
            onClick={fold.toggle}
            data-testid={foldTestId}
          >
            <CaretRightIcon className="chat-side-fold-caret" size={12} aria-hidden />
            <span className="chat-side-fold-title">{localizedTitle}</span>
            {count !== undefined && count > 0 && <span className="chat-side-fold-count">{count}</span>}
          </button>
        ) : (
          <div className="chat-side-fold is-static" data-testid={foldTestId}>
            <CaretRightIcon className="chat-side-fold-caret" size={12} aria-hidden />
            <span className="chat-side-fold-title">{localizedTitle}</span>
            {count !== undefined && count > 0 && <span className="chat-side-fold-count">{count}</span>}
          </div>
        )}
        {status && <div className="chat-side-section-status">{status}</div>}
        {action && <div className="chat-side-section-action">{action}</div>}
      </div>
      {/* The first rows to arrive open the section at once: only a toggle moves it. */}
      <Fold key={staticHeader ? "static" : "folds"} open={open} className="chat-side-fold-body">{children}</Fold>
    </div>
  );
};

export interface SidePanelSubfoldProps {
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  testId?: string;
  toggleTestId?: string;
  children: ReactNode;
}

export const SidePanelSubfold = ({
  title,
  count,
  open,
  onToggle,
  testId,
  toggleTestId,
  children
}: SidePanelSubfoldProps): JSX.Element | null => {
  useLocale();
  if (count <= 0) {
    return null;
  }
  return (
    <div className="chat-side-subfold" data-testid={testId}>
      <button
        type="button"
        className="chat-side-fold chat-side-subfold-toggle"
        aria-expanded={open}
        onClick={onToggle}
        data-testid={toggleTestId}
      >
        <CaretRightIcon className="chat-side-fold-caret" size={12} aria-hidden />
        <span className="chat-side-fold-title">{t(title)}</span>
        <span className="chat-side-fold-count">{count}</span>
      </button>
      <Fold open={open} className="chat-side-fold-body">{children}</Fold>
    </div>
  );
};

export interface SidePanelShowAllProps {
  total: number;
  expanded: boolean;
  onToggle: () => void;
  testId?: string;
}

export const SidePanelShowAll = ({
  total,
  expanded,
  onToggle,
  testId
}: SidePanelShowAllProps): JSX.Element | null => {
  useLocale();
  if (total <= SIDE_PANEL_PREVIEW_LIMIT) {
    return null;
  }
  return (
    <button
      type="button"
      className="chat-side-show-all"
      onClick={onToggle}
      data-testid={testId}
    >
      {expanded ? t("Show less") : t("Show all ({total})", { total })}
    </button>
  );
};
