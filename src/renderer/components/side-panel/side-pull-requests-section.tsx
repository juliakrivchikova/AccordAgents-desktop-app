import { useState } from "react";
import { ArrowSquareOutIcon, ArrowsClockwiseIcon, GithubLogoIcon, GitPullRequestIcon, WarningCircleIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, tc, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import type { ChatPullRequestItem, ListChatPullRequestsResult, PullRequestReviewState, PullRequestSource } from "../../../shared/types";
import { formatArtifactRelativeTimestamp } from "../artifacts/artifact-detail";
import { IconButton } from "../primitives";
import { useSubagentProvidersActions } from "../chat/subagent-providers-context";
import type { SidePanelFoldState } from "../tasks/side-panel-folds";
import { SidePanelHoverCard, type SideStatus } from "./side-panel-hover-card";
import { SIDE_PANEL_PREVIEW_LIMIT, SidePanelSection, SidePanelShowAll } from "./side-panel-section";

export interface SidePullRequestsSectionProps {
  result?: ListChatPullRequestsResult;
  refreshing: boolean;
  onRefresh: () => void;
  fold: SidePanelFoldState;
}

const PR_STATUS: Record<ChatPullRequestItem["state"], { label: AppText; tone: SideStatus["tone"] }> = {
  open: { label: "Open", tone: "success" },
  draft: { label: "Draft", tone: "muted" },
  merged: { label: "Merged", tone: "link" },
  closed: { label: "Closed", tone: "danger" },
  unavailable: { label: "Unavailable", tone: "muted" }
};

const REVIEW_LABEL: Record<Exclude<PullRequestReviewState, "none">, AppText> = {
  approved: "Approved",
  changes_requested: "Changes requested",
  review_required: "Required"
};

const SOURCE_LABEL: Record<PullRequestSource, AppText> = {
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

export function pullRequestSideStatus(item: Pick<ChatPullRequestItem, "state" | "checks">): SideStatus {
  if (item.state === "open" && item.checks === "pending") {
    return { label: t("In progress"), tone: "info" };
  }
  const raw = PR_STATUS[item.state];
  return { label: item.state === "open" ? tc("pr", "Open") : t(raw.label), tone: raw.tone };
}

const PullRequestRow = ({ item, multiRepo }: PullRequestRowProps): JSX.Element => {
  useLocale();
  const status = pullRequestSideStatus(item);
  const checks = item.checksSummary ?? (item.checks !== "none" ? item.checks : undefined);
  const localizedChecks = checks ? tMessage(checks) : undefined;
  const failed = item.checks === "failing";

  return (
    <li>
      <SidePanelHoverCard
        testId="chat-side-pr-card"
        icon={GithubLogoIcon}
        category={`${item.owner}/${item.repo}`}
        number={item.number}
        status={status}
        title={item.title}
        fields={{
          Branch: item.headBranch && item.baseBranch ? `${item.headBranch} → ${item.baseBranch}` : undefined,
          Author: item.author && `@${item.author}`,
          Checks: failed ? <span className="chat-side-status is-danger">{localizedChecks}</span> : localizedChecks,
          Review: item.review && item.review !== "none" ? t(REVIEW_LABEL[item.review]) : undefined,
          Updated: item.updatedAt && formatArtifactRelativeTimestamp(item.updatedAt),
          Source: item.sources.map((source) => t(SOURCE_LABEL[source])).join(", ")
        }}
        summary={item.bodyPreview}
      >
        <button
          type="button"
          className="chat-side-row"
          onClick={() => openUrl(item.url)}
          data-testid="chat-side-pr-row"
          data-pr-key={item.key}
          data-pr-state={item.state}
          aria-description={localizedChecks ? t("Checks: {checks}", { checks: localizedChecks }) : undefined}
        >
          <span className={failed && item.state === "open" ? "chat-side-row-icon chat-side-status is-danger" : "chat-side-row-icon"} aria-hidden>
            {failed && item.state === "open" ? <WarningCircleIcon size={14} /> : <GitPullRequestIcon size={14} />}
          </span>
          {multiRepo && <span className="chat-side-pr-repo">{item.repo}</span>}
          <span className="chat-side-pr-number">{`#${item.number}`}</span>
          <span className="chat-side-row-title">{item.title}</span>
          <span className={`chat-side-status is-${status.tone}`}>{status.label}</span>
        </button>
      </SidePanelHoverCard>
    </li>
  );
};

export const SidePullRequestsSection = ({
  result,
  refreshing,
  onRefresh,
  fold
}: SidePullRequestsSectionProps): JSX.Element | null => {
  useLocale();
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
      title={t("Pull requests")}
      count={items.length}
      fold={fold}
      loading={refreshing}
      testId="chat-side-prs"
      foldTestId="chat-prs-fold"
      action={
        <IconButton
          size="xs"
          icon={ArrowsClockwiseIcon}
          label={t("Refresh pull requests")}
          tooltip={t("Refresh pull requests")}
          data-testid="chat-side-prs-refresh"
          onClick={onRefresh}
        />
      }
    >
      <div className={refreshing && items.length > 0 ? "chat-side-refreshing" : undefined}>
        {needsSetup && (
          <div className="chat-side-setup-row" data-testid="chat-side-prs-setup">
            <span className="chat-side-setup-text">
              {t(authState === "gh_missing" ? "Install GitHub CLI (gh) to load pull requests" : "Connect GitHub to load pull requests")}
            </span>
            {authState === "auth_required" && actions?.openEnvironment && (
              <Button size="xs" variant="ghost" onClick={actions.openEnvironment} data-testid="chat-side-prs-setup-btn">
                {t("Set up")}
              </Button>
            )}
          </div>
        )}
        {hasError && (
          <div className="chat-side-setup-row" data-testid="chat-side-prs-error">
            <span className="chat-side-setup-text">{error ? tMessage(error) : t("Could not load pull requests")}</span>
            <Button size="xs" variant="ghost" onClick={onRefresh} data-testid="chat-side-prs-retry">
              {t("Retry")}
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
                <span>{t("Open on GitHub")}</span>
                <ArrowSquareOutIcon size={12} aria-hidden />
              </button>
            )}
          </div>
        )}
      </div>
    </SidePanelSection>
  );
};
