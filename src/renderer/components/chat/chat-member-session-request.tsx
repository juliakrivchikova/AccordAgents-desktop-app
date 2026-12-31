import { ChatsCircleIcon } from "@phosphor-icons/react";
import { memo } from "react";

import { sessionsRequestTitle } from "../../../shared/mainSessionView";
import type { ChatMessage, ChatParticipantRequestBatch } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";
import { ChatNoticeCard, type ChatNoticeWaiting } from "./chat-notice-card";
import { useSessionsViewNames } from "./chat-sessions-links";

/** What a request message asks of this member, unless the member asked it itself. */
export function memberRequestOf(message: ChatMessage, participantId: string): { prompt: string; batch: ChatParticipantRequestBatch } | undefined {
  const batch = message.metadata?.participantRequest;
  if (!batch || batch.requesterParticipantId === participantId) return undefined;
  const item = batch.items.find((candidate) => candidate.targetParticipantId === participantId);
  return item ? { prompt: item.prompt, batch } : undefined;
}

interface ChatMemberRequestCardProps extends ChatNoticeWaiting {
  message: ChatMessage;
  prompt: string;
  /** The asking member's handle; none for the main session. */
  fromHandle?: string;
}

/** What another member asks of this one, its first task included, drawn as a
 *  message from another chat is (the User, 2026-12-26): who asks, its words whole, and, until the
 *  member takes it, what can be done with it. */
export const ChatMemberRequestCard = memo(function ChatMemberRequestCard({ prompt, fromHandle, ...props }: ChatMemberRequestCardProps): JSX.Element {
  useLocale();
  const names = useSessionsViewNames();
  const title = sessionsRequestTitle(fromHandle ? { title: names?.titleOf(fromHandle) } : undefined, t);
  return <ChatNoticeCard {...props} icon={ChatsCircleIcon} title={title} text={prompt} testId="chat-member-request" />;
});
