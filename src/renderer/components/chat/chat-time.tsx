import type { ReactElement } from "react";

import { usePopupsDeferred } from "@/components/ui/deferred-popups";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatChatFullMoment, formatChatTime } from "./chat-format";

/** A moment shown as a clock only ("09:56"): resting on it shows its full
 *  date and time (the User, 2026-12-29). */
export const ChatTime = ({ at, className }: { at: string; className?: string }): JSX.Element => (
  <ChatTimeHint at={at}><time dateTime={at} className={className}>{formatChatTime(at)}</time></ChatTimeHint>
);

/** The full date and time of `at` as the tooltip of its one child. */
export const ChatTimeHint = ({ at, children }: { at: string; children: ReactElement }): JSX.Element => {
  // In a message row nobody has pointed at yet the tooltip waits, as IconButton's does.
  if (usePopupsDeferred()) {
    return children;
  }
  return (
    <Tooltip>
      {/* The empty title keeps a system title of what the time stands in (a queued message, a card) from showing beside the tooltip. */}
      <TooltipTrigger asChild title="">{children}</TooltipTrigger>
      <TooltipContent><ChatFullMoment at={at} /></TooltipContent>
    </Tooltip>
  );
};

// A component of its own, so the date is formatted only while the tooltip is open.
export const ChatFullMoment = ({ at }: { at: string }): JSX.Element => <>{formatChatFullMoment(at)}</>;
