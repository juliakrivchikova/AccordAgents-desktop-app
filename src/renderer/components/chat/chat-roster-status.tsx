import { createContext, useContext } from "react";
import { t, useLocale, type AppText } from "@/renderer/lib/i18n";
import type { ChatParticipantRosterStatus } from "../../../shared/chatParticipantStatus";
import type { ChatBackgroundTask } from "../../../shared/types";

export type { ChatParticipantRosterStatus };

const ROSTER_STATUS_LABELS: Record<ChatParticipantRosterStatus, AppText> = {
  idle: "Idle",
  running: "Running",
  pending: "Pending",
  compacting: "Compacting",
  background: "Background task",
  stopped: "Stopped",
  error: "Error"
};

// Shared borderless dot + label status indicator, reused by the roster name line and
// the message meta row. Intentionally NOT a pill (no background/border) so it reads as
// inline status text rather than a badge.
/** Each member's running background tasks in the open chat. */
export const ChatBackgroundTasksContext = createContext<ReadonlyMap<string, readonly ChatBackgroundTask[]>>(new Map());

/** Members whose turn is over while their task waits on requests they made,
 *  by member: whom they wait for in words ("Waiting for @y", "Stopping…"),
 *  said wherever the member's state is (the User, 2026-11-28). */
export const ChatMemberWaitLabelsContext = createContext<ReadonlyMap<string, AppText>>(new Map());

export function backgroundTasksStatusLabel(count: number): string {
  return count <= 1 ? t("1 background task") : t("{count} background tasks", { count });
}

export function RosterStatusIndicator({
  status,
  runningRemotely = false,
  participantId,
  statusLabel
}: {
  status: ChatParticipantRosterStatus;
  runningRemotely?: boolean;
  participantId?: string;
  /** The state in words to show, when its name says too little (whom it waits for). */
  statusLabel?: string;
}): JSX.Element {
  useLocale();
  const backgroundTasks = useContext(ChatBackgroundTasksContext).get(participantId ?? "") ?? [];
  // Idle by its runs, waiting by its task: the wait is what it does.
  const waits = useContext(ChatMemberWaitLabelsContext);
  const wait = status === "idle" && !statusLabel ? waits.get(participantId ?? "") : undefined;
  if (wait) status = "pending";
  const label = statusLabel ? statusLabel : wait ? t(wait) : status === "running" && runningRemotely
    ? t("Running remotely")
    : status === "background"
      ? backgroundTasksStatusLabel(backgroundTasks.length)
      : t(ROSTER_STATUS_LABELS[status]);
  const title = status === "background" && backgroundTasks.length > 0
    ? t("Running in the background:\n{tasks}", { tasks: backgroundTasks.map((task) => task.label).join("\n") })
    : t("Status: {label}", { label });
  return (
    <span className={`chat-rt-status is-${status}`} title={title}>
      <span className="chat-rt-status-dot" />
      {label}
    </span>
  );
}
