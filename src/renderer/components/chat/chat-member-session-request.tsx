import { ChatsCircleIcon } from "@phosphor-icons/react";
import { memo, useMemo, useState } from "react";

import { Fold, FoldCaret } from "@/components/ui/fold";
import { firstTextLine, sessionsRequestTitle } from "../../../shared/mainSessionView";
import { sessionsMentionText } from "../../../shared/sessionsViewText";
import type { ChatMessage, ChatParticipantRequestBatch } from "../../../shared/types";
import { MarkdownText } from "../content/markdown-text";
import { ChatNoticeCard, type ChatNoticeWaiting } from "./chat-notice-card";
import { useSessionsViewNames } from "./chat-sessions-links";

/** What a request message asks of this member, unless the member asked it itself. */
export function memberRequestOf(message: ChatMessage, participantId: string): { prompt: string; batch: ChatParticipantRequestBatch } | undefined {
  const batch = message.metadata?.participantRequest;
  if (!batch || batch.requesterParticipantId === participantId) return undefined;
  const item = batch.items.find((candidate) => candidate.targetParticipantId === participantId);
  return item ? { prompt: item.prompt, batch } : undefined;
}

/** The task the member was given, folded to one line; opens to the whole. */
export const ChatMemberTaskFold = memo(function ChatMemberTaskFold(props: { message: ChatMessage; prompt: string; fromMain: boolean }): JSX.Element {
  const [open, setOpen] = useState(false);
  // The main session is named by nothing in the sessions view: its task is
  // the task.
  const label = props.fromMain ? "Task" : "Task from another session";
  // The task is the main session's words: read by the view's mention rule.
  const names = useSessionsViewNames();
  const preview = useMemo(() => sessionsMentionText(firstTextLine(props.prompt), names), [props.prompt, names]);
  return (
    <div className={`chat-member-task ${open ? "is-open" : ""}`} data-message-id={props.message.id} data-testid="chat-member-task">
      <button type="button" className="chat-member-task-toggle" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        <FoldCaret />
        <span className="chat-member-task-label">{label}</span>
        {!open && <span className="chat-member-task-preview">{preview}</span>}
      </button>
      <Fold open={open} motion="fade" className="chat-member-task-body">
        <MarkdownText content={props.prompt} />
      </Fold>
    </div>
  );
});

interface ChatMemberRequestCardProps extends ChatNoticeWaiting {
  message: ChatMessage;
  prompt: string;
  /** The asking member's handle; none for the main session. */
  fromHandle?: string;
}

/** What another member asks of this one, drawn as a message from another chat
 *  is (the User, 2026-12-26): who asks, its words whole, and, until the
 *  member takes it, what can be done with it. */
export const ChatMemberRequestCard = memo(function ChatMemberRequestCard({ prompt, fromHandle, ...props }: ChatMemberRequestCardProps): JSX.Element {
  const names = useSessionsViewNames();
  const title = sessionsRequestTitle(fromHandle ? { title: names?.titleOf(fromHandle) } : undefined);
  return <ChatNoticeCard {...props} icon={ChatsCircleIcon} title={title} text={prompt} testId="chat-member-request" />;
});
