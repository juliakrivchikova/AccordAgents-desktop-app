import { useContext } from "react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Spinner } from "@/components/ui/spinner";
import { t, useLocale } from "@/renderer/lib/i18n";
import { sessionsCompactDuration } from "../../../shared/mainSessionView";
import type { ChatBackgroundTask } from "../../../shared/types";
import { backgroundTasksStatusLabel, ChatBackgroundTasksContext } from "./chat-roster-status";
import { ChatEnvironmentPendingContext, ChatEnvironmentPendingKey } from "./chat-environment-pending";
import { useStreamingElapsedSeconds } from "./chat-worked-row";

interface ChatBackgroundTasksLineProps {
  participantId: string;
}

/** A session's background work under its composer in the sessions view (the
 *  main session's under the main composer, a member's in its panel), as
 *  Claude Code shows it under its prompt: only "2 background tasks";
 *  hovering lists each task with how long it runs. The names stay out of the
 *  line itself (the User, 2026-11-26). Nothing while none runs. */
export const ChatBackgroundTasksLine = ({ participantId }: ChatBackgroundTasksLineProps): JSX.Element | null => {
  useLocale();
  const tasks = useContext(ChatBackgroundTasksContext).get(participantId) ?? [];
  const environmentPending = useContext(ChatEnvironmentPendingContext).has(participantId);
  if (tasks.length === 0) {
    return null;
  }
  const label = backgroundTasksStatusLabel(tasks.length);
  return (
    <div className="chat-background-tasks">
      <HoverCard openDelay={500} closeDelay={60}>
        <HoverCardTrigger asChild>
          <span className="chat-background-tasks-line" tabIndex={0} data-testid="chat-background-tasks-line">
            <Spinner size={14} />
            <span>{label}</span>
          </span>
        </HoverCardTrigger>
        <HoverCardContent
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          className="chat-agent-card chat-background-tasks-card"
          data-testid="chat-background-tasks-card"
        >
          <span className="chat-background-tasks-card-title">{t("Background tasks")}</span>
          <ul className="chat-background-tasks-list">
            {tasks.map((task, index) => <ChatBackgroundTaskRow key={`${index}:${task.label}`} task={task} />)}
          </ul>
        </HoverCardContent>
      </HoverCard>
      {environmentPending && (
        <ChatEnvironmentPendingKey participantId={participantId} taskCount={tasks.length} />
      )}
    </div>
  );
};

/** One task in the hover card: its name and how long it runs. */
export const ChatBackgroundTaskRow = ({ task }: { task: ChatBackgroundTask }): JSX.Element => {
  useLocale();
  return (
    <li className="chat-background-tasks-row">
      <span className="chat-background-tasks-name">{task.label}</span>
      <span className="chat-background-tasks-time">
        {task.startedAt ? <RunningFor since={task.startedAt} /> : t("running")}
      </span>
    </li>
  );
};

/** "running 14m", counting up; a machine on an older runtime sends no start,
 *  and its task says only "running". */
const RunningFor = ({ since }: { since: string }): JSX.Element => {
  useLocale();
  const seconds = useStreamingElapsedSeconds(since);
  return <>{t("running {duration}", { duration: t(sessionsCompactDuration(seconds * 1000)) })}</>;
};
