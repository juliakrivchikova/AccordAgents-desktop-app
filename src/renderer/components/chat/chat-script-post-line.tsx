import { useMemo, useState } from "react";
import { CalendarDotsIcon } from "@phosphor-icons/react";

import { Fold } from "@/components/ui/fold";
import { t, useLocale } from "@/renderer/lib/i18n";
import { withoutLeadingMention } from "../../../shared/mainSession";
import { firstTextLine } from "../../../shared/mainSessionView";
import { sessionsMentionText } from "../../../shared/sessionsViewText";
import type { ChatMessage } from "../../../shared/types";
import { MarkdownText } from "../content/markdown-text";
import { ChatCardRow } from "./chat-card-row";
import { useSessionsViewNames } from "./chat-sessions-links";
import { ChatWaitingMessageActions, type ChatWaitingLine } from "./chat-waiting-message";

interface ChatScriptPostLineProps {
  message: Pick<ChatMessage, "id" | "content" | "createdAt" | "participantLabel" | "metadata">;
  /** The main session's handle: the post's leading mention of it is left
   *  out, as in the User's own messages in the sessions view. */
  mainSessionHandle?: string;
  /** It waits for its member: send it now or take it back, as the User's
   *  own waiting message. */
  waiting?: readonly ChatWaitingLine[];
  onStopRun?: (runId: string) => void;
  onSendNow?: (runId: string, waitingRunId?: string) => void;
}

/** A scheduled task's post in the sessions view: the line of the task's own
 *  card (its icon, the start of the text, the task's name and when), opened
 *  in place to its whole text (the User, 2026-12-14: a long post read as the
 *  agent's own words and pushed its running reply off the screen). */
export const ChatScriptPostLine = (props: ChatScriptPostLineProps): JSX.Element => {
  useLocale();
  const { message } = props;
  const [open, setOpen] = useState(false);
  const text = withoutLeadingMention(message.content, props.mainSessionHandle);
  const names = useSessionsViewNames();
  // Its first line by the view's mention rule, as a task's line is.
  const preview = useMemo(() => sessionsMentionText(firstTextLine(text), names), [text, names]);
  const name = message.metadata?.scriptName ?? message.participantLabel ?? t("Scheduled task");
  const onTakeBack = props.onStopRun;
  return (
    <section data-message-id={message.id} className={`chat-used-approval chat-script-post${open ? " is-open" : ""}`}
      aria-label={t("{name}: {preview}", { name, preview })} tabIndex={-1} data-testid="chat-script-post">
      <ChatCardRow icon={CalendarDotsIcon} preview={preview} outcome={`${name} ·`} at={message.createdAt}
        open={open} onToggle={() => setOpen((current) => !current)} />
      <Fold open={open} motion="fade" className="chat-used-card-body"><MarkdownText content={text} /></Fold>
      {onTakeBack && props.waiting?.map((line) => <ChatWaitingMessageActions key={line.runId} {...line} onTakeBack={onTakeBack} onSendNow={props.onSendNow} />)}
    </section>
  );
};
