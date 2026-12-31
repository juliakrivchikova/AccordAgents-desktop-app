import { createContext, useContext, useId } from "react";
import { KeyIcon } from "@phosphor-icons/react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { t, useLocale } from "@/renderer/lib/i18n";

/** Members of the open chat whose background tasks keep their process on the
 *  environment variables it started with (ChatBackgroundTasksEvent). */
export const ChatEnvironmentPendingContext = createContext<ReadonlySet<string>>(new Set());

export const ENVIRONMENT_PENDING_TITLE = "New environment variables are waiting";

export function environmentPendingText(taskCount: number): string {
  return taskCount > 1
    ? t("This member still runs with the variables it started with. When its background tasks finish, it restarts with the new ones and carries on the same conversation.")
    : t("This member still runs with the variables it started with. When its background task finishes, it restarts with the new ones and carries on the same conversation.");
}

interface ChatEnvironmentPendingKeyProps {
  participantId: string;
  taskCount: number;
  /** Inside a button (the members list) the mark takes no focus of its own:
   *  its title and explanation are part of the button's name. */
  focusable?: boolean;
}

/** Settings → Environment's key, in the pending status colour (the User,
 *  2026-11-27), shown while the member's background tasks keep it on the
 *  values it started with; hovering or focusing it explains, and a screen
 *  reader reads the same explanation. It goes away with the last of those
 *  tasks; the member restarts a few seconds later, once it has settled. */
export const ChatEnvironmentPendingKey = ({ participantId, taskCount, focusable = true }: ChatEnvironmentPendingKeyProps): JSX.Element | null => {
  useLocale();
  const explanationId = useId();
  if (!useContext(ChatEnvironmentPendingContext).has(participantId)) {
    return null;
  }
  const title = t(ENVIRONMENT_PENDING_TITLE);
  const explanation = environmentPendingText(taskCount);
  return (
    <HoverCard openDelay={300} closeDelay={60}>
      <HoverCardTrigger asChild>
        <span
          className="chat-environment-pending"
          tabIndex={focusable ? 0 : undefined}
          aria-label={title}
          aria-describedby={focusable ? explanationId : undefined}
          role="img"
          data-testid="chat-environment-pending"
        >
          <KeyIcon size={14} aria-hidden />
        </span>
      </HoverCardTrigger>
      <span id={explanationId} className="sr-only">{explanation}</span>
      <HoverCardContent
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        className="chat-agent-card chat-environment-pending-card"
        data-testid="chat-environment-pending-card"
      >
        <span className="chat-agent-card-title">{title}</span>
        <span className="chat-agent-card-line">{explanation}</span>
      </HoverCardContent>
    </HoverCard>
  );
};
