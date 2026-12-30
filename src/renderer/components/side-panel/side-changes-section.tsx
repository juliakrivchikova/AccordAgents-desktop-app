import { useContext } from "react";
import { GitDiffIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import { fileChangeTotals } from "../../../shared/fileChanges";
import type { ChatMessage, ChatParticipant } from "../../../shared/types";
import { formatChatTime } from "../chat/chat-format";
import { useSessionsViewLabel } from "../chat/chat-sessions-links";
import { FileChangeCounts } from "../files/file-change-parts";
import { fileChangesLabel } from "../files/file-changes-card";
import { FileChangesPanelContext } from "../files/file-panel-context";
import type { SidePanelFoldState } from "../tasks/side-panel-folds";
import { SidePanelHoverCard } from "./side-panel-hover-card";
import { SidePanelSection } from "./side-panel-section";
import { formatReplyAuthor } from "./use-side-latest-changes";

export interface SideChangesSectionProps {
  message?: ChatMessage;
  participants: readonly ChatParticipant[];
  fold: SidePanelFoldState;
}

export const SideChangesSection = ({
  message,
  participants,
  fold
}: SideChangesSectionProps): JSX.Element | null => {
  useLocale();
  const changesContext = useContext(FileChangesPanelContext);
  const viewLabel = useSessionsViewLabel();
  const changes = message?.metadata?.fileChanges;
  if (!message || !changes?.files.length) {
    return null;
  }
  const totals = fileChangeTotals(changes);
  const label = fileChangesLabel(totals.files);
  const author = formatReplyAuthor(message, participants, viewLabel);
  const when = formatChatTime(message.createdAt);
  const diff = totals.additions || totals.deletions
    ? <FileChangeCounts additions={totals.additions} deletions={totals.deletions} />
    : undefined;

  return (
    <SidePanelSection
      title={t("Changes")}
      fold={fold}
      testId="chat-side-changes"
      foldTestId="chat-changes-fold"
    >
      <SidePanelHoverCard
        testId="chat-side-changes-card"
        icon={GitDiffIcon}
        category={t("Changes")}
        status={{ label: t("Latest"), tone: "muted" }}
        title={t(label)}
        fields={{ By: t(author), Time: when, Diff: diff }}
      >
        <button
          type="button"
          className="chat-side-row"
          onClick={() => changesContext.openChangesReview?.({ messageId: message.id })}
          data-testid="chat-side-changes-row"
          data-message-id={message.id}
        >
          <span className="chat-side-row-icon" aria-hidden>
            <GitDiffIcon size={14} />
          </span>
          <span className="chat-side-row-title">{t(label)}</span>
          {diff}
        </button>
      </SidePanelHoverCard>
    </SidePanelSection>
  );
};
