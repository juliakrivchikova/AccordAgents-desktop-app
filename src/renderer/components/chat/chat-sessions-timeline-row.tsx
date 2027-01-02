import { useCallback, type ComponentProps } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import { isWaitingChoice } from "../../../shared/chatActiveRuns";
import { isMainSessionTaskMessage } from "../../../shared/mainSession";
import { turnWorkedMs, type SessionsReplyEntry } from "../../../shared/mainSessionView";
import type { SessionsTaskEntry } from "../../../shared/sessionsTaskEntries";
import type { ChatMessage, ChatParticipant } from "../../../shared/types";
import { FileChangesCard } from "../files/file-changes-card";
import { ChatChoiceCard } from "./chat-choice-card";
import { ChatDelegationRows } from "./chat-delegation-fold";
import { ChatProviderMark } from "./chat-member-mark";
import { ChatMessageItem } from "./chat-message-item";
import { chatMessageCards } from "./chat-server-card";
import { formatWorkedDuration } from "../../../shared/timeWords";
import type { ChatSessionsView } from "./use-chat-sessions-view";

type ChatMessageItemProps = ComponentProps<typeof ChatMessageItem>;

export interface ChatSessionsTimelineContext {
  sessions: ChatSessionsView;
  onOpenMember: (participantId: string, focusMessageId?: string) => void;
  onOpenTask: (entry: SessionsTaskEntry) => void;
}

const NO_WORK: readonly SessionsTaskEntry[] = [];

/** One message row of the sessions view's main timeline: the message without
 *  avatar, author or thread controls (the main session's reply with the tasks
 *  of its turn in its "Worked for …" fold; its answer to a member's request
 *  as a "Replied" row in place of its text), a member's card, waiting or
 *  answered, or a task whose reply is not loaded, on its own. */
export function ChatSessionsTimelineRow(props: {
  itemProps: ChatMessageItemProps;
  context: ChatSessionsTimelineContext;
}): JSX.Element {
  useLocale();
  const { itemProps, context } = props;
  const { message } = itemProps;
  const { sessions } = context;
  const { onOpenMember } = context;
  // A "Replied" row opens the member's session at the answer.
  const openReply = useCallback((entry: SessionsReplyEntry) => onOpenMember(entry.participantId, entry.messageId), [onOpenMember]);
  if (message.metadata?.participantRequest && isMainSessionTaskMessage(message, sessions.index)) {
    return (
      <div className="chat-sessions-task" data-message-id={message.id} data-testid="chat-sessions-task">
        <ChatDelegationRows bare entries={sessions.taskEntriesByMessageId.get(message.id) ?? NO_WORK} participants={itemProps.participants} onOpenTask={context.onOpenTask} />
      </div>
    );
  }
  const title = message.participantId ? sessions.memberTitle(message.participantId) : t("A session");
  if (sessions.changesMessageIds.has(message.id)) {
    return (
      <ChatSessionsChangesRow
        message={message}
        title={title}
        participant={itemProps.participants?.find((participant) => participant.id === message.participantId)}
        onOpenMember={context.onOpenMember}
      />
    );
  }
  if (sessions.cardMessageIds.has(message.id) && !message.metadata?.pendingChoice) {
    // A mention approval: the member's message with its card, named.
    return <ChatMessageItem {...itemProps} presentation="sessions" authorLabel={title} onOpenThread={undefined} />;
  }
  if (sessions.cardMessageIds.has(message.id)) {
    return (
      <ChatSessionsChoiceRow
        message={message}
        conversationId={itemProps.conversationId}
        title={title}
        participant={itemProps.participants?.find((participant) => participant.id === message.participantId)}
        submittingChoiceIds={itemProps.submittingChoiceIds}
        onRespondToChoice={itemProps.onRespondToChoice}
        onOpenMember={context.onOpenMember}
      />
    );
  }
  return (
    <ChatMessageItem
      {...itemProps}
      presentation="sessions"
      onOpenThread={undefined}
      waiting={sessions.waiting.get(message.id)}
      sessionsWork={sessions.workByReplyId.get(message.id)}
      sessionsReplied={sessions.repliedByMessageId.get(message.id)}
      onOpenTask={context.onOpenTask}
      onOpenReply={openReply}
    />
  );
}

