import { useContext, useState, type MouseEvent } from "react";
import { TerminalIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import { CLI_PROVIDER_SETUP } from "../../../shared/cliReadiness";
import { sessionsCompactDuration } from "../../../shared/mainSessionView";
import type { ChatBackgroundTask, ChatParticipant } from "../../../shared/types";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { ChatBackgroundTasksContext } from "../chat/chat-roster-status";
import { useStreamingElapsedSeconds } from "../chat/chat-worked-row";
import type { SidePanelFoldState } from "../tasks/side-panel-folds";
import { SidePanelHoverCard } from "./side-panel-hover-card";
import { SIDE_PANEL_PREVIEW_LIMIT, SidePanelSection, SidePanelShowAll } from "./side-panel-section";

export interface SideBackgroundTasksSectionProps {
  participants: readonly ChatParticipant[];
  mainSessionId?: string;
  memberTitle: (participantId: string) => string;
  onOpenMember: (participantId: string) => void;
  onFocusMainMessage?: (messageId: string) => void;
  fold: SidePanelFoldState;
}

interface BackgroundTaskEntry {
  key: string;
  participant: ChatParticipant;
  isMain: boolean;
  ownerLabel: string;
  task: ChatBackgroundTask;
}

const CompactRunningDuration = ({ since }: { since: string }): JSX.Element => {
  useLocale();
  const seconds = useStreamingElapsedSeconds(since);
  return <>{t(sessionsCompactDuration(seconds * 1000))}</>;
};

export const SideBackgroundTasksSection = ({
  participants,
  mainSessionId,
  memberTitle,
  onOpenMember,
  onFocusMainMessage,
  fold
}: SideBackgroundTasksSectionProps): JSX.Element | null => {
  useLocale();
  const tasksByParticipant = useContext(ChatBackgroundTasksContext);
  const [showAll, setShowAll] = useState(false);

  const entries: BackgroundTaskEntry[] = [];
  for (const participant of participants) {
    const list = tasksByParticipant.get(participant.id) ?? [];
    if (list.length === 0) continue;
    const isMain = participant.id === mainSessionId;
    const ownerLabel = isMain ? CLI_PROVIDER_SETUP[participant.kind].label : memberTitle(participant.id);
    for (let index = 0; index < list.length; index += 1) {
      const task = list[index]!;
      entries.push({
        key: `${participant.id}:${index}:${task.label}`,
        participant,
        isMain,
        ownerLabel,
        task
      });
    }
  }

  if (entries.length === 0) {
    return null;
  }

  const startedMs = (iso: string | undefined): number => {
    if (!iso) return Number.POSITIVE_INFINITY;
    const parsed = Date.parse(iso);
    return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
  };
  entries.sort((left, right) =>
    Number(right.isMain) - Number(left.isMain)
    || (startedMs(left.task.startedAt) - startedMs(right.task.startedAt))
    || left.task.label.localeCompare(right.task.label)
    || left.participant.id.localeCompare(right.participant.id)
  );

  const visible = showAll ? entries : entries.slice(0, SIDE_PANEL_PREVIEW_LIMIT);

  return (
    <SidePanelSection
      title={t("Background tasks")}
      count={entries.length}
      fold={fold}
      testId="chat-side-background"
      foldTestId="chat-background-fold"
    >
      <ul className="chat-side-list">
        {visible.map((entry) => {
          const onClick = !entry.isMain
            ? () => onOpenMember(entry.participant.id)
            : entry.task.messageId && onFocusMainMessage
              ? (event: MouseEvent<HTMLButtonElement>) => {
                  event.preventDefault();
                  onFocusMainMessage(entry.task.messageId!);
                }
              : undefined;
          const content = (
            <>
              <span className="chat-side-row-icon" aria-hidden>
                <TerminalIcon size={13} />
              </span>
              <span className="chat-side-row-title">{entry.task.label}</span>
              <span className="chat-side-bg-meta">
                <span className="chat-side-bg-owner" aria-hidden>
                  <ChatProviderMark member={entry.participant} />
                </span>
                <span className="chat-side-status is-info">
                  {entry.task.startedAt ? <CompactRunningDuration since={entry.task.startedAt} /> : t("Running")}
                </span>
              </span>
            </>
          );
          return (
            <li key={entry.key}>
              <SidePanelHoverCard
                testId="chat-side-background-card"
                icon={TerminalIcon}
                category={t("Background tasks")}
                status={{ label: t("In progress"), tone: "info" }}
                title={entry.task.label}
                fields={{
                  Owner: entry.ownerLabel,
                  Elapsed: entry.task.startedAt && <CompactRunningDuration since={entry.task.startedAt} />
                }}
              >
                {onClick ? (
                  <button
                    type="button"
                    className="chat-side-row"
                    onClick={onClick}
                    data-testid="chat-side-background-row"
                    data-participant-id={entry.participant.id}
                  >
                    {content}
                  </button>
                ) : (
                  <div
                    className="chat-side-row is-static"
                    tabIndex={0}
                    data-testid="chat-side-background-row"
                    data-participant-id={entry.participant.id}
                  >
                    {content}
                  </div>
                )}
              </SidePanelHoverCard>
            </li>
          );
        })}
      </ul>
      <SidePanelShowAll
        total={entries.length}
        expanded={showAll}
        onToggle={() => setShowAll((value) => !value)}
        testId="chat-side-background-show-all"
      />
    </SidePanelSection>
  );
};
