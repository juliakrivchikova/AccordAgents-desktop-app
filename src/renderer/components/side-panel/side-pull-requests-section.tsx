import { useState } from "react";
import { HoverCard } from "radix-ui";
import { ArrowSquareOutIcon, ArrowsClockwiseIcon, GitPullRequestIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import type { ChatPullRequestItem, ListChatPullRequestsResult, PullRequestReviewState, PullRequestSource } from "../../../shared/types";
import { formatArtifactRelativeTimestamp } from "../artifacts/artifact-detail";
import { IconButton } from "../primitives";
import { useSubagentProvidersActions } from "../chat/subagent-providers-context";
import type { SidePanelFoldState } from "../tasks/side-panel-folds";
import { SIDE_PANEL_PREVIEW_LIMIT, SidePanelSection, SidePanelShowAll } from "./side-panel-section";

export interface SidePullRequestsSectionProps {
  result?: ListChatPullRequestsResult;
  refreshing: boolean;
  onRefresh: () => void;
  fold: SidePanelFoldState;
}

const STATE_WORD: Record<Exclude<ChatPullRequestItem["state"], "open">, string> = {
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
  unavailable: "Unavailable"
};

const REVIEW_LABEL: Record<Exclude<PullRequestReviewState, "none">, string> = {
  approved: "Review: approved",
  changes_requested: "Review: changes requested",
  review_required: "Review: required"
};

const SOURCE_LABEL: Record<PullRequestSource, string> = {
  branch: "Current branch",
  chat: "Linked in this chat",
  task: "Linked on a task"
};

const openUrl = (url: string): void => {
  void window.consensus?.openExternal(url)?.catch(() => undefined);
};

interface PullRequestRowProps {
  item: ChatPullRequestItem;
  multiRepo: boolean;
}

const PullRequestRow = ({ item, multiRepo }: PullRequestRowProps): JSX.Element => {
  const stateWord = item.state === "open" ? undefined : STATE_WORD[item.state];
  const branchLine = item.headBranch && item.baseBranch ? `${item.headBranch} into ${item.baseBranch}` : undefined;
  const sourceLine = item.sources.map((source) => SOURCE_LABEL[source]).join(", ");

  return (
    <li>
      <HoverCard.Root openDelay={500} closeDelay={60}>
        <HoverCard.Trigger asChild>
          <button
            type="button"
            className="chat-side-row"
            onClick={() => openUrl(item.url)}
            data-testid="chat-side-pr-row"
            data-pr-key={item.key}
            data-pr-state={item.state}
          >
            <span className={`chat-side-row-icon chat-side-pr-icon is-${item.state}`} aria-hidden>
              <GitPullRequestIcon size={14} />
            </span>
            {multiRepo && <span className="chat-side-pr-repo">{item.repo}</span>}
            <span className="chat-side-pr-number">{`#${item.number}`}</span>
            <span className="chat-side-row-title">{item.title}</span>
            <span className="chat-side-pr-end">
              {stateWord ? (
                <span className="chat-side-pr-state">{stateWord}</span>
              ) : item.checks && item.checks !== "none" ? (
                <span
                  className={`chat-side-status-dot is-${item.checks}`}
                  aria-label={item.checksSummary ? `Checks: ${item.checksSummary}` : `Checks: ${item.checks}`}
                />
              ) : null}
            </span>
          </button>
        </HoverCard.Trigger>
        <HoverCard.Portal>
          <HoverCard.Content side="left" align="start" sideOffset={12} collisionPadding={8} className="chat-agent-card" data-testid="chat-side-pr-card">
            <span className="chat-agent-card-title">{`#${item.number} ${item.title}`}</span>
            <span className="chat-agent-card-line">
              {[ `${item.owner}/${item.repo}`, item.author ? `by ${item.author}` : undefined, item.updatedAt ? formatArtifactRelativeTimestamp(item.updatedAt) : undefined ]
                .filter(Boolean)
                .join(", ")}
            </span>
            {branchLine && <span className="chat-agent-card-line">{branchLine}</span>}
            {item.checksSummary && <span className="chat-agent-card-line">{`Checks: ${item.checksSummary}`}</span>}
            {item.review && item.review !== "none" && <span className="chat-agent-card-line">{REVIEW_LABEL[item.review]}</span>}
            {sourceLine && <span className="chat-agent-card-line">{sourceLine}</span>}
          </HoverCard.Content>
        </HoverCard.Portal>
      </HoverCard.Root>
    </li>
  );
};

export const SidePullRequestsSection = ({
  result,
  refreshing,
  onRefresh,
  fold
}: SidePullRequestsSectionProps): JSX.Element | null => {
  const [showAll, setShowAll] = useState(false);
  const actions = useSubagentProvidersActions();
  if (!result) {
    return null;
  }
  const { items, repoUrl, authState, error, multiRepo } = result;
  const needsSetup = authState === "auth_required" || authState === "gh_missing";
  const hasError = authState === "error";
  if (items.length === 0 && !needsSetup && !hasError) {
    return null;
  }
  const visible = showAll ? items : items.slice(0, SIDE_PANEL_PREVIEW_LIMIT);

  return (
    <SidePanelSection
      title="Pull requests"
      count={items.length}
      fold={fold}
      loading={refreshing}
      testId="chat-side-prs"
      foldTestId="chat-prs-fold"
      action={
        <IconButton
          size="xs"
          icon={ArrowsClockwiseIcon}
          label="Refresh pull requests"
          tooltip="Refresh pull requests"
          data-testid="chat-side-prs-refresh"
          onClick={onRefresh}
        />
      }
    >
      <div className={refreshing && items.length > 0 ? "chat-side-refreshing" : undefined}>
        {needsSetup && (
          <div className="chat-side-setup-row" data-testid="chat-side-prs-setup">
            <span className="chat-side-setup-text">
              {authState === "gh_missing" ? "Install GitHub CLI (gh) to load pull requests" : "Connect GitHub to load pull requests"}
            </span>
            {authState === "auth_required" && actions?.openEnvironment && (
              <Button size="xs" variant="ghost" onClick={actions.openEnvironment} data-testid="chat-side-prs-setup-btn">
                Set up
              </Button>
            )}
          </div>
        )}
        {hasError && (
          <div className="chat-side-setup-row" data-testid="chat-side-prs-error">
            <span className="chat-side-setup-text">{error || "Could not load pull requests"}</span>
            <Button size="xs" variant="ghost" onClick={onRefresh} data-testid="chat-side-prs-retry">
              Retry
            </Button>
          </div>
        )}
        {visible.length > 0 && (
          <ul className="chat-side-list">
            {visible.map((item) => (
              <PullRequestRow key={item.key} item={item} multiRepo={multiRepo} />
            ))}
          </ul>
        )}
        {(items.length > SIDE_PANEL_PREVIEW_LIMIT || repoUrl) && (
          <div className="chat-side-footer-links">
            <SidePanelShowAll
              total={items.length}
              expanded={showAll}
              onToggle={() => setShowAll((value) => !value)}
              testId="chat-side-prs-show-all"
            />
            {repoUrl && (
              <button
                type="button"
                className="chat-side-external-link"
                onClick={() => openUrl(repoUrl)}
                data-testid="chat-side-prs-open-github"
              >
                <span>Open on GitHub</span>
                <ArrowSquareOutIcon size={12} aria-hidden />
              </button>
            )}
          </div>
        )}
      </div>
    </SidePanelSection>
  );
};