/** A member's choice card on the main timeline, waiting (in the dock) or
 *  answered: who asks (its task's title; opens its session) and the card;
 *  answered, the files its turn changed under it, as that turn's row has
 *  them (ChatSessionsChangesRow). */
export function ChatSessionsChoiceRow(props: {
  message: ChatMessage;
  conversationId: string;
  title: string;
  participant?: ChatParticipant;
  submittingChoiceIds?: ReadonlySet<string>;
  onRespondToChoice: ChatMessageItemProps["onRespondToChoice"];
  onOpenMember: (participantId: string, focusMessageId?: string) => void;
}): JSX.Element | null {
  useLocale();
  const { message, participant } = props;
  const { choice, choiceAnswered } = chatMessageCards(message);
  if (!choice) {
    return null;
  }
  const waiting = isWaitingChoice(message);
  const changes = message.metadata?.fileChanges;
  return (
    <div className="chat-sessions-choice" data-message-id={message.id} data-participant-id={message.participantId} data-testid="chat-sessions-member-choice">
      <button
        type="button"
        className="chat-sessions-choice-from"
        onClick={() => message.participantId && props.onOpenMember(message.participantId, message.id)}
      >
        {participant && <ChatProviderMark member={participant} />}
        <span>{waiting ? t("{title} asks", { title: props.title }) : t("{title} asked", { title: props.title })}</span>
        <CaretRightIcon size={14} aria-hidden />
      </button>
      <ChatChoiceCard
        choice={choice}
        conversationId={props.conversationId}
        requesterLabel={props.title}
        submitting={props.submittingChoiceIds?.has(choice.id) === true}
        onConfirm={(response) => props.onRespondToChoice(message.id, choice.id, response)}
      />
      {choiceAnswered && <div className="chat-queued-badge"><span>{t("Answer saved. Waiting for {machine} to confirm it.", { machine: choiceAnswered.machineName })}</span></div>}
      {!waiting && message.status !== "pending" && changes?.files.length ? <FileChangesCard messageId={message.id} changes={changes} /> : null}
    </div>
  );
}

/** A member's finished turn that changed files, on the main timeline: who
 *  made the changes (its task's title; opens its session at the reply),
 *  how long the turn worked, and the reply's "files changed" card. */
export function ChatSessionsChangesRow(props: {
  message: ChatMessage;
  title: string;
  participant?: ChatParticipant;
  onOpenMember: (participantId: string, focusMessageId?: string) => void;
}): JSX.Element | null {
  useLocale();
  const { message, participant } = props;
  const changes = message.metadata?.fileChanges;
  if (!changes) return null;
  const workedMs = turnWorkedMs(message);
  return (
    <div className="chat-sessions-choice chat-sessions-changes" data-message-id={message.id} data-participant-id={message.participantId} data-testid="chat-sessions-member-changes">
      <button
        type="button"
        className="chat-sessions-choice-from"
        onClick={() => message.participantId && props.onOpenMember(message.participantId, message.id)}
      >
        {participant && <ChatProviderMark member={participant} />}
        <span className="chat-sessions-changes-title">{props.title}</span>
        <span className="chat-sessions-changes-when">
          {t(message.status === "error" ? "Turn failed" : "Turn finished")}
          {workedMs !== undefined && ` · ${t("Worked for {duration}", { duration: t(formatWorkedDuration(workedMs)) })}`}
        </span>
        <CaretRightIcon size={14} aria-hidden />
      </button>
      <FileChangesCard messageId={message.id} changes={changes} />
    </div>
  );
}
