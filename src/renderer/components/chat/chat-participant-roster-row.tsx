import { useContext, useState } from "react";
import type React from "react";
import { AtIcon, CaretDownIcon, GitForkIcon, ArrowsInSimpleIcon, ArrowCounterClockwiseIcon, TrashIcon } from "@phosphor-icons/react";

import { t, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import { canCompactParticipant, canRestartParticipant, memberProcessRestartable } from "../../../shared/chatParticipantStatus";
import { FORK_TO_NEW_CHAT_DETAIL, FORK_TO_NEW_CHAT_LABEL } from "../../../shared/forkToNewChat";
import type {
  ChatParticipant,
  ChatRoleParticipantDefaults,
  ChatParticipantWatcherPausedReason
} from "../../../shared/types";
import type { MemberRestartInProgress } from "../../../shared/memberRestart";
import { IconButton } from "../primitives";
import { chatParticipantDisplayName } from "../conversation/conversation-display";
import { useChatSessionsLinks } from "./chat-sessions-links";
import { ParticipantRuntimeControls } from "./chat-participant-runtime-controls";
import { chatCliProviderLabel } from "./chat-participant-drafts";
import { backgroundTasksStatusLabel, ChatBackgroundTasksContext, RosterStatusIndicator, type ChatParticipantRosterStatus } from "./chat-roster-status";
import { ChatEnvironmentPendingKey } from "./chat-environment-pending";
import { Spinner } from "@/components/ui/spinner";

export function ChatParticipantRosterRow(props: {
  participant: ChatParticipant;
  removeDisabledReason: AppText | undefined;
  /** Its own turn or compaction runs: its settings wait for it to end. */
  busy: boolean;
  status: ChatParticipantRosterStatus;
  autoWatchDisabledReason?: AppText;
  autoWatchPausedReason?: ChatParticipantWatcherPausedReason;
  roleParticipantDefaults?: ChatRoleParticipantDefaults;
  runLocationLocked: boolean;
  /** Changing where it runs moves it with its session. */
  runLocationMoves?: boolean;
  renderParticipantAvatar: (participant: ChatParticipant) => React.ReactNode;
  participantRoleLabel: (participant: ChatParticipant) => string;
  participantRoleArchived: (participant: ChatParticipant) => boolean;
  onInsertMention: (participant: ChatParticipant) => void;
  onJumpToLastMessage: (participant: ChatParticipant) => void;
  onUpdateParticipantRuntime: (
    participantId: string,
    patch: Pick<ChatParticipant, "model" | "reasoningEffort" | "agentMode" | "permissions" | "remoteExecution" | "cloudRun" | "homeMachineId" | "skipToolchainPreflight" | "autoWatch">
  ) => void;
  onCompactParticipant: (participantId: string) => void;
  /** Resolves once the restart ended (true when it worked). */
  onRestartParticipant: (participantId: string, stopBackgroundTasks: boolean) => Promise<boolean>;
  /** Stops waiting for a restart its machine has not taken. */
  onStopRestart: (runId: string) => void;
  /** Its restart has not ended (also after this row closed and opened again). */
  restartStatus?: MemberRestartInProgress;
  onRemoveParticipant: (participantId: string) => void;
  /** Makes a new chat whose main session is a copy of it (Fork to new chat). */
  onForkToNewChat?: (participantId: string) => void;
  /** Why it cannot be forked to a new chat now. */
  forkToNewChatDisabledReason?: AppText;
  /** Opened at its settings (one member's settings, the sessions view). */
  defaultExpanded?: boolean;
}): JSX.Element {
  useLocale();
  // The sessions view names no handles and no label for the main session: a
  // member by its task's title, the main session by its CLI ("Claude Code").
  const sessionsLinks = useChatSessionsLinks();
  const displayName = (sessionsLinks
    ? props.participant.id === sessionsLinks.mainSessionId
      ? chatCliProviderLabel(props.participant.kind)
      : sessionsLinks.byHandle.get(props.participant.handle.toLowerCase())?.title
    : undefined) || chatParticipantDisplayName(props.participant);
  const roleLabel = props.participantRoleLabel(props.participant);
  const roleArchived = props.participantRoleArchived(props.participant);
  const [expanded, setExpanded] = useState(props.defaultExpanded === true);
  const compactDisabled = !canCompactParticipant(props.status);
  const backgroundTasks = useContext(ChatBackgroundTasksContext).get(props.participant.id) ?? [];
  const [confirmingRestart, setConfirmingRestart] = useState(false);
  const [restartPending, setRestartPending] = useState(false);
  // Also while the app waits for the member's machine, after this row closed.
  const restarting = restartPending || props.restartStatus !== undefined;
  // While its machine has not taken the restart, the spinning button stops it.
  const restartWait = props.restartStatus?.waiting ? props.restartStatus : undefined;
  const restartable = memberProcessRestartable(props.participant);
  const restartDisabled = restartWait ? false : restarting || !canRestartParticipant(props.status);
  async function restart(stopBackgroundTasks: boolean): Promise<void> {
    setConfirmingRestart(false);
    setRestartPending(true);
    try {
      await props.onRestartParticipant(props.participant.id, stopBackgroundTasks);
    } finally {
      setRestartPending(false);
    }
  }
  function onRestartButton(): void {
    if (restartWait) {
      props.onStopRestart(restartWait.runId);
      return;
    }
    // Background work ends with the process: asked first, never silently.
    if (backgroundTasks.length > 0) {
      setConfirmingRestart(true);
      return;
    }
    void restart(false);
  }
  return (
    <div className={`chat-participant-row ${expanded ? "is-expanded" : "is-collapsed"}`}>
      <span className="chat-participant-avatar-slot" aria-hidden>
        {props.renderParticipantAvatar(props.participant)}
      </span>
      <div className="chat-participant-row-body">
        <div className="chat-participant-row-head">
          <button
            type="button"
            onClick={() => props.onJumpToLastMessage(props.participant)}
            className="chat-participant-identity"
          >
            <span className="chat-participant-name-line">
              <strong className="chat-participant-name">{displayName}</strong>
              <span className="chat-participant-meta-sep" aria-hidden />
              <span className="chat-participant-provider">{chatCliProviderLabel(props.participant.kind, props.participant.hostId ? props.participant.hostLabel : undefined)}</span>
              <span className="chat-participant-status-slot">
                <RosterStatusIndicator
                  status={props.status}
                  runningRemotely={props.participant.remoteExecution === "remote"}
                  participantId={props.participant.id}
                />
                <ChatEnvironmentPendingKey participantId={props.participant.id} taskCount={backgroundTasks.length} focusable={false} />
              </span>
            </span>
            <span className="chat-participant-role-line">
              <span className="chat-participant-role-label">{roleLabel}</span>
              {roleArchived && <span className="chat-participant-role-archived">{t("Archived role")}</span>}
            </span>
          </button>
          <div className="chat-participant-row-actions">
            <IconButton
              size="xs"
              icon={CaretDownIcon}
              iconClassName={expanded ? undefined : "-rotate-90"}
              label={expanded ? t("Collapse {name} settings", { name: displayName }) : t("Expand {name} settings", { name: displayName })}
              tooltip={t(expanded ? "Collapse" : "Expand")}
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            />
            <IconButton
              size="xs"
              icon={ArrowsInSimpleIcon}
              label={t("Compact {name} context", { name: displayName })}
              tooltip={t(compactDisabled ? "This member is busy." : "Compact this member's underlying session to free context.")}
              disabled={compactDisabled}
              onClick={() => props.onCompactParticipant(props.participant.id)}
            />
            {restartable && (
              <IconButton
                size="xs"
                icon={restarting ? Spinner : ArrowCounterClockwiseIcon}
                label={restartWait ? t("Stop restarting {name}", { name: displayName }) : t("Restart {name}", { name: displayName })}
                tooltip={t(restartWait
                  ? "Stop waiting for the machine to restart this member."
                  : restarting
                    ? "Restarting…"
                    : restartDisabled
                      ? "This member is busy."
                      : "Restart this member's process so its next reply picks up changed connectors and settings.")}
                disabled={restartDisabled}
                aria-expanded={confirmingRestart || undefined}
                onClick={onRestartButton}
              />
            )}
            {props.onForkToNewChat && (
              <IconButton
                size="xs"
                icon={GitForkIcon}
                label={t("{label}: {name}", { label: t(FORK_TO_NEW_CHAT_LABEL), name: displayName })}
                tooltip={t("{label}. {detail}", {
                  label: t(FORK_TO_NEW_CHAT_LABEL),
                  detail: props.forkToNewChatDisabledReason ? t(props.forkToNewChatDisabledReason) : t("{detail}.", { detail: t(FORK_TO_NEW_CHAT_DETAIL) })
                })}
                disabled={Boolean(props.forkToNewChatDisabledReason)}
                data-testid="chat-participant-fork"
                onClick={() => props.onForkToNewChat?.(props.participant.id)}
              />
            )}
            <IconButton
              size="xs"
              icon={AtIcon}
              label={t("Mention {name}", { name: displayName })}
              tooltip={t("Add this member mention to your message.")}
              onClick={() => props.onInsertMention(props.participant)}
            />
            <IconButton
              size="xs"
              tone="danger"
              icon={TrashIcon}
              label={t("Remove {name} from chat", { name: displayName })}
              tooltip={t(props.removeDisabledReason ?? "Remove from chat")}
              disabled={Boolean(props.removeDisabledReason)}
              onClick={() => props.onRemoveParticipant(props.participant.id)}
            />
          </div>
        </div>
        {restartWait && (
          <div className="chat-participant-restart-note" role="status">{tMessage(restartWait.message)}</div>
        )}
        {/* Work that ended while asking needs no question any more. */}
        {confirmingRestart && backgroundTasks.length > 0 && (
          <div className="chat-participant-restart-confirm" role="group" aria-label={t("Restart {name}", { name: displayName })}>
            <span className="chat-participant-restart-confirm-text">
              {backgroundTasks.length === 1
                ? t("Restarting stops {name}'s background task.", { name: displayName })
                : t("Restarting stops {name}'s {tasks}.", { name: displayName, tasks: backgroundTasksStatusLabel(backgroundTasks.length) })}
            </span>
            <button type="button" className="chat-participant-restart-confirm-cancel" onClick={() => setConfirmingRestart(false)}>
              {t("Cancel")}
            </button>
            <button type="button" className="chat-participant-restart-confirm-ok" onClick={() => void restart(true)}>
              {t("Stop and restart")}
            </button>
          </div>
        )}
        {expanded && (
          <ParticipantRuntimeControls
            participant={props.participant}
            disabled={props.busy}
            autoWatchDisabledReason={props.autoWatchDisabledReason}
            autoWatchPausedReason={props.autoWatchPausedReason}
            roleParticipantDefaults={props.roleParticipantDefaults}
            runLocationLocked={props.runLocationLocked}
            runLocationMoves={props.runLocationMoves}
            onUpdate={props.onUpdateParticipantRuntime}
          />
        )}
      </div>
    </div>
  );
}
