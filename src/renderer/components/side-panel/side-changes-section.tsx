import { useContext } from "react";
import { HoverCard } from "radix-ui";
import { GitDiffIcon } from "@phosphor-icons/react";

import { fileChangeTotals } from "../../../shared/fileChanges";
import type { ChatMessage, ChatParticipant } from "../../../shared/types";
import { formatChatTime } from "../chat/chat-format";
import { useSessionsViewLabel } from "../chat/chat-sessions-links";
import { FileChangeCounts } from "../files/file-change-parts";
import { fileChangesLabel } from "../files/file-changes-card";
import { FileChangesPanelContext } from "../files/file-panel-context";
import type { SidePanelFoldState } from "../tasks/side-panel-folds";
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
  const byline = [author, when].filter(Boolean).join(", ");
  const hasLineCounts = totals.additions > 0 || totals.deletions > 0;

  return (
    <SidePanelSection
      title="Changes"
      fold={fold}
      testId="chat-side-changes"
      foldTestId="chat-changes-fold"
    >
      <HoverCard.Root openDelay={500} closeDelay={60}>
        <HoverCard.Trigger asChild>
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
            <span className="chat-side-row-title">{label}</span>
            <span className="chat-side-diff-stats">
              <FileChangeCounts additions={totals.additions} deletions={totals.deletions} />
            </span>
          </button>
        </HoverCard.Trigger>
        <HoverCard.Portal>
          <HoverCard.Content side="left" align="start" sideOffset={12} collisionPadding={8} className="chat-agent-card" data-testid="chat-side-changes-card">
            <span className="chat-agent-card-title">{label}</span>
            <span className="chat-agent-card-line">Latest reply with changes</span>
            {byline && <span className="chat-agent-card-line">{byline}</span>}
            {hasLineCounts && (
              <span className="chat-agent-card-line">+{totals.additions} additions, −{totals.deletions} deletions</span>
            )}
          </HoverCard.Content>
        </HoverCard.Portal>
      </HoverCard.Root>
    </SidePanelSection>
  );
};
